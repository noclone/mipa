import type { ConversationId, ConversationStatus, ProjectId, WorkspaceState, WorktreeCreation } from '@mipa/protocol';
import { watch } from 'vue';
import { attentionChanges } from '../conversation/attention';
import type { CoreConnection } from '../core/connection';
import { collapseKeysOfProject, conversationById, projectCollapseKey } from '../core/selectors';
import type { CollapsedSections } from './collapsed-sections';

export const sectionsOfNewlyWaiting = (
  state: WorkspaceState,
  previous: ReadonlyMap<ConversationId, ConversationStatus>,
  next: ReadonlyMap<ConversationId, ConversationStatus>,
): Set<string> =>
  new Set(
    attentionChanges(previous, next).flatMap(({ conversationId, reason }) => {
      const conversation = reason === 'waiting' ? conversationById(state, conversationId) : null;
      return conversation === null ? [] : collapseKeysOfProject(state, conversation.projectId);
    }),
  );

export const projectsOfNewCreations = (
  previous: readonly WorktreeCreation[],
  next: readonly WorktreeCreation[],
): Set<string> => {
  const known = new Set(previous.map((creation) => creation.id));
  return new Set(
    next.filter((creation) => !known.has(creation.id)).map((creation) => projectCollapseKey(creation.parentId)),
  );
};

export const sectionsOfNewlyActive = (state: WorkspaceState, previous: ProjectId | null): string[] =>
  state.activeProjectId === null || state.activeProjectId === previous
    ? []
    : collapseKeysOfProject(state, state.activeProjectId);

export const installExpandOnWaiting = (core: CoreConnection, collapsed: CollapsedSections): (() => void) => {
  let previous: ReadonlyMap<ConversationId, ConversationStatus> = core.conversationStatuses.value;
  return watch(core.conversationStatuses, (next) => {
    const state = core.workspace.value;
    const keys = state === null ? new Set<string>() : sectionsOfNewlyWaiting(state, previous, next);
    previous = next;
    collapsed.expand(keys);
  });
};

export const installExpandOnCreation = (core: CoreConnection, collapsed: CollapsedSections): (() => void) => {
  let previous: readonly WorktreeCreation[] = core.creations.value;
  return watch(core.creations, (next) => {
    const keys = projectsOfNewCreations(previous, next);
    previous = next;
    collapsed.expand(keys);
  });
};

export const installExpandOnActivation = (core: CoreConnection, collapsed: CollapsedSections): (() => void) => {
  let previous: ProjectId | null | undefined = core.workspace.value?.activeProjectId;
  return watch(core.workspace, (state) => {
    if (state === null) {
      return;
    }
    if (previous !== undefined) {
      collapsed.expand(sectionsOfNewlyActive(state, previous));
    }
    previous = state.activeProjectId;
  });
};
