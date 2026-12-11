export interface UpdateCheck {
  readonly refresh: () => Promise<void>;
}

export const createUpdateCheck = (
  check: () => Promise<string | null>,
  publish: (available: string | null) => void,
): UpdateCheck => {
  let started = 0;
  let published: string | null = null;
  return {
    refresh: async () => {
      started += 1;
      const run = started;
      const available = await check();
      if (run !== started || available === published) {
        return;
      }
      published = available;
      publish(available);
    },
  };
};
