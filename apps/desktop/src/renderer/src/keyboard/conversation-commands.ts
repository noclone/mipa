import {
  type AgentSettings,
  type Conversation,
  EffortLevel,
  type PermissionMode,
  type ProjectId,
} from '@mipa/protocol';
import type { ConversationHosts } from '../conversation/hosts';
import { effortChoices } from '../conversation/model-effort';
import { nextWaitingConversation } from '../conversation/sessions';
import type { CoreConnection } from '../core/connection';
import { conversationById } from '../core/selectors';
import type { PickerItem } from '../ui/picker';
import { NEW_CONVERSATION } from '../ui/tab-label';
import type { UiState } from '../ui/ui-state';
import type { Command, CommandTarget } from './commands';

const ignore = (): undefined => undefined;

export const PERMISSION_MODES: readonly {
  readonly mode: PermissionMode;
  readonly label: string;
  readonly detail: string;
}[] = [
  { mode: 'default', label: 'Ask', detail: 'Ask before each action that needs a permission' },
  { mode: 'acceptEdits', label: 'Accept edits', detail: 'Edit files without asking' },
  { mode: 'plan', label: 'Plan', detail: 'Explore and plan, change nothing' },
  { mode: 'bypassPermissions', label: 'Bypass permissions', detail: 'Never ask' },
];

export const permissionModeLabel = (mode: PermissionMode): string =>
  PERMISSION_MODES.find((candidate) => candidate.mode === mode)?.label ?? mode;

export const conversationOf = (target: CommandTarget): Conversation | null => {
  if (target.state === null || target.pane?.content.kind !== 'conversation') {
    return null;
  }
  return conversationById(target.state, target.pane.content.conversationId);
};

