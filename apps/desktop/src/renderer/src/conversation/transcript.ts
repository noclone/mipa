import type { ConversationItem, ConversationUpdate } from '@mipa/protocol';

export class Transcript {
  readonly items: ConversationItem[];
  readonly #positions = new Map<string, number>();

  constructor(items: ConversationItem[]) {
    this.items = items;
  }

  reset(items: readonly ConversationItem[]): void {
    this.items.splice(0, this.items.length, ...items);
    this.#positions.clear();
    items.forEach((item, position) => {
      this.#positions.set(item.id, position);
    });
  }

  apply(update: ConversationUpdate): void {
    if (update.type === 'queue') {
      return;
    }
    if (update.type === 'reset') {
      this.reset(update.items);
      return;
    }
    if (update.type === 'item') {
      const position = this.#positions.get(update.item.id);
      if (position === undefined) {
        this.#positions.set(update.item.id, this.items.length);
        this.items.push(update.item);
      } else {
        this.items[position] = update.item;
      }
      return;
    }
    const position = this.#positions.get(update.itemId);
    const item = position === undefined ? undefined : this.items[position];
    if (position !== undefined && item !== undefined && 'text' in item) {
      this.items[position] = { ...item, text: item.text + update.text };
    }
  }
}
