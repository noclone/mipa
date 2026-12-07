export class ReadTracker {
  #seen: number | null = null;
  #reading = false;
  #newFrom: number | null = null;

  get newFrom(): number | null {
    return this.#newFrom;
  }

  loaded(count: number): void {
    if (this.#seen === null) {
      this.#seen = count;
    }
  }

  read(count: number): void {
    if (!this.#reading && this.#seen !== null && count > this.#seen) {
      this.#newFrom = this.#seen;
    }
    this.#seen = count;
    this.#reading = true;
  }

  stopReading(): void {
    this.#reading = false;
  }

  reset(count: number): void {
    this.#seen = this.#seen === null ? count : Math.min(this.#seen, count);
    this.#newFrom = null;
  }

  clearNew(): void {
    this.#newFrom = null;
  }
}
