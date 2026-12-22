// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';
import { fakeAudio } from '../../test/audio.ts';

// sound.ts keeps its AudioContext for the page's life: each test loads it afresh
const load = async () => {
  vi.resetModules();
  return import('./sound.ts');
};
const gesture = (type = 'pointerup'): void => {
  dispatchEvent(new Event(type));
};

beforeEach(() => localStorage.clear());

describe('sound', () => {
  it.each(['keydown', 'mousedown', 'pointerup', 'touchend'])(
    'plays nothing before a gesture, then (after a %s) the to-do sound: no audio before one, as the browser rules',
    async (type) => {
      const audio = fakeAudio();
      const { playSound } = await load();
      playSound('todo');
      assert.deepEqual([audio.contexts.length, audio.tones], [0, []], 'no AudioContext before a gesture');
      gesture(type);
      playSound('todo');
      assert.equal(audio.contexts.length, 1);
      assert.ok(audio.tones.length > 0, 'tones started');
      gesture('keydown');
      assert.equal(audio.contexts.length, 1, 'one AudioContext for the page');
    },
  );

  it('resumes a context the browser suspended (a phone in the background) at the next gesture; meanwhile nothing', async () => {
    const audio = fakeAudio('suspended');
    const { playSound } = await load();
    gesture('touchend');
    audio.contexts[0].state = 'suspended';
    playSound('todo');
    assert.deepEqual(audio.tones, []);
    gesture('keydown');
    playSound('todo');
    assert.ok(audio.tones.length > 0);
  });

  it('is on by default; turned off on this device, it plays nothing and opens no audio', async () => {
    const audio = fakeAudio();
    const { playSound, setSounds, soundsOn } = await load();
    assert.equal(soundsOn(), true);
    setSounds(false);
    assert.deepEqual([soundsOn(), localStorage.getItem('herdr_sounds')], [false, 'false']);
    gesture();
    playSound('todo');
    assert.deepEqual([audio.contexts.length, audio.tones], [0, []]);
  });

  it('turned on (a tap on its switch), plays the to-do sound as a sample', async () => {
    const audio = fakeAudio('suspended');
    const { setSounds } = await load();
    setSounds(false);
    setSounds(true);
    await vi.waitFor(() => assert.ok(audio.tones.length > 0));
    assert.equal(localStorage.getItem('herdr_sounds'), 'true');
  });

  it('plays for items a Desk added, but not the one the user asked it to add (Add to to-do), within 2 minutes', async () => {
    const audio = fakeAudio();
    vi.useFakeTimers({ toFake: ['Date'] });
    const { askedToAdd, playNews } = await load();
    gesture();
    const played = (): number => audio.tones.length;
    playNews({});
    assert.equal(played(), 0, 'none added: nothing');
    askedToAdd('personal');
    playNews({ todos: ['personal'] });
    assert.equal(played(), 0, 'the item asked for');
    playNews({ todos: ['personal'] });
    const once = played();
    assert.ok(once > 0, 'the ask taken: the next one sounds');
    askedToAdd('personal');
    playNews({ todos: ['work', 'personal'] });
    assert.equal(played(), 2 * once, "another Desk's item sounds, and the ask is taken all the same");
    playNews({ todos: ['personal'] });
    assert.equal(played(), 3 * once);
    askedToAdd('personal');
    vi.advanceTimersByTime(120_001);
    playNews({ todos: ['personal'] });
    assert.equal(played(), 4 * once, 'an ask 2 minutes old: not added then, so this one is news');
    askedToAdd('personal');
    playNews({ todos: ['personal'], replies: ['personal'] });
    assert.equal(played(), 4 * once + 2, "the item asked for: the turn's reply alone");
    vi.useRealTimers();
  });

  it("plays one sound for what a State brought, each of its own: a Desk's question over a to-do item over a reply", async () => {
    const audio = fakeAudio();
    const { askedToAdd, playNews } = await load();
    gesture();
    const heard = (news: Parameters<typeof playNews>[0]): string => {
      audio.tones.length = 0;
      playNews(news);
      return audio.tones.join(' ');
    };
    const [question, todo, reply] = [
      heard({ questions: ['personal'] }),
      heard({ todos: ['personal'] }),
      heard({ replies: ['personal'] }),
    ];
    assert.ok(question && todo && reply, 'each plays');
    assert.equal(new Set([question, todo, reply]).size, 3, 'three sounds told apart');
    assert.deepEqual(
      [
        heard({ questions: ['work'], todos: ['personal'], replies: ['personal'] }),
        heard({ todos: ['personal'], replies: ['work'] }),
        heard({}),
      ],
      [question, todo, ''],
    );
    askedToAdd('personal');
    assert.equal(heard({ questions: ['work'], todos: ['personal'] }), question);
    assert.equal(heard({ todos: ['personal'] }), todo, 'the ask taken under the question');
  });

  it('throws nowhere without the Web Audio API', async () => {
    const { playSound, setSounds } = await load();
    assert.equal(typeof AudioContext, 'undefined');
    gesture();
    playSound('todo');
    setSounds(true);
  });

  it('throws nowhere when the AudioContext cannot be made', async () => {
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('no audio device');
        }
      },
    );
    const { playSound } = await load();
    gesture();
    playSound('todo');
    vi.unstubAllGlobals();
  });
});
