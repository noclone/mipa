import { type Group, layoutPanes, type Project, parentGroup } from '@mipa/protocol';
import type { CoreConnection } from '../core/connection';
import { groupPath, groupsInOrder } from '../core/selectors';
import type { PickerItem } from '../ui/picker';
import type { UiState } from '../ui/ui-state';
import type { Command, CommandTarget } from './commands';
import { runningProcesses } from './running-processes';

const UNGROUPED = 'ungrouped';
const NEW_GROUP = 'new-group';

const ignore = (): undefined => undefined;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

export const projectCommands = ({ core, ui }: { core: CoreConnection; ui: UiState }): Command[] => {
  const request = core.request;

  const askName = (title: string, initial: string, submitLabel: string, submit: (name: string) => Promise<unknown>) =>
    ui.open({
      kind: 'prompt',
      prompt: { title, initial, submitLabel, submit: (name) => submit(name).then(ignore, ignore) },
    });

  const newGroupThen = (then: (group: Group) => Promise<unknown>, parent: Group | null = null): void =>
    askName(parent === null ? 'New group' : `New subgroup of ${parent.name}`, '', 'Create', async (name) => {
      const { groupId } = await request('group.create', parent === null ? { name } : { name, parentId: parent.id });
      const group = core.workspace.value?.groups.find((candidate) => candidate.id === groupId);
      if (group !== undefined) {
        await then(group);
      }
    });

  const moveTargets = (state: NonNullable<CommandTarget['state']>, current: Group | null): PickerItem[] => [
    ...groupsInOrder(state)
      .filter((group) => group.id !== current?.id)
      .map((group) => ({
        id: group.id,
        label: groupPath(state, group),
        detail: plural(group.projectIds.length, 'project'),
      })),
    ...(current === null ? [] : [{ id: UNGROUPED, label: 'Ungrouped' }]),
    { id: NEW_GROUP, label: 'New group…' },
  ];

  const removeProject = async (project: Project): Promise<void> => {
    const panes = project.tabs.flatMap((tab) => layoutPanes(tab.root));
    const running = await runningProcesses(core, panes);
    const worktrees = (core.workspace.value?.projects ?? []).filter(
      (candidate) => candidate.worktree?.parentId === project.id,
    ).length;
    const terminals = panes.filter((pane) => pane.content.kind === 'terminal').length;
    const stopped =
      running.length > 0 ? ` Running: ${running.join(', ')}.` : terminals > 0 ? ` Its terminals are closed.` : '';
    ui.open({
      kind: 'confirm',
      confirmation: {
        title: `Remove ${project.name}?`,
        message: `The project and its ${plural(project.tabs.length, 'tab')}${worktrees > 0 ? ` and ${plural(worktrees, 'worktree')}` : ''} leave mipa; their files stay on disk.${stopped}`,
        confirmLabel: 'Remove',
        confirm: () => request('project.remove', { projectId: project.id }).then(ignore, ignore),
      },
    });
  };

  return [
    {
      commandId: 'project.rename',
      title: 'Rename the project',
      scope: 'global',
      defaults: [],
      toggles: 'prompt',
      available: (target) => target.project !== null,
      run: ({ project }) => {
        if (project !== null) {
          askName('Rename the project', project.name, 'Rename', (name) =>
            request('project.rename', { projectId: project.id, name }),
          );
        }
      },
    },
    {
      commandId: 'project.moveToGroup',
      title: 'Move the project to a group…',
      scope: 'global',
      defaults: [],
      toggles: 'choice',
      available: (target) => target.project !== null && target.project.worktree === null,
      run: ({ state, project, group }) => {
        if (state === null || project === null) {
          return;
        }
        ui.open({
          kind: 'choice',
          choice: {
            label: `Move ${project.name} to`,
            placeholder: `Move ${project.name} to…`,
            items: moveTargets(state, group),
            choose: async (id) => {
              if (id === NEW_GROUP) {
                newGroupThen((created) => request('project.move', { projectId: project.id, groupId: created.id }));
                return;
              }
              const groupId =
                id === UNGROUPED ? null : (state.groups.find((candidate) => candidate.id === id)?.id ?? null);
              await request('project.move', { projectId: project.id, groupId }).catch(ignore);
            },
          },
        });
      },
    },
    {
      commandId: 'project.remove',
      title: 'Remove the project from mipa',
      scope: 'global',
      defaults: [],
      destructive: true,
      available: (target) => target.project !== null && target.project.worktree === null,
      run: async ({ project }) => {
        if (project !== null) {
          await removeProject(project);
        }
      },
    },
    {
      commandId: 'group.create',
      title: 'New group…',
      scope: 'global',
      defaults: [],
      toggles: 'prompt',
      available: (target) => target.state !== null,
      run: () => newGroupThen(() => Promise.resolve()),
    },
    {
      commandId: 'group.createSubgroup',
      title: 'New subgroup…',
      scope: 'global',
      defaults: [],
      toggles: 'prompt',
      available: (target) => target.group !== null,
      run: ({ state, group }) => {
        const parent = state === null || group === null ? null : (parentGroup(state, group) ?? group);
        if (parent !== null) {
          newGroupThen(() => Promise.resolve(), parent);
        }
      },
    },
    {
      commandId: 'group.rename',
      title: 'Rename the group',
      scope: 'global',
      defaults: [],
      toggles: 'prompt',
      available: (target) => target.group !== null,
      run: ({ group }) => {
        if (group !== null) {
          askName('Rename the group', group.name, 'Rename', (name) =>
            request('group.rename', { groupId: group.id, name }),
          );
        }
      },
    },
    {
      commandId: 'group.settings',
      title: 'Group settings…',
      scope: 'global',
      defaults: [],
      toggles: 'groupSettings',
      available: (target) => target.group !== null,
      run: ({ group }) => {
        if (group !== null) {
          ui.open({ kind: 'groupSettings', groupId: group.id });
        }
      },
    },
    {
      commandId: 'group.delete',
      title: 'Delete the group (its contents move up a level)',
      scope: 'global',
      defaults: [],
      destructive: true,
      available: (target) => target.group !== null,
      run: async ({ group }) => {
        if (group !== null) {
          await request('group.delete', { groupId: group.id }).catch(ignore);
        }
      },
    },
  ];
};
