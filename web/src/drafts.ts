/**
 * drafts.ts — the composer's unsent text, kept on this phone per target until it is sent, so
 * switching Desk, leaving a pane or reloading doesn't lose it. A Desk's draft is kept under its
 * orchestrator's name (it outlives a Clear's new pane), a reply in a worker's thread under the Desk's name and the
 * worker's pane, any other under its pane. A State drops the
 * drafts of the panes and orchestrators it no longer has: herdr reuses pane ids. A draft can have a
 * quote too (a Desk's Reply on a message, Ask on a to-do item: transcript.ts's quote line), and a Desk's
 * the repository its next message is about (the composer's picker: transcript.ts's repoLine), kept the
 * same way and sent before its text.
 */
import type { AppState } from './types.ts';

const STORAGE_DRAFTS = 'herdr_drafts'; // {[draftKey]: text}
const STORAGE_QUOTES = 'herdr_draft_quotes'; // {[draftKey]: its quote line}
const STORAGE_REPOS = 'herdr_draft_repos'; // {[draftKey]: the repository its next message names}

type Drafts = Record<string, string>;

function load(name = STORAGE_DRAFTS): Drafts {
  try {
    const d = JSON.parse(localStorage.getItem(name) ?? '{}');
    return d && typeof d === 'object' ? d : {};
  } catch { return {}; }
}

function save(d: Drafts, name = STORAGE_DRAFTS): void {
  // best-effort: without storage a draft lasts as long as its textarea (a quote, as its composer)
  try { localStorage.setItem(name, JSON.stringify(d)); } catch { /* not kept */ }
}

/** Where a composer's draft is kept: a Desk's orchestrator (`desk`: its name), else the pane. */
export const draftKey = (paneId: string, desk?: string): string => (desk ? `home:${desk}` : `pane:${paneId}`);

/** Where a Desk's unsaved rules (its Rules sheet's text) are kept. */
export const rulesDraftKey = (desk: string): string => `rules:${desk}`;

/** Where a reply in a worker's thread of Desk `desk` is kept (ui/Thread.tsx's composer): by the worker's pane (`paneId`), not
 *  its herdr name, which a later worker may take (nor the thread's key, which a shorter chat numbers anew). */
export const threadDraftKey = (desk: string, paneId: string): string => `thread:${desk}:${paneId}`;

export const getDraft = (key: string): string => load()[key] ?? '';

/** The composer now holds `text` ('' forgets the draft). */
export function setDraft(key: string, text: string): void {
  const d = load();
  if (text) d[key] = text;
  else delete d[key];
  save(d);
}

/** One more thing a draft has, kept in `storage` by its key: get, set ('' drops it; each set is told) and on (tells
 *  `fn` of each set: the composer under that key shows it). */
function part(storage: string) {
  const fns = new Set<(key: string, v: string) => void>();
  return {
    get: (key: string): string => load(storage)[key] ?? '',
    set(key: string, v: string): void {
      const d = load(storage);
      if (v) d[key] = v;
      else delete d[key];
      save(d, storage);
      for (const fn of fns) fn(key, v);
    },
    on(fn: (key: string, v: string) => void): () => void {
      fns.add(fn);
      return () => { fns.delete(fn); };
    },
  };
}

const quotes = part(STORAGE_QUOTES);
export const getQuote = quotes.get;
/** Tells `fn` of each quote set (the composer under that key shows it). */
export const onQuote = quotes.on;
/** The draft under `key` now quotes `line` ('' drops its quote). */
export const setQuote = quotes.set;

const repos = part(STORAGE_REPOS);
export const getRepo = repos.get;
export const onRepo = repos.on;
/** The next message under `key` is about the repository at `path` ('' = none: the orchestrator chooses). */
export const setRepo = repos.set;

/** Drops the drafts (and quotes, and repositories) of the panes and orchestrators a State no longer has. */
export function pruneDrafts(state: AppState): void {
  if (!state.connected) return; // herdr out of reach: its panes aren't known to be gone
  const live = new Set([
    ...(state.workspaces ?? []).flatMap((ws) => (ws.tabs ?? []).flatMap((t) => (t.panes ?? []).map((p) => draftKey(p.paneId)))),
    ...(state.orchestrators ?? []).map((o) => draftKey('', o.name)),
    ...(state.orchestrators ?? []).map((o) => rulesDraftKey(o.name)),
    // a thread's, while both its Desk and its worker's pane are
    ...(state.orchestrators ?? []).flatMap((o) => (state.workspaces ?? []).flatMap((ws) => (ws.tabs ?? []).flatMap((t) => (t.panes ?? []).map((p) => threadDraftKey(o.name, p.paneId))))),
  ]);
  for (const name of [STORAGE_DRAFTS, STORAGE_QUOTES, STORAGE_REPOS]) {
    const d = load(name);
    const stale = Object.keys(d).filter((k) => !live.has(k));
    if (!stale.length) continue;
    for (const k of stale) delete d[k];
    save(d, name);
  }
}
