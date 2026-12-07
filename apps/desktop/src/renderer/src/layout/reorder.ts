export interface Slot<Id> {
  readonly id: Id;
  readonly start: number;
  readonly end: number;
}

export interface Insertion {
  readonly index: number;
  readonly at: number;
}

export const insertion = <Id>(slots: readonly Slot<Id>[], dragged: Id, position: number, empty: number): Insertion => {
  const others = slots.filter((slot) => slot.id !== dragged);
  const index = others.filter((slot) => (slot.start + slot.end) / 2 < position).length;
  const next = others[index];
  const previous = others[index - 1];
  const at = next !== undefined ? next.start : previous !== undefined ? previous.end : empty;
  return { index, at };
};

export const isSamePlace = <Id>(slots: readonly Slot<Id>[], dragged: Id, index: number): boolean =>
  slots.findIndex((slot) => slot.id === dragged) === index;
