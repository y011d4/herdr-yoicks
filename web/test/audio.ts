// A fake Web Audio API for happy-dom, which has none: what shared/sound.ts plays, as the tones' frequencies.
import { onTestFinished } from 'vitest';

/** AudioContext faked for this test (only it: vi.unstubAllGlobals would take a test file's other stubs too): `contexts`
 *  made (each `state` as given, `running` by default, until a resume) and `tones` started (Hz). */
export function fakeAudio(state: AudioContextState = 'running'): {
  contexts: { state: AudioContextState }[];
  tones: number[];
} {
  const contexts: { state: AudioContextState }[] = [];
  const tones: number[] = [];
  const param = { value: 0, setValueAtTime: () => param, exponentialRampToValueAtTime: () => param };
  const was = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    writable: true,
    value: class {
      state = state;
      currentTime = 0;
      destination = {};
      constructor() {
        contexts.push(this);
      }
      resume(): Promise<void> {
        this.state = 'running';
        return Promise.resolve();
      }
      createOscillator() {
        const o = {
          frequency: { value: 0 },
          connect: (n: unknown) => n,
          start: () => {
            tones.push(o.frequency.value);
          },
          stop: () => {},
        };
        return o;
      }
      createGain() {
        return { gain: param, connect: (n: unknown) => n };
      }
    },
  });
  onTestFinished(() => {
    if (was) Object.defineProperty(globalThis, 'AudioContext', was);
    else delete (globalThis as { AudioContext?: unknown }).AudioContext;
  });
  return { contexts, tones };
}
