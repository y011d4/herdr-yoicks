/** chat/pane-state.ts — what an opened pane's (or Desk's) parts share: the view on show (pane-view.ts's), what it last
 *  reported for its header (useToggle), a Desk's view waiting under a drawer, and each Desk's suggestions (setSuggestions). */
import { useSyncExternalStore } from 'react';
import { emit, store, subscribe } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import type { PaneView } from './pane-view.ts';

export type Mode = 'terminal' | 'chat';

// The open pane's view, and what it last reported for its pane, which its header shows too: whether the
// pane has a transcript (the terminal ⇄ chat toggle shows) and its mode (null: not reported yet). Keyed
// on the pane: a closing drawer's late unmount can't reset the next screen's.
export let paneView: PaneView | null = null;
interface Toggle {
  shown: boolean;
  mode: Mode | null;
}
const NO_TOGGLE: Toggle = { shown: false, mode: null };
const toggles = new Map<string, Toggle>(); // per pane: a Desk waiting under a drawer keeps its own
export const setToggle = (paneId: string, t: Partial<Toggle>): void => {
  toggles.set(paneId, { ...(toggles.get(paneId) ?? NO_TOGGLE), ...t });
  emit();
};
/** What `paneId`'s view last reported (nothing once it is gone). */
export const useToggle = (paneId: string): Toggle =>
  useSyncExternalStore(subscribe, () => toggles.get(paneId) ?? NO_TOGGLE);
export const useAppState = (): AppState | null => useSyncExternalStore(subscribe, () => store.appState);
// What each Desk's latest reply suggests the user send next (pane-view's opts.suggest), by its pane: offered over its
// composer (SuggestionBar) until anything is sent from it.
const suggested = new Map<string, string[]>();
const NO_SUGGESTIONS: string[] = [];
/** Desk `paneId`'s composer now offers `list` ([]: nothing). */
export function setSuggestions(paneId: string, list: string[]): void {
  if (list.length) suggested.set(paneId, list);
  else if (!suggested.delete(paneId)) return;
  emit();
}
export const useSuggestions = (paneId: string): string[] =>
  useSyncExternalStore(subscribe, () => suggested.get(paneId) ?? NO_SUGGESTIONS);

/** A new State: the answer panel follows the open pane's status. */
export function paneViewOnState(): void {
  paneView?.onState();
}

/** Leaving the pane (or Desk) on screen: its view stops, and its late responses do nothing. The
 *  toggle resets now, not at the unmount: the next screen renders before that. */
export function closePaneView(): void {
  paneView?.destroy();
  paneView = null;
  for (const id of toggles.keys()) if (id !== waitingPane) toggles.delete(id); // a waiting Desk's stays
}

// A Desk's view waiting under a drawer (suspended), until the drawer closes back onto it or the Desk goes.
let waiting: PaneView | null = null;
let waitingPane = '';
let paneViewPane = ''; // paneView's pane

/** A drawer opens over the Desk on screen: its view waits, its DOM as it is. */
export function suspendPaneView(): void {
  paneView?.suspend();
  waiting = paneView;
  waitingPane = paneView ? paneViewPane : '';
  paneView = null;
}

/** The drawer closed back onto that Desk: its view goes on (false: there was none, e.g. a stopped Desk). */
export function resumePaneView(): boolean {
  if (!waiting) return false;
  paneView = waiting;
  paneViewPane = waitingPane;
  waiting = null;
  waitingPane = '';
  paneView.resume();
  return true;
}

/** Pane.tsx's view of `paneId`, mounted: the one on show. Returns its unmount: it stops, and nothing of it is kept
 *  (its toggle, its suggestions, a wait under a drawer). */
export function mountView(view: PaneView, paneId: string): () => void {
  paneView = view;
  paneViewPane = paneId;
  return () => {
    view.destroy();
    if (paneView === view) paneView = null;
    if (waiting === view) {
      waiting = null;
      waitingPane = '';
    }
    toggles.delete(paneId);
    suggested.delete(paneId);
  };
}
