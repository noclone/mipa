export type ReminderPart = { readonly text: string; readonly command: boolean };

export type ReminderLine = {
  readonly kind: 'heading' | 'item' | 'line';
  readonly parts: readonly ReminderPart[];
};

const COMMAND = /(^|[\s(])(\/[a-z][\w-]*)/g;

export const reminderParts = (text: string): ReminderPart[] => {
  const parts: ReminderPart[] = [];
  let last = 0;
  for (const match of text.matchAll(COMMAND)) {
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    const command = match[2] ?? '';
    if (start > last) {
      parts.push({ text: text.slice(last, start), command: false });
    }
    parts.push({ text: command, command: true });
    last = start + command.length;
  }
  if (last < text.length) {
    parts.push({ text: text.slice(last), command: false });
  }
  return parts;
};

export const reminderLines = (text: string): ReminderLine[] =>
  text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const trimmed = line.trim();
      const kind = /^\s/.test(line) ? 'item' : trimmed.endsWith(':') ? 'heading' : 'line';
      return { kind, parts: reminderParts(trimmed) };
    });
