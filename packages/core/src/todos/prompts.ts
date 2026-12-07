import type { Conversation, TodoImage, TodoItem } from '@mipa/protocol';

const TOOLS =
  'The TODO list lives in mipa: read it with the mipa tool todo_list, add items with todo_add, and update them with todo_update (status open, inProgress, unclear or done, and a short note).';

const CLARIFY =
  'Before working on an item that is unclear, ambiguous or missing a decision, set it to unclear with your question as its note, ask the user with AskUserQuestion, and wait for the answer; then reword the item if needed and set it back to open or inProgress.';

const PROGRESS =
  'Set an item to inProgress when you start it, and to done with a one-line note of what you did when it is finished. Never work on items that are done.';

const COORDINATOR_PREFIX = 'Coordinator · ';

export const coordinatorName = (place: string, taken: readonly string[]): string => {
  const used = new Set(taken);
  const base = `${COORDINATOR_PREFIX}${place}`;
  for (let number = 1; ; number++) {
    const name = number === 1 ? base : `${base} ${number}`;
    if (!used.has(name)) {
      return name;
    }
  }
};

export const AGENT_NAME_MAX_LENGTH = 60;

export const coordinatorPrompt = (): string =>
  [
    'Work on the TODO list of this project.',
    TOOLS,
    '1. Read the items that are not done with todo_list.',
    `2. ${CLARIFY} Ask about every unclear item first, before starting any work.`,
    '3. Decide how to share the work: do small or closely related items yourself; start other agents with the mipa tool start_agent for independent items or groups of items that are worth their own agent. Each started agent gets its own tab, where the user follows it. Give each agent a short name of 3 to 5 words saying what it works on (e.g. "Auto-scroll after send"): it titles the agent\'s tab and names its worktree.',
    '4. Each started agent works in its own new git worktree, on its own branch: mipa never lets two agents work in the same folder.',
    '5. Before starting, tell the user in a few lines what you do yourself and what each agent gets.',
    '6. mipa follows the agents you start: it tells you at once when one stops with items not done, and sends you a summary of their items once every agent has finished (items done and turn ended).',
    PROGRESS,
  ].join('\n');

export const itemsSummary = (items: readonly TodoItem[]): string => {
  const first = items[0]?.text.split('\n')[0]?.trim() ?? 'TODO';
  const short = first.length > 60 ? `${first.slice(0, 57)}…` : first;
  return items.length > 1 ? `TODO: ${short} (+${items.length - 1})` : `TODO: ${short}`;
};

const itemLines = (item: TodoItem, imagePath: (item: TodoItem, image: TodoImage) => string): string[] => [
  `- [${item.id}] ${item.text}`,
  ...(item.images.length === 0
    ? []
    : [
        `  Images attached by the user (open them with Read): ${item.images.map((image) => imagePath(item, image)).join(', ')}`,
      ]),
];

export const agentPrompt = (
  items: readonly TodoItem[],
  instructions: string,
  imagePath: (item: TodoItem, image: TodoImage) => string,
): string =>
  [
    'Work on these items of the project TODO list:',
    ...items.flatMap((item) => itemLines(item, imagePath)),
    '',
    instructions.trim() === '' ? null : `From the coordinator: ${instructions.trim()}`,
    TOOLS,
    CLARIFY,
    PROGRESS,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

const agentLabel = (agent: Conversation): string =>
  `"${agent.name ?? agent.summary ?? 'Agent'}" (conversation ${agent.id})`;

const reportLine = (item: TodoItem): string => {
  const first = item.text.split('\n')[0]?.trim() ?? '';
  const text = first.length > 200 ? `${first.slice(0, 199)}…` : first;
  return `- [${item.id}] ${text} — ${item.status}${item.note === null || item.note.trim() === '' ? '' : `: ${item.note.trim()}`}`;
};

const reportLines = (items: readonly TodoItem[]): string[] =>
  items.length === 0 ? ['- No TODO item is assigned to it.'] : items.map(reportLine);

export const agentStoppedPrompt = (report: { agent: Conversation; items: readonly TodoItem[] }): string =>
  [
    `The agent ${agentLabel(report.agent)} you started stopped before finishing its TODO items:`,
    ...reportLines(report.items.filter((item) => item.status !== 'done')),
    '',
    'It does not count as finished. Decide whether to start another agent on these items, do them yourself, or ask the user.',
  ].join('\n');

export const agentFinishedPrompt = (
  reports: readonly { agent: Conversation; items: readonly TodoItem[] }[],
  action: string,
): string =>
  [
    'Every agent you started has finished. Summary of their TODO items:',
    ...reports.flatMap((report) => ['', `Agent ${agentLabel(report.agent)}:`, ...reportLines(report.items)]),
    '',
    action === ''
      ? 'Report the result to the user.'
      : `The project settings say what to do when every agent has finished: ${action}`,
  ].join('\n');
