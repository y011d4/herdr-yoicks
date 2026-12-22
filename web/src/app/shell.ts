/** app/shell.ts — the shell's own state, which App.tsx draws and routing.tsx sets: the screen on show and its topbar,
 *  the agent drawer, and the link. */
import type { ReactNode } from 'react';
import { store, type View } from '../shared/store.ts';

// What is on screen (store.ts): the pane shown (activePaneId: the drawer's, or a Desk's), whether it
// is a Desk, its terminal/chat mode and the screen under the drawer. Mutated in place.
export const { view } = store;

export interface Topbar {
  title?: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
}

/** The pane the agent drawer shows (AgentDrawer.tsx): `key` is new for each pane route (a fresh view); a closing drawer
 *  keeps its last pane, its view stopped, until it is gone. `opener`: what had the focus as it opened, and
 *  the pane it opened then (`openedPane`: pane to pane keeps both). */
export interface Sheet {
  paneId: string;
  key: number;
  open: boolean;
  opener: HTMLElement | null;
  openedPane: string;
}

// The topbar before anything is routed (as index.html paints it) and while a Desk waits for
// the first State.
export const BARE: Topbar = { title: 'Yoicks' };

// hash: the route it shows (null: none, the token screen or a Desk waiting for a State)
interface Shown {
  kind: View['screen'];
  node: ReactNode;
  topbar?: Topbar;
  key: number;
  hash: string | null;
}
export let shown: Shown = { kind: 'loading', node: null, topbar: BARE, key: 0, hash: null };
// The agent drawer: the pane on show over #screen (app/AgentDrawer.tsx), null before the first
export let sheet: Sheet | null = null;
// End-to-end connectivity, updated on every store change (null: none yet, so a fresh open's
// first connect shows no banner)
export let linkUp: boolean | null = null;
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const fn of listeners) fn();
};
export const subscribeShell = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Puts a screen on show (no topbar: hidden), for the route `hash`. */
export function show(kind: View['screen'], node: ReactNode, topbar?: Topbar, hash: string | null = null): void {
  store.view.screen = kind;
  shown = { kind, node, topbar, key: shown.key + 1, hash };
  changed();
}

/** Opens the drawer on a pane, a fresh view of it; what had the focus as it opened (not on a pane to pane)
 *  gets it back on its close. */
export function openSheet(paneId: string): void {
  const fresh = !sheet?.open;
  const opener = fresh
    ? document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    : sheet!.opener;
  sheet = { paneId, key: (sheet?.key ?? 0) + 1, open: true, opener, openedPane: fresh ? paneId : sheet!.openedPane };
  changed();
}

export function setSettingsOpen(open: boolean): void {
  if (open === view.settingsOpen) return;
  view.settingsOpen = open;
  changed();
}

/** Closes the drawer (its pane's view already stopped: closePaneView); `gone` drops it at once. */
export function closeSheet(gone = false): void {
  if (!sheet?.open && !gone) return;
  sheet = gone ? null : { ...sheet!, open: false };
  changed();
}

// The dot (and the banner) reflect end-to-end connectivity: the WebSocket to the bridge AND
// the bridge's own link to herdr (store.appState.connected). herdr can drop while the
// WS stays open, so a green dot requires both to be up.
export function updateConnBadge(): void {
  const up = store.wsConnected && (store.appState?.connected ?? true);
  if (up === linkUp) return;
  linkUp = up;
  changed();
}
