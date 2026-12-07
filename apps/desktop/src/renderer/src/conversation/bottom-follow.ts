export interface ScrollBox {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export const BOTTOM_SLACK_PX = 24;
export const USER_SCROLL_MS = 1000;
const MOVE_SLACK_PX = 1;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);

export const scrollsByKey = (key: string, editing: boolean): boolean => !editing && SCROLL_KEYS.has(key);

const atBottom = (box: ScrollBox): boolean => box.scrollHeight - box.scrollTop - box.clientHeight <= BOTTOM_SLACK_PX;

export class BottomFollow {
  #following = true;
  #top = 0;
  #userUntil = Number.NEGATIVE_INFINITY;
  #holding = false;

  get following(): boolean {
    return this.#following;
  }

  follow(box: ScrollBox | null): void {
    this.#following = true;
    this.keep(box);
  }

  keep(box: ScrollBox | null): void {
    if (this.#following && box !== null) {
      box.scrollTop = box.scrollHeight;
      this.#top = box.scrollTop;
    }
  }

  release(): void {
    this.#following = false;
  }

  userInput(now: number): void {
    this.#userUntil = now + USER_SCROLL_MS;
  }

  hold(holding: boolean, now: number): void {
    this.#holding = holding;
    this.userInput(now);
  }

  scrolled(box: ScrollBox, now: number): void {
    const movedUp = box.scrollTop < this.#top - MOVE_SLACK_PX;
    this.#top = box.scrollTop;
    if (atBottom(box)) {
      this.#following = true;
    } else if (movedUp && (this.#holding || now <= this.#userUntil)) {
      this.#following = false;
    } else {
      this.keep(box);
    }
  }
}
