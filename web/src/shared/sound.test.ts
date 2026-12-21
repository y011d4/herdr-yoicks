// @vitest-environment happy-dom
import { beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { fakeAudio } from '../../test/audio.ts';

// sound.ts keeps its AudioContext for the page's life: each test loads it afresh
const load = async () => { vi.resetModules(); return import('./sound.ts'); };
const gesture = (type = 'pointerup'): void => { dispatchEvent(new Event(type)); };

beforeEach(() => localStorage.clear());

describe('sound', () => {
  it('plays nothing before a tap or a key, then the to-do sound: no audio before a gesture, as the browser rules', async () => {
    const audio = fakeAudio();
    const { playSound } = await load();
    playSound('todo');
    assert.deepEqual([audio.contexts.length, audio.tones], [0, []], 'no AudioContext before a gesture');
    gesture();
    playSound('todo');
    assert.equal(audio.contexts.length, 1);
    assert.ok(audio.tones.length > 0, 'tones started');
    gesture('keydown');
    assert.equal(audio.contexts.length, 1, 'one AudioContext for the page');
  });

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

  it('throws nowhere without the Web Audio API', async () => {
    const { playSound, setSounds } = await load();
    assert.equal(typeof AudioContext, 'undefined');
    gesture();
    playSound('todo');
    setSounds(true);
  });

  it('throws nowhere when the AudioContext cannot be made', async () => {
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('no audio device'); } });
    const { playSound } = await load();
    gesture();
    playSound('todo');
    vi.unstubAllGlobals();
  });
});
