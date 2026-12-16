import { z } from 'zod';
import { RelativePath } from './files';
import { DiffTarget } from './git';
import { AbsolutePath, Name } from './primitives';

export const TabId = z.string().min(1).brand<'TabId'>();
export type TabId = z.infer<typeof TabId>;

export const PaneId = z.string().min(1).brand<'PaneId'>();
export type PaneId = z.infer<typeof PaneId>;

export const SplitId = z.string().min(1).brand<'SplitId'>();
export type SplitId = z.infer<typeof SplitId>;

export const SplitDirection = z.enum(['row', 'column']);
export type SplitDirection = z.infer<typeof SplitDirection>;

export const FocusDirection = z.enum(['left', 'right', 'up', 'down']);
export type FocusDirection = z.infer<typeof FocusDirection>;

export const PaneDropSide = z.enum([...FocusDirection.options, 'center']);
export type PaneDropSide = z.infer<typeof PaneDropSide>;

export const TerminalId = z.string().min(1).brand<'TerminalId'>();
export type TerminalId = z.infer<typeof TerminalId>;

export const ConversationId = z.string().min(1).brand<'ConversationId'>();
export type ConversationId = z.infer<typeof ConversationId>;

export const PaneContent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('launcher') }),
  z.object({ kind: z.literal('terminal'), terminalId: TerminalId, cwd: AbsolutePath }),
  z.object({ kind: z.literal('conversation'), conversationId: ConversationId }),
  z.object({ kind: z.literal('diff'), target: DiffTarget }),
  z.object({ kind: z.literal('graph') }),
  z.object({ kind: z.literal('merge'), path: RelativePath }),
  z.object({ kind: z.literal('explorer') }),
]);
export type PaneContent = z.infer<typeof PaneContent>;

export const PaneNode = z.object({ kind: z.literal('pane'), id: PaneId, content: PaneContent });
export type PaneNode = z.infer<typeof PaneNode>;

export interface SplitNode {
  kind: 'split';
  id: SplitId;
  direction: SplitDirection;
  children: LayoutNode[];
  weights: number[];
}

export type LayoutNode = PaneNode | SplitNode;

export const SplitNode: z.ZodType<SplitNode> = z.object({
  kind: z.literal('split'),
  id: SplitId,
  direction: SplitDirection,
  get children() {
    return z.array(LayoutNode);
  },
  weights: z.array(z.number().positive()),
});

export const LayoutNode: z.ZodType<LayoutNode> = z.union([PaneNode, SplitNode]);

export const WEIGHT_TOLERANCE = 1e-6;

export const MIN_SPLIT_WEIGHT = 0.05;

const TabShape = z.object({
  id: TabId,
  name: Name.nullable(),
  root: LayoutNode,
  panesByRecency: z.array(PaneId),
  zoomedPaneId: PaneId.nullable(),
  preview: z.boolean().default(false),
});
export type Tab = z.infer<typeof TabShape>;

export const layoutPanes = (node: LayoutNode): PaneNode[] =>
  node.kind === 'pane' ? [node] : node.children.flatMap(layoutPanes);

export const paneTerminalId = (pane: PaneNode): TerminalId | null =>
  pane.content.kind === 'terminal' ? pane.content.terminalId : null;

export const layoutTerminalIds = (node: LayoutNode): TerminalId[] =>
  layoutPanes(node).flatMap((pane) => {
    const terminalId = paneTerminalId(pane);
    return terminalId === null ? [] : [terminalId];
  });

export const paneConversationId = (pane: PaneNode): ConversationId | null =>
  pane.content.kind === 'conversation' ? pane.content.conversationId : null;

export const layoutConversationIds = (node: LayoutNode): ConversationId[] =>
  layoutPanes(node).flatMap((pane) => {
    const conversationId = paneConversationId(pane);
    return conversationId === null ? [] : [conversationId];
  });

export const layoutProblems = (root: LayoutNode): string[] => {
  const problems: string[] = [];
  const ids = new Set<string>();
  const terminalIds = new Set<string>();
  const conversationIds = new Set<string>();
  const walk = (node: LayoutNode, parentDirection: SplitDirection | null): void => {
    if (ids.has(node.id)) {
      problems.push(`node id ${node.id} is used twice`);
    }
    ids.add(node.id);
    if (node.kind === 'pane') {
      const terminalId = paneTerminalId(node);
      if (terminalId !== null) {
        if (terminalIds.has(terminalId)) {
          problems.push(`terminal ${terminalId} is shown in two panes`);
        }
        terminalIds.add(terminalId);
      }
      const conversationId = paneConversationId(node);
      if (conversationId !== null) {
        if (conversationIds.has(conversationId)) {
          problems.push(`conversation ${conversationId} is shown in two panes`);
        }
        conversationIds.add(conversationId);
      }
      return;
    }
    if (node.children.length < 2) {
      problems.push(`split ${node.id} has fewer than two children`);
    }
    if (node.weights.length !== node.children.length) {
      problems.push(`split ${node.id} has ${node.weights.length} weights for ${node.children.length} children`);
    }
    if (node.weights.some((weight) => weight <= 0)) {
      problems.push(`split ${node.id} has a weight that is not positive`);
    }
    const total = node.weights.reduce((sum, weight) => sum + weight, 0);
    if (Math.abs(total - 1) > WEIGHT_TOLERANCE) {
      problems.push(`split ${node.id} has weights summing to ${total}`);
    }
    if (node.direction === parentDirection) {
      problems.push(`split ${node.id} has the direction of its parent`);
    }
    for (const child of node.children) {
      walk(child, node.direction);
    }
  };
  walk(root, null);
  return problems;
};

export const tabProblems = (tab: Tab): string[] => {
  const problems = layoutProblems(tab.root);
  const paneIds = new Set<string>(layoutPanes(tab.root).map((pane) => pane.id));
  const recency = new Set<string>(tab.panesByRecency);
  if (
    recency.size !== tab.panesByRecency.length ||
    recency.size !== paneIds.size ||
    [...paneIds].some((id) => !recency.has(id))
  ) {
    problems.push(`tab ${tab.id} lists its panes by recency inconsistently`);
  }
  if (tab.zoomedPaneId !== null && !paneIds.has(tab.zoomedPaneId)) {
    problems.push(`tab ${tab.id} zooms a pane it does not contain`);
  }
  return problems;
};

export const Tab = TabShape.superRefine((tab, context) => {
  for (const message of tabProblems(tab)) {
    context.addIssue({ code: 'custom', message });
  }
});

export const activePaneId = (tab: Tab): PaneId => {
  const active = tab.panesByRecency[0];
  if (active === undefined) {
    throw new Error(`tab ${tab.id} has no pane`);
  }
  return active;
};
