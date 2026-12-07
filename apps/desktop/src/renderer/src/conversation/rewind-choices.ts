import type { ConversationItem, RewindFilesPreview } from '@mipa/protocol';
import type { PickerItem } from '../ui/picker';

export interface RewindScope {
  readonly conversation: boolean;
  readonly files: boolean;
}

export const REWIND_SCOPES: Readonly<Record<string, RewindScope>> = {
  both: { conversation: true, files: true },
  conversation: { conversation: true, files: false },
  files: { conversation: false, files: true },
};

const filesDetail = (preview: Extract<RewindFilesPreview, { available: true }>): string => {
  const count = preview.filesChanged.length;
  if (count === 0) {
    return 'No file changed since this message';
  }
  return `${count === 1 ? '1 file' : `${count} files`} · +${preview.insertions} −${preview.deletions}`;
};

export const rewindChoices = (preview: RewindFilesPreview): PickerItem[] =>
  preview.available
    ? [
        { id: 'both', label: 'Rewind the conversation and the code', detail: filesDetail(preview) },
        { id: 'conversation', label: 'Rewind the conversation only', detail: 'Keep the files as they are now' },
        { id: 'files', label: 'Rewind the code only', detail: `${filesDetail(preview)} · keep the conversation` },
      ]
    : [
        {
          id: 'conversation',
          label: 'Rewind the conversation only',
          detail: `The code cannot be rewound: ${preview.reason}`,
        },
      ];

export const rewindableMessages = (items: readonly ConversationItem[]): ReadonlySet<string> => {
  const compaction = items.findLastIndex((item) => item.kind === 'compaction');
  return new Set(items.slice(compaction + 1).flatMap((item) => (item.kind === 'user' ? [item.id] : [])));
};
