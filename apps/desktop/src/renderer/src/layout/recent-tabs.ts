import type { TabId } from '@mipa/protocol';

export const withRecentTab = (recent: readonly TabId[], tabId: TabId): TabId[] => [
  tabId,
  ...recent.filter((id) => id !== tabId),
];

export const lastOtherTab = (tabs: readonly TabId[], recent: readonly TabId[], current: TabId): TabId | null => {
  const used = recent.find((id) => id !== current && tabs.includes(id));
  if (used !== undefined) {
    return used;
  }
  const index = tabs.indexOf(current);
  return tabs[index + 1] ?? tabs[index - 1] ?? null;
};
