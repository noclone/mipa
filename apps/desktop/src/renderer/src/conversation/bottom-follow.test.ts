import { describe, expect, it } from 'vitest';
import { BottomFollow, type ScrollBox, scrollsByKey, USER_SCROLL_MS } from './bottom-follow';

class FakeBox implements ScrollBox {
  #top = 0;

  constructor(
    public scrollHeight: number,
    public clientHeight: number,
  ) {}

  get scrollTop(): number {
    return this.#top;
  }

  set scrollTop(value: number) {
    this.#top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
  }
}

const NOW = 10_000;

describe('BottomFollow', () => {
  it('stays where the chat was moved once released, until the bottom is reached again', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    follow.release();
    box.scrollHeight = 1200;
    follow.keep(box);
    box.scrollTop = 200;
    follow.scrolled(box, NOW + 5 * USER_SCROLL_MS);
    follow.keep(box);
    expect(follow.following).toBe(false);
    expect(box.scrollTop).toBe(200);
    box.scrollTop = 800;
    follow.scrolled(box, NOW + 6 * USER_SCROLL_MS);
    expect(follow.following).toBe(true);
  });

  it('keeps the bottom in view as the content grows', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    expect(box.scrollTop).toBe(600);
    box.scrollHeight = 1300;
    follow.keep(box);
    expect(box.scrollTop).toBe(900);
  });

  it('keeps following when its own scroll is reported after more content arrived', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    box.scrollHeight = 1500;
    follow.scrolled(box, NOW);
    expect(follow.following).toBe(true);
    expect(box.scrollTop).toBe(1100);
  });

  it('keeps following when the browser clamps the scroll as the view grows, then more content arrives', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    box.clientHeight = 520;
    box.scrollTop = 480;
    box.scrollHeight = 1120;
    follow.scrolled(box, NOW);
    expect(follow.following).toBe(true);
    expect(box.scrollTop).toBe(600);
  });

  it('keeps following when the browser moves the scroll to anchor the content, then more content arrives', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    box.scrollHeight = 1035;
    box.scrollTop = 610;
    follow.scrolled(box, NOW);
    expect(follow.following).toBe(true);
    expect(box.scrollTop).toBe(635);
  });

  it('stops following once the user scrolls up, and resumes at the bottom', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    follow.userInput(NOW);
    box.scrollTop = 300;
    follow.scrolled(box, NOW + 16);
    expect(follow.following).toBe(false);
    box.scrollHeight = 1200;
    follow.keep(box);
    expect(box.scrollTop).toBe(300);
    box.scrollTop = 790;
    follow.scrolled(box, NOW + 5000);
    expect(follow.following).toBe(true);
  });

  it('stops following while the user drags the scrollbar up, however long the drag', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    follow.hold(true, NOW);
    box.scrollTop = 200;
    follow.scrolled(box, NOW + USER_SCROLL_MS * 5);
    expect(follow.following).toBe(false);
  });

  it('does not stop following when the user scrolls down, nor on a scroll long after the user input', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    follow.userInput(NOW);
    box.scrollHeight = 1300;
    box.scrollTop = 650;
    follow.scrolled(box, NOW + 16);
    expect(follow.following).toBe(true);
    expect(box.scrollTop).toBe(900);
    box.scrollTop = 500;
    follow.scrolled(box, NOW + USER_SCROLL_MS + 1);
    expect(follow.following).toBe(true);
    expect(box.scrollTop).toBe(900);
  });

  it('goes back to the bottom when asked, even after the user scrolled up', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.userInput(NOW);
    box.scrollTop = 100;
    follow.scrolled(box, NOW);
    follow.follow(box);
    expect(follow.following).toBe(true);
    expect(box.scrollTop).toBe(600);
  });

  it('keeps the bottom in view when the visible area shrinks', () => {
    const follow = new BottomFollow();
    const box = new FakeBox(1000, 400);
    follow.keep(box);
    box.clientHeight = 250;
    follow.keep(box);
    expect(box.scrollTop).toBe(750);
  });
});

describe('scrollsByKey', () => {
  it('counts the keys that scroll the chat, outside a text field', () => {
    expect(scrollsByKey('PageUp', false)).toBe(true);
    expect(scrollsByKey(' ', false)).toBe(true);
    expect(scrollsByKey('ArrowUp', true)).toBe(false);
    expect(scrollsByKey('Enter', false)).toBe(false);
  });
});
