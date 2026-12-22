// @vitest-environment happy-dom
// A topic's color (topic-colors.ts): its hash's until a Desk's chat shows it, then the least used among that chat's
// topics, kept by this browser.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { TOPIC_COLORS } from '../theme.ts';

let m: typeof import('./topic-colors.ts');
beforeEach(async () => {
  localStorage.clear();
  vi.resetModules(); // it reads what this browser kept as it loads
  m = await import('./topic-colors.ts');
});
afterEach(() => localStorage.clear());

/** `n` slugs whose hashes give them all one color: the collision the hash alone leaves */
const alike = (n: number): string[] => {
  const want = m.topicColor('t0');
  const out: string[] = [];
  for (let i = 0; out.length < n; i++) if (m.topicColor(`t${i}`) === want) out.push(`t${i}`);
  return out;
};

describe("a topic's color", () => {
  // pinned: a change of the hash would give every topic not yet kept another color
  it("is its slug's hash's before any chat showed it", () =>
    assert.deepEqual(['img', 'w-docs', 'img'].map(m.topicColor), ['teal.8', 'lime.9', 'teal.8']));

  it('is drawn as the Mantine color by that name', () =>
    assert.equal(m.topicCss('img'), 'var(--mantine-color-teal-8)'));

  it('spreads slugs over the whole palette', () =>
    assert.equal(new Set(Array.from({ length: 200 }, (_, i) => m.topicColor(`topic-${i}`))).size, TOPIC_COLORS.length));

  describe('given by a chat', () => {
    it("gives topics whose hashes collide a color each, the first its hash's", () => {
      const s = alike(5);
      const hashed = m.topicColor(s[0]);
      m.colorTopics(s);
      assert.equal(new Set(s.map(m.topicColor)).size, 5);
      assert.equal(m.topicColor(s[0]), hashed);
    });

    it("gives a new topic one none of the chat's has, while one is left", () => {
      const s = Array.from({ length: 10 }, (_, i) => `x${i}`);
      m.colorTopics(s);
      assert.equal(new Set(s.map(m.topicColor)).size, 10);
    });

    it("gives the eleventh the least used, its hash's among them", () => {
      const s = Array.from({ length: 11 }, (_, i) => `x${i}`);
      const hashed = m.topicColor(s[10]);
      m.colorTopics(s);
      assert.equal(m.topicColor(s[10]), hashed, 'all ten used once: its own');
    });

    it('keeps it: the same in a later chat with other topics, and after a reload', async () => {
      const [a, b] = alike(2);
      m.colorTopics([a, b]);
      const was = m.topicColor(b);
      m.colorTopics([b, ...alike(4)]);
      assert.equal(m.topicColor(b), was, 'not given again');
      vi.resetModules();
      m = await import('./topic-colors.ts');
      assert.equal(m.topicColor(b), was, 'this browser kept it');
    });

    it('gives the same colors to the same chat, seen at once or topic by topic', () => {
      const s = [...alike(3), 'img', ...alike(6).slice(3)];
      m.colorTopics(s);
      const once = s.map(m.topicColor);
      localStorage.clear();
      vi.resetModules();
      return import('./topic-colors.ts').then((fresh) => {
        s.forEach((_, i) => fresh.colorTopics(s.slice(0, i + 1)));
        assert.deepEqual(s.map(fresh.topicColor), once);
      });
    });

    it('drops none of the chat it gives colors for, however old', () => {
      m.colorTopics(['k']); // this Desk's, then 299 of another's, then this Desk's again
      m.colorTopics(Array.from({ length: 299 }, (_, i) => `y${i}`));
      m.colorTopics(['k', 'z']);
      const kept = Object.keys(JSON.parse(localStorage.getItem('herdr_topic_colors')!));
      assert.deepEqual([kept.length, kept.includes('k'), kept.includes('y0')], [300, true, false]);
    });

    it(`keeps the latest ${300} it gave, no more`, () => {
      m.colorTopics(Array.from({ length: 301 }, (_, i) => `y${i}`));
      const kept = Object.keys(JSON.parse(localStorage.getItem('herdr_topic_colors')!));
      assert.deepEqual([kept.length, kept[0], kept.at(-1)], [300, 'y1', 'y300']);
    });
  });
});