export const conversationCommands = ({
  core,
  ui,
  conversations,
}: {
  core: CoreConnection;
  ui: UiState;
  conversations: ConversationHosts;
}): Command[] => {
  const request = core.request;
  const isBusy = (conversation: Conversation): boolean => {
    const activity = core.conversationStatuses.value.get(conversation.id)?.activity ?? 'idle';
    return activity !== 'idle';
  };
  const agentOf = (conversation: Conversation): AgentSettings | null =>
    core.conversationStatuses.value.get(conversation.id)?.agent ?? null;
  const hasAgent = (conversation: Conversation): boolean => agentOf(conversation) !== null;

  const agentCommand = (
    command: Omit<Command, 'scope' | 'available' | 'run'> & {
      available?: (conversation: Conversation) => boolean;
      run(conversation: Conversation): void | Promise<void>;
    },
  ): Command => ({
    ...command,
    scope: 'agent',
    available: (target) => {
      const conversation = conversationOf(target);
      return conversation !== null && (command.available?.(conversation) ?? true);
    },
    run: (target) => {
      const conversation = conversationOf(target);
      return conversation === null ? undefined : command.run(conversation);
    },
  });

  return [
    {
      commandId: 'session.picker',
      title: 'Go to conversation…',
      scope: 'global',
      defaults: ['Alt+s'],
      toggles: 'sessions',
      available: (target) => (target.state?.projects.length ?? 0) > 0,
      run: () => ui.open({ kind: 'sessions' }),
    },
    {
      commandId: 'conversation.next',
      title: 'Go to the next agent that finished or waits',
      scope: 'global',
      defaults: ['Alt+n'],
      available: (target) => target.state !== null,
      run: async (target) => {
        if (target.state === null) {
          return;
        }
        const current = target.pane?.content.kind === 'conversation' ? target.pane.content.conversationId : null;
        const next = nextWaitingConversation(target.state, core.conversationStatuses.value, current);
        if (next !== null && next !== current) {
          await request('conversation.show', { conversationId: next }).catch(ignore);
        }
      },
    },
    {
      commandId: 'pane.openConversation',
      title: 'Start a conversation in the pane',
      scope: 'launcher',
      defaults: ['a'],
      available: (target) => target.pane?.content.kind === 'launcher',
      run: async ({ pane }) => {
        if (pane !== null) {
          await request('pane.openConversation', { paneId: pane.id, conversationId: null }).catch(ignore);
        }
      },
    },
    agentCommand({
      commandId: 'conversation.find',
      title: 'Find in the conversation',
      defaults: ['Ctrl+f'],
      run: (conversation) => conversations.acquire(conversation.id).requestFind(),
    }),
    agentCommand({
      commandId: 'conversation.interrupt',
      title: 'Interrupt the agent',
      defaults: ['Escape'],
      available: isBusy,
      run: (conversation) =>
        request('conversation.interrupt', { conversationId: conversation.id }).then(ignore, ignore),
    }),
    agentCommand({
      commandId: 'conversation.model',
      title: 'Change the model…',
      defaults: [],
      toggles: 'choice',
      available: hasAgent,
      run: (conversation) => {
        const agent = agentOf(conversation);
        if (agent === null) {
          return;
        }
        ui.open({
          kind: 'choice',
          choice: {
            label: 'Model',
            placeholder: 'Choose the model of this conversation',
            items: agent.models.map(
              (choice): PickerItem => ({
                id: choice.value,
                label: choice.label,
                current: choice.resolved === agent.model,
              }),
            ),
            choose: (id) =>
              request('conversation.setModel', { conversationId: conversation.id, model: id }).then(ignore, ignore),
          },
        });
      },
    }),
    agentCommand({
      commandId: 'conversation.effort',
      title: 'Change the effort…',
      defaults: [],
      toggles: 'choice',
      available: (conversation) => (agentOf(conversation)?.efforts.length ?? 0) > 0,
      run: (conversation) => {
        const agent = agentOf(conversation);
        if (agent === null) {
          return;
        }
        ui.open({
          kind: 'choice',
          choice: {
            label: 'Effort',
            placeholder: 'Choose how much effort Claude puts into its answers',
            items: effortChoices(agent).map(
              ({ effort, label }): PickerItem => ({ id: effort, label, current: effort === agent.effort }),
            ),
            choose: async (id) => {
              const effort = EffortLevel.safeParse(id);
              if (effort.success) {
                await request('conversation.setEffort', { conversationId: conversation.id, effort: effort.data }).then(
                  ignore,
                  ignore,
                );
              }
            },
          },
        });
      },
    }),
    agentCommand({
      commandId: 'conversation.permissionMode',
      title: 'Change the permission mode…',
      defaults: [],
      toggles: 'choice',
      run: (conversation) =>
        ui.open({
          kind: 'choice',
          choice: {
            label: 'Permission mode',
            placeholder: 'Choose what the agent may do without asking',
            items: PERMISSION_MODES.map(({ mode, label, detail }) => ({
              id: mode,
              label,
              detail,
              current: mode === conversation.permissionMode,
            })),
            choose: (id) =>
              request('conversation.setPermissionMode', {
                conversationId: conversation.id,
                mode: id as PermissionMode,
              }).then(ignore, ignore),
          },
        }),
    }),
    agentCommand({
      commandId: 'conversation.move',
      title: 'Move the conversation to another project…',
      defaults: [],
      toggles: 'choice',
      available: (conversation) =>
        core.workspace.value?.projects.some((project) => project.id !== conversation.projectId) ?? false,
      run: (conversation) =>
        ui.open({
          kind: 'choice',
          choice: {
            label: 'Move to',
            placeholder: 'Choose the project the conversation moves to',
            items: (core.workspace.value?.projects ?? [])
              .filter((project) => project.id !== conversation.projectId)
              .map((project) => ({ id: project.id, label: project.name, detail: project.rootPath })),
            choose: (id) =>
              request('conversation.move', {
                conversationId: conversation.id,
                projectId: id as ProjectId,
              }).then(ignore, ignore),
          },
        }),
    }),
    agentCommand({
      commandId: 'conversation.rename',
      title: 'Rename the conversation',
      defaults: [],
      toggles: 'prompt',
      run: (conversation) =>
        ui.open({
          kind: 'prompt',
          prompt: {
            title: 'Rename the conversation',
            initial: conversation.name ?? '',
            submitLabel: 'Rename',
            whenEmpty: {
              placeholder: conversation.summary ?? NEW_CONVERSATION,
              help: 'Leave empty to name the conversation after its first message.',
            },
            submit: (name) =>
              request('conversation.rename', {
                conversationId: conversation.id,
                name: name === '' ? null : name,
              }).then(ignore, ignore),
          },
        }),
    }),
  ];
};
