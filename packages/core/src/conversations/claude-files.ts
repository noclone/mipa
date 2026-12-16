import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { open, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import type { SubagentTranscript } from './claude-history';
import { parseTaskNotification, type TaskNotification } from './task-notifications';

const AGENT_FILE = /^agent-(.+)\.jsonl$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const claudeConfigDir = (env: Readonly<Record<string, string | undefined>>): string =>
  env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude');

const isMissing = (error: unknown): boolean => isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

const entriesOf = async (directory: string): Promise<string[]> => {
  try {
    return await readdir(directory);
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
};

const parseLines = (content: string): unknown[] =>
  content.split('\n').flatMap((line) => {
    if (line.trim() === '') {
      return [];
    }
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });

const isEntry = (value: unknown): value is SessionStoreEntry => isRecord(value) && typeof value.type === 'string';

const isCompactBoundary = (entry: SessionStoreEntry): boolean =>
  entry.type === 'system' && entry.subtype === 'compact_boundary';

const preservedUuids = (metadata: unknown): string[] => {
  if (!isRecord(metadata) || !isRecord(metadata.preservedMessages)) {
    return [];
  }
  const { uuids } = metadata.preservedMessages;
  return Array.isArray(uuids) ? uuids.filter((uuid): uuid is string => typeof uuid === 'string') : [];
};

const parentBeforeCompaction = (
  boundary: SessionStoreEntry,
  at: number,
  positions: ReadonlyMap<string, number>,
): string | null => {
  const logicalParent = typeof boundary.logicalParentUuid === 'string' ? [boundary.logicalParentUuid] : [];
  return (
    [...preservedUuids(boundary.compactMetadata), ...logicalParent].findLast(
      (uuid) => (positions.get(uuid) ?? Number.POSITIVE_INFINITY) < at,
    ) ?? null
  );
};

const unfoldCompactions = (entries: SessionStoreEntry[]): SessionStoreEntry[] => {
  const positions = new Map(entries.flatMap((entry, index) => (entry.uuid === undefined ? [] : [[entry.uuid, index]])));
  return entries.map((entry, index) => {
    if (!isCompactBoundary(entry)) {
      return entry;
    }
    const parentUuid = parentBeforeCompaction(entry, index, positions);
    if (parentUuid === null) {
      return entry;
    }
    const {
      preservedMessages: _messages,
      preservedSegment: _segment,
      ...metadata
    } = isRecord(entry.compactMetadata) ? entry.compactMetadata : {};
    return { ...entry, parentUuid, compactMetadata: metadata };
  });
};

const sessionFile = async (configDir: string, sessionId: string, directory: string): Promise<string | null> => {
  const projects = path.join(configDir, 'projects');
  const name = `${sessionId}.jsonl`;
  const own = projectSessionsDirectory(configDir, directory);
  if ((await entriesOf(own)).includes(name)) {
    return path.join(own, name);
  }
  for (const project of await entriesOf(projects)) {
    if ((await entriesOf(path.join(projects, project))).includes(name)) {
      return path.join(projects, project, name);
    }
  }
  return null;
};

export const fullHistoryStore = (configDir: string, directory: string): SessionStore => ({
  append: () => Promise.reject(new Error('the full history store is read-only')),
  load: async ({ sessionId }) => {
    const file = await sessionFile(configDir, sessionId, directory);
    if (file === null) {
      return null;
    }
    return unfoldCompactions(parseLines(await readFile(file, 'utf8')).filter(isEntry));
  },
});

const readMeta = async (file: string): Promise<{ toolUseId: string | null; depth: number }> => {
  let meta: unknown;
  try {
    meta = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) {
      return { toolUseId: null, depth: 1 };
    }
    throw error;
  }
  return {
    toolUseId: isRecord(meta) && typeof meta.toolUseId === 'string' ? meta.toolUseId : null,
    depth: isRecord(meta) && typeof meta.spawnDepth === 'number' ? meta.spawnDepth : 1,
  };
};

const subagentsDirectory = async (configDir: string, sessionId: string, directory: string): Promise<string | null> => {
  const own = path.join(projectSessionsDirectory(configDir, directory), sessionId, 'subagents');
  if ((await entriesOf(own)).length > 0) {
    return own;
  }
  const projects = path.join(configDir, 'projects');
  for (const project of await entriesOf(projects)) {
    const directory = path.join(projects, project, sessionId, 'subagents');
    if ((await entriesOf(directory)).length > 0) {
      return directory;
    }
  }
  return null;
};

export const readSubagentTranscripts = async (
  configDir: string,
  sessionId: string,
  sessionDirectory: string,
): Promise<SubagentTranscript[]> => {
  const directory = await subagentsDirectory(configDir, sessionId, sessionDirectory);
  if (directory === null) {
    return [];
  }
  const agentIds = (await entriesOf(directory)).flatMap((name) => AGENT_FILE.exec(name)?.slice(1, 2) ?? []);
  return Promise.all(
    agentIds.map(async (agentId) => {
      const [meta, content] = await Promise.all([
        readMeta(path.join(directory, `agent-${agentId}.meta.json`)),
        readFile(path.join(directory, `agent-${agentId}.jsonl`), 'utf8'),
      ]);
      const messages = parseLines(content).flatMap((entry) =>
        isRecord(entry) && (entry.type === 'user' || entry.type === 'assistant')
          ? [{ ...entry, parent_tool_use_id: meta.toolUseId }]
          : [],
      );
      return { toolUseId: meta.toolUseId, depth: meta.depth, messages };
    }),
  );
};

const isTaskOrigin = (value: unknown): boolean => isRecord(value) && value.kind === 'task-notification';

const notificationText = (entry: unknown): string | null => {
  if (!isRecord(entry)) {
    return null;
  }
  const { attachment } = entry;
  if (entry.type === 'attachment' && isRecord(attachment) && attachment.type === 'queued_command') {
    return isTaskOrigin(attachment.origin) && typeof attachment.prompt === 'string' ? attachment.prompt : null;
  }
  if (entry.type === 'user' && isTaskOrigin(entry.origin) && isRecord(entry.message)) {
    return typeof entry.message.content === 'string' ? entry.message.content : null;
  }
  return null;
};

export const taskNotificationsOf = (entries: readonly unknown[]): TaskNotification[] =>
  entries.flatMap((entry) => {
    const value = notificationText(entry);
    const notification = value === null ? null : parseTaskNotification(value);
    return notification === null ? [] : [notification];
  });

export const readTaskNotifications = async (
  configDir: string,
  sessionId: string,
  directory: string,
): Promise<TaskNotification[]> => {
  const file = await sessionFile(configDir, sessionId, directory);
  return file === null ? [] : taskNotificationsOf(parseLines(await readFile(file, 'utf8')));
};

const MAX_PROJECT_NAME = 200;

const nameHash = (text: string): string => {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) {
    value = ((value << 5) - value + text.charCodeAt(index)) | 0;
  }
  return Math.abs(value).toString(36);
};

