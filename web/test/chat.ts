// What the chat's tests build: transcript items, as the bridge sends them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { TimelineItem } from '../src/transcript.ts';

export const user = (text: string, images?: string[], ts: number | null = null): TimelineItem => ({
  kind: 'user',
  text,
  ...(images ? { images } : {}),
  sidechain: false,
  ts,
});
export const said = (text: string, ts: number | null = null, sidechain = false): TimelineItem => ({
  kind: 'assistant',
  text,
  sidechain,
  ts,
});
export const call = (name: string, summary = '', id = name): TimelineItem => ({
  kind: 'tool_use',
  id,
  name,
  summary,
  todos: null,
  ask: null,
  sidechain: false,
  ts: null,
});
export const result = (forId: string, text: string, isError = false, ts: number | null = null): TimelineItem => ({
  kind: 'tool_result',
  forId,
  text,
  truncated: false,
  isError,
  sidechain: false,
  ts,
});
/** An AskUserQuestion of one question (id q1). */
export const asking = (question: string, ts: number | null = null): TimelineItem => ({
  kind: 'tool_use',
  id: 'q1',
  name: 'AskUserQuestion',
  summary: '',
  todos: null,
  sidechain: false,
  ts,
  ask: [{ question, header: '', multiSelect: false, options: [{ label: 'a', description: '' }] }],
});
export const texts = (items: TimelineItem[]): string[] => items.map((i) => (i as { text: string }).text);
export const PNG = 'data:image/png;base64,AA==';
export const STOP = '[Request interrupted by user]';
/** Runs `f`, failing past 100 ms: a reader of a message's text on a long one that once took it seconds. */
export const quick = (f: () => unknown): void => {
  const t = performance.now();
  f();
  const ms = performance.now() - t;
  assert.ok(ms < 100, `took ${Math.round(ms)} ms`);
};
/** The bundled orchestrator/rules.md (read on call: under happy-dom the module's URL is Vite's /@fs/<path>). */
export const rules = (): string => readFileSync(new URL('../../orchestrator/rules.md', import.meta.url), 'utf8');
