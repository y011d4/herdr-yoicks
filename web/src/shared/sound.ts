/**
 * sound.ts — a short sound for an event the user may want to hear of while looking elsewhere (a Desk's new to-do item),
 * made by the Web Audio API: tones, no audio file. On unless Settings turned it off on this device (STORAGE_SOUND). A
 * browser lets a page start audio only from a tap or a key: the first one makes the AudioContext, one after the phone
 * suspended it resumes it; until then a sound is skipped, silently. Never for an agent's status: herdr plays its own.
 */

export const STORAGE_SOUND = 'herdr_sounds'; // 'false': sounds off (Settings); on by default

// each a list of tones: [Hz, its start in s]
const SOUNDS = {
  todo: [[880, 0], [1318.5, 0.12]], // A5 then E6: a rising chime
} satisfies Record<string, [number, number][]>;
const TONE = 0.25; // s each tone lasts, fading out
const VOLUME = 0.15;

let ctx: AudioContext | null = null;

export const soundsOn = (): boolean => localStorage.getItem(STORAGE_SOUND) !== 'false';

// the events a browser counts as the user's gesture: a key, a mouse button pressed, a tap's or a click's end
for (const type of ['keydown', 'mousedown', 'pointerup', 'touchend']) addEventListener(type, unlock, { capture: true, passive: true });

function unlock(): void {
  if (!soundsOn() || typeof AudioContext === 'undefined') return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  } catch { /* no audio on this device */ }
}

/** Plays `name` now, if sounds are on and the page may (a gesture has come since the AudioContext stopped). */
export function playSound(name: keyof typeof SOUNDS): void {
  if (!soundsOn() || ctx?.state !== 'running') return;
  for (const [hz, start] of SOUNDS[name]) {
    const at = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(VOLUME, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + TONE);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + TONE);
  }
}

// Add to to-do sent on a Desk (chat/Composer.tsx's addToTodo), until when: the next item that Desk adds is the one the
// user asked for, no news to them. Not added by then (refused, or queued behind a long turn), the next one sounds again.
const ASKED_FOR = 120_000;
const asked = new Map<string, number>();

/** The user asked Desk `desk` to add an item. */
export const askedToAdd = (desk: string): void => { asked.set(desk, Date.now() + ASKED_FOR); };

/** Items added on `desks` (todos.ts's addedTodos): the to-do sound, unless each is the one its Desk was asked for (which
 *  takes the ask). */
export function todosAdded(desks: string[]): void {
  const news = desks.filter((d) => {
    const own = (asked.get(d) ?? 0) > Date.now();
    asked.delete(d);
    return !own;
  });
  if (news.length) playSound('todo');
}

/** Settings' switch: sounds on or off on this device. Turned on (a tap: audio may start), it plays the to-do sound. */
export function setSounds(on: boolean): void {
  localStorage.setItem(STORAGE_SOUND, String(on));
  if (!on) return;
  unlock();
  ctx?.resume().then(() => playSound('todo'), () => {});
}