export const projectDirectoryName = (directory: string): string => {
  const sanitized = directory.replace(/[^a-zA-Z0-9]/g, '-');
  return sanitized.length <= MAX_PROJECT_NAME
    ? sanitized
    : `${sanitized.slice(0, MAX_PROJECT_NAME)}-${nameHash(directory)}`;
};

const canonical = (directory: string): string => {
  const resolved = path.resolve(directory);
  try {
    return realpathSync(resolved).normalize('NFC');
  } catch {
    return resolved.normalize('NFC');
  }
};

export const projectSessionsDirectory = (configDir: string, directory: string): string =>
  path.join(configDir, 'projects', projectDirectoryName(canonical(directory)));

const HEAD_BYTES = 64 * 1024;

const headOf = async (file: string): Promise<string> => {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
};

const sessionCwd = async (directory: string): Promise<string | null> => {
  for (const name of (await entriesOf(directory)).filter((entry) => entry.endsWith('.jsonl'))) {
    const found = parseLines(await headOf(path.join(directory, name))).find(
      (entry): entry is { cwd: string } => isRecord(entry) && typeof entry.cwd === 'string',
    );
    if (found !== undefined) {
      return found.cwd;
    }
  }
  return null;
};

export const sessionDirectoriesIn = async (configDir: string, folder: string): Promise<string[]> => {
  const root = canonical(folder);
  const prefix = `${projectDirectoryName(root)}-`;
  const projects = path.join(configDir, 'projects');
  const found = new Set<string>();
  for (const name of (await entriesOf(projects)).filter((entry) => entry.startsWith(prefix))) {
    const cwd = await sessionCwd(path.join(projects, name));
    if (cwd !== null && path.dirname(cwd) === root) {
      found.add(cwd);
    }
  }
  return [...found].sort();
};

export type SessionPlacement = 'present' | 'copied' | 'missing';

const newestSource = (projects: string, sessionId: string, target: string): string | null => {
  let newest: { directory: string; time: number } | null = null;
  for (const name of existsSync(projects) ? readdirSync(projects) : []) {
    const directory = path.join(projects, name);
    if (directory === target) {
      continue;
    }
    const file = path.join(directory, `${sessionId}.jsonl`);
    if (existsSync(file)) {
      const time = statSync(file).mtimeMs;
      if (newest === null || time > newest.time) {
        newest = { directory, time };
      }
    }
  }
  return newest?.directory ?? null;
};

export const placeSessionIn = (configDir: string, sessionId: string, directory: string): SessionPlacement => {
  const target = projectSessionsDirectory(configDir, directory);
  if (existsSync(path.join(target, `${sessionId}.jsonl`))) {
    return 'present';
  }
  const source = newestSource(path.join(configDir, 'projects'), sessionId, target);
  if (source === null) {
    return 'missing';
  }
  mkdirSync(target, { recursive: true });
  const companion = path.join(source, sessionId);
  if (existsSync(companion)) {
    cpSync(companion, path.join(target, sessionId), { recursive: true, errorOnExist: false, force: false });
  }
  cpSync(path.join(source, `${sessionId}.jsonl`), path.join(target, `${sessionId}.jsonl`), {
    errorOnExist: true,
    force: false,
  });
  return 'copied';
};
