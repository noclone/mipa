<script setup lang="ts">
import type { ConversationId, McpServer } from '@mipa/protocol';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue';
import {
  displayName,
  groupServers,
  needsPolling,
  nextPollDelay,
  POLL_GIVE_UP_MS,
  statusText,
  stillSigningIn,
  summarySegments,
} from '../../conversation/mcp-tray';
import { useCore } from '../../core/connection';
import AppIcon from '../AppIcon.vue';

const props = defineProps<{ conversationId: ConversationId }>();
const emit = defineEmits<{ close: [] }>();

const LOADING_DELAY_MS = 200;

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'notRunning' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly servers: readonly McpServer[] };

const core = useCore();
const section = useTemplateRef<HTMLElement>('section');
const load = shallowRef<Load>({ kind: 'loading' });
const showLoading = ref(false);
const busy = ref<string | null>(null);
const failures = ref<Readonly<Record<string, string>>>({});
const signingIn = shallowRef<ReadonlySet<string>>(new Set());
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollDelay: number | null = null;
let pollStarted: number | null = null;
let loadingTimer: ReturnType<typeof setTimeout> | null = null;
let serial = 0;

const servers = computed(() => (load.value.kind === 'ready' ? load.value.servers : []));
const groups = computed(() => groupServers(servers.value));
const segments = computed(() => (load.value.kind === 'ready' ? summarySegments(load.value.servers) : []));

const stopPolling = (): void => {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
};

const schedulePoll = (): void => {
  stopPolling();
  signingIn.value = stillSigningIn(servers.value, signingIn.value);
  if (!needsPolling(servers.value, signingIn.value)) {
    pollDelay = null;
    pollStarted = null;
    return;
  }
  pollStarted ??= Date.now();
  if (Date.now() - pollStarted > POLL_GIVE_UP_MS) {
    signingIn.value = new Set();
    return;
  }
  pollDelay = nextPollDelay(pollDelay);
  pollTimer = setTimeout(() => void refresh(), pollDelay);
};

const refresh = async (): Promise<void> => {
  const current = ++serial;
  if (load.value.kind !== 'ready') {
    loadingTimer = setTimeout(() => {
      showLoading.value = true;
    }, LOADING_DELAY_MS);
  }
  try {
    const result = await core.requestQuietly('conversation.mcpServers', { conversationId: props.conversationId });
    if (current === serial) {
      load.value = result.servers === null ? { kind: 'notRunning' } : { kind: 'ready', servers: result.servers };
    }
  } catch {
    if (current === serial) {
      load.value = { kind: 'failed' };
    }
  } finally {
    if (loadingTimer !== null) {
      clearTimeout(loadingTimer);
      loadingTimer = null;
    }
    showLoading.value = false;
    if (current === serial) {
      schedulePoll();
    }
  }
};

const act = async (server: McpServer, run: () => Promise<unknown>, failure: string): Promise<void> => {
  if (busy.value !== null) {
    return;
  }
  busy.value = server.name;
  const { [server.name]: _previous, ...others } = failures.value;
  failures.value = others;
  try {
    await run();
  } catch {
    failures.value = { ...failures.value, [server.name]: failure };
  } finally {
    busy.value = null;
    await refresh();
  }
};

const reconnect = (server: McpServer): void => {
  void act(
    server,
    () => core.requestQuietly('conversation.mcpReconnect', { conversationId: props.conversationId, name: server.name }),
    'Couldn’t do that. Try again.',
  ).then(() => {
    if (servers.value.find((entry) => entry.name === server.name)?.state === 'failed') {
      failures.value = { ...failures.value, [server.name]: 'Still failing after reconnecting.' };
    }
  });
};

const signIn = (server: McpServer): void => {
  void act(
    server,
    async () => {
      const { url } = await core.requestQuietly('conversation.mcpSignIn', {
        conversationId: props.conversationId,
        name: server.name,
      });
      if (url !== null) {
        signingIn.value = new Set([...signingIn.value, server.name]);
        pollDelay = null;
        pollStarted = null;
        window.mipa.openExternal(url);
      }
    },
    'Couldn’t start the sign-in. Try again.',
  );
};

const toggle = (server: McpServer): void => {
  void act(
    server,
    () =>
      core.requestQuietly('conversation.mcpToggle', {
        conversationId: props.conversationId,
        name: server.name,
        enabled: server.state === 'disabled',
      }),
    'Couldn’t do that. Try again.',
  );
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault();
    event.stopPropagation();
    emit('close');
  }
};

onMounted(() => {
  void refresh();
  section.value?.focus();
});

onBeforeUnmount(() => {
  serial += 1;
  stopPolling();
  if (loadingTimer !== null) {
    clearTimeout(loadingTimer);
  }
});
</script>

