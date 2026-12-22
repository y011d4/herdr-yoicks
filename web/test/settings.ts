// What the tests of settings/ and schedules/ share: the held bridge and its answers, the recorded State and config as a
// test changes them, the one screen a test draws, and typing into it.
import assert from 'node:assert/strict';
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, vi } from 'vitest';
import { clearToasts } from '../src/shared/notify.ts';
import type { AppState, ConfigResponse } from '../src/types.ts';
import { holdBridge, type Req } from './bridge.ts';
import { config as recorded, state as recordedState } from './contract.gen.ts';
import { fire, render } from './render.ts';

export let reqs: Req[] = [];
export let container: HTMLElement;
let unmount: (() => Promise<void>) | null = null;

/** Each test of the file: the held bridge, a phone's width (`phone` false: happy-dom's, a PC's), nothing stored, no toasts;
 *  what it drew taken down after it. */
export function settingsTests(phone = true): void {
  beforeEach(() => {
    reqs = holdBridge();
    if (phone) vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    localStorage.clear();
    clearToasts();
  });
  afterEach(async () => {
    await erase();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
}

/** Answers `r`, and lets React finish what that set off. */
export async function reply(r: Req, body: unknown, status = 200): Promise<void> {
  r.answered = true;
  await act(async () => {
    r.answer(status, body);
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });
}
/** Answers the first open `METHOD url`. */
export async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}` === match);
  assert.ok(
    r,
    `no open request ${match} (open: ${pending()
      .map((q) => `${q.method} ${q.url}`)
      .join(', ')})`,
  );
  await reply(r, body, status);
}
export const pending = (): Req[] => reqs.filter((q) => !q.answered);
export const patches = () => reqs.filter((q) => q.method === 'PATCH').map((q) => q.body);
export const fail = (code: string, message: string) => ({ error: { code, message } });
export const down = fail('error', 'down');
export const conflict = fail('conflict', 'config.json changed on disk since it was read');
/** A save's answer: config.json is now at `rev`. */
export const savedAt = (rev = 'r2') => ({ ok: true, rev, restartNeeded: [] as string[] });
/** config.json's PATCH answered as saved, then the read it sets off answered with `config` (its rev the save's). */
export async function saved(config: ConfigResponse): Promise<void> {
  await answer('PATCH /api/config', savedAt(config.rev));
  await answer('GET /api/config', config);
}

/** The recorded State, and config (at `rev`), as `edit` changes a copy. */
export function stateWith(edit: (s: AppState) => void = () => {}): AppState {
  const s = structuredClone(recordedState);
  edit(s);
  return s;
}
export function configWith(edit: (c: ConfigResponse) => void = () => {}, rev = recorded.rev): ConfigResponse {
  const c = structuredClone(recorded);
  c.rev = rev;
  edit(c);
  return c;
}

/** Draws `node` in place of what the test drew before. */
export async function draw(node: ReactNode): Promise<void> {
  await erase();
  ({ container, unmount } = await render(node));
}
export async function erase(): Promise<void> {
  await unmount?.();
  unmount = null;
}
export const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
export const shown = (sel: string): boolean => container.querySelector(sel) !== null;
export const text = (sel: string): string | null => container.querySelector(sel)?.textContent ?? null;
export const tap = (sel: string): Promise<void> => fire(() => $(sel).click());
/** Types `value` into a field as a user does: React reads what the native setter set. */
export const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> =>
  fire(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
/** A confirm's button, `#cf-ok` or `#cf-cancel` (its modal is outside what the test drew). */
export const confirm = (id: string): Promise<void> => fire(() => document.querySelector<HTMLElement>(id)!.click());
export const escape = (isComposing = false): Promise<void> =>
  fire(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing })));
/** Lets happy-dom's hashchange come: it is on a timer of its own. */
export const hashSettled = (): Promise<void> =>
  act(
    () =>
      new Promise<void>((r) => {
        setTimeout(r, 0);
      }),
  );
