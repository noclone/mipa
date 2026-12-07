import type { ConversationId, ConversationStatus } from '@mipa/protocol';
import { watch } from 'vue';
import type { WindowBridge } from '../../../shared/bridge';
import type { CoreConnection } from '../core/connection';
import { conversationById } from '../core/selectors';
import { conversationTitle } from '../ui/tab-label';
import type { WindowFocus } from '../ui/window-focus';
import { attentionChanges, seenConversationIds, visibleConversationIds } from './attention';

const TITLES = {
  waiting: 'Claude is waiting for you',
  finished: 'Claude finished',
} as const;

export const installAgentNotifications = (
  core: CoreConnection,
  windowFocus: WindowFocus,
  bridge: WindowBridge,
): (() => void) => {
  const shown = new Map<ConversationId, Notification>();

  const forget = (conversationId: ConversationId, notification: Notification): void => {
    if (shown.get(conversationId) === notification) {
      shown.delete(conversationId);
    }
  };

  const closeSeen = (): void => {
    for (const conversationId of seenConversationIds(core.workspace.value, windowFocus.focused.value, shown.keys())) {
      shown.get(conversationId)?.close();
      shown.delete(conversationId);
    }
  };

  let previous: ReadonlyMap<ConversationId, ConversationStatus> = core.conversationStatuses.value;
  const stopStatuses = watch(core.conversationStatuses, (next) => {
    const changes = attentionChanges(previous, next);
    previous = next;
    const state = core.workspace.value;
    if (state === null || changes.length === 0) {
      return;
    }
    const visible = visibleConversationIds(state);
    for (const { conversationId, reason } of changes) {
      if (windowFocus.focused.value && visible.has(conversationId)) {
        continue;
      }
      const conversation = conversationById(state, conversationId) ?? undefined;
      const notification = new Notification(`${TITLES[reason]} · ${conversationTitle(conversation)}`, {
        body: next.get(conversationId)?.headline ?? '',
        tag: conversationId,
      });
      shown.set(conversationId, notification);
      notification.onclose = () => forget(conversationId, notification);
      notification.onclick = () => {
        forget(conversationId, notification);
        bridge.focus();
        void core.request('conversation.show', { conversationId }).catch(() => undefined);
      };
    }
  });
  const stopSeen = watch([core.workspace, windowFocus.focused], closeSeen);

  return () => {
    stopStatuses();
    stopSeen();
  };
};
