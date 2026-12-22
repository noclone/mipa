export interface ValueStorage {
  read(): string | null;
  write(value: string): void;
}

export const localValueStorage = (key: string): ValueStorage => ({
  read: () => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write: (value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      return;
    }
  },
});