<template>
  <section
    ref="section"
    class="mcp-tray"
    aria-label="MCP servers"
    tabindex="-1"
    data-local-keys
    @keydown="onKeydown"
  >
    <div class="header">
      <p class="summary" aria-live="polite">
        <span class="title">MCP servers</span>
        <template v-if="load.kind === 'loading' && showLoading"> · Loading…</template>
        <template v-else-if="load.kind === 'notRunning'"> · Connect when you send your next message</template>
        <template v-else-if="load.kind === 'failed'"> · Couldn’t load</template>
        <template v-for="segment in segments" :key="segment.text">
          · <span :class="{ warning: segment.tone === 'warning' }">{{ segment.text }}</span>
        </template>
      </p>
      <button v-if="load.kind === 'failed'" type="button" class="outline" @click="refresh">Retry</button>
      <button type="button" class="close" title="Close" aria-label="Close" @click="emit('close')">
        <AppIcon name="cross" :size="14" />
      </button>
    </div>
    <div v-if="servers.length > 0" class="list">
      <div v-for="group in groups" :key="group.label ?? ''">
        <p v-if="group.label !== null" class="group">{{ group.label }}</p>
        <ul class="servers" :aria-label="group.label ?? undefined">
          <li v-for="server in group.servers" :key="server.name">
            <div class="row">
              <span class="dot-box" aria-hidden="true">
                <span class="dot" :class="server.state" />
              </span>
              <span class="name" :title="server.name">{{ displayName(server) }}</span>
              <span
                class="status"
                :class="{ failed: server.state === 'failed' }"
                :title="statusText(server, signingIn)"
              >
                {{ statusText(server, signingIn) }}
              </span>
              <button
                v-if="server.state === 'failed'"
                type="button"
                class="outline"
                :disabled="busy !== null"
                @click="reconnect(server)"
              >
                Reconnect
              </button>
              <button
                v-if="server.state === 'needsAuth'"
                type="button"
                class="outline"
                :disabled="busy !== null"
                @click="signIn(server)"
              >
                Sign in
              </button>
              <button
                type="button"
                class="switch"
                role="switch"
                :aria-checked="server.state !== 'disabled'"
                :aria-label="`Use ${server.name}`"
                :disabled="busy !== null"
                @click="toggle(server)"
              >
                <span class="knob" />
              </button>
            </div>
            <p v-if="failures[server.name] !== undefined" class="failure">{{ failures[server.name] }}</p>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<style scoped>
.mcp-tray {
  display: flex;
  flex-direction: column;
  margin-bottom: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: rgb(38 38 38 / 30%);
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 16px;
  outline: none;
}

.header {
  display: flex;
  gap: 8px;
  align-items: center;
  height: 32px;
  padding: 0 4px 0 12px;
}

.summary {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.title {
  color: var(--fg);
  font-weight: 500;
}

.warning {
  color: rgb(234 179 8);
}

.close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}

.close:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.outline {
  flex: none;
  height: 22px;
  padding: 0 8px;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: 6px;
  background: transparent;
  color: var(--fg);
  font-size: 12px;
  cursor: pointer;
}

.outline:disabled {
  opacity: 0.5;
  cursor: default;
}

.list {
  max-height: 208px;
  padding: 4px 0;
  overflow-y: auto;
  border-top: 1px solid var(--border);
}

.group {
  margin: 0;
  padding: 6px 12px 2px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.servers {
  margin: 0;
  padding: 0;
  list-style: none;
}

.row {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  height: 32px;
  padding: 0 8px 0 12px;
}

.dot-box {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  background: rgb(172 172 172 / 40%);
}

.dot.connected {
  background: rgb(134 239 172);
}

.dot.needsAuth {
  background: rgb(234 179 8);
}

.dot.failed {
  background: rgb(255 101 104);
}

.name {
  flex: none;
  max-width: 50%;
  overflow: hidden;
  color: var(--fg);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status.failed,
.failure {
  color: rgb(255 101 104);
}

.failure {
  margin: -4px 8px 6px 32px;
}

.switch {
  position: relative;
  flex: none;
  width: 26px;
  height: 14px;
  padding: 0;
  border: 0;
  border-radius: 9999px;
  background: rgb(255 255 255 / 15%);
  cursor: pointer;
}

.switch[aria-checked='true'] {
  background: rgb(229 229 229);
}

.switch:disabled {
  opacity: 0.5;
  cursor: default;
}

.knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 9999px;
  background: var(--bg-card);
  transition: transform 0.15s ease;
}

.switch[aria-checked='true'] .knob {
  transform: translateX(12px);
}

.close:focus-visible,
.outline:focus-visible,
.switch:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
</style>
