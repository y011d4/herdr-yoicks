/**
 * routes.ts — what a hash shows, decided from the State alone (pure; ui/App.tsx renders it):
 *   #/desk/<name>    an orchestrator's Desk, running or stopped (Start); #/desk opens the default one
 *   #/pane/<id>      a pane, in a drawer over the screen it came from (an orchestrator's pane opens as its Desk)
 *   #/settings       Settings, in front of the screen it came from
 * An empty hash (a fresh open) goes to the default Desk once a State exists, and so does a hash that names nothing
 * (#/desk: the default Desk; an overlay opened with no screen under it closes to it). The agents list's old routes
 * (#/agents, #/agents/<name>) go to the default Desk and to that Desk. Its routes from when Desks were Homes, #/home and
 * #/home/<name>, go to #/desk and #/desk/<name>. A State with no Desk at all shows what one is
 * and Add a Desk (`none`); today's bridge never sends one (with none configured it runs one named `default`).
 */
import type { AppState, OrchestratorView } from './types.ts';

export type Route =
  | { kind: 'redirect'; hash: string; replace: boolean }
  | { kind: 'loading' } // a Desk before the first State: the first State re-routes
  | { kind: 'none' } // the State has no Desk: each State re-routes, so the first one opens once it is there
  | { kind: 'desk'; name: string; paneId: string | null } // null: stopped
  | { kind: 'pane'; paneId: string }
  | { kind: 'settings' };

const orchestrators = (state: AppState | null): OrchestratorView[] => state?.orchestrators ?? [];

export const deskHash = (name: string): string => `#/desk/${encodeURIComponent(name)}`;

/** The orchestrator a pane is: its hl:<name> (stopped too: a late link opens its Desk). */
export function orchestratorOfPane(state: AppState | null, paneId: string | null): OrchestratorView | undefined {
  return paneId === null ? undefined : orchestrators(state).find((o) => paneId === `hl:${o.name}`);
}

/** The name a #/desk/<name> hash gives (null: another route, or a malformed one); deskOf finds its orchestrator. */
export function deskName(hash: string): string | null {
  if (!hash.startsWith('#/desk/')) return null;
  try {
    return decodeURIComponent(hash.slice('#/desk/'.length));
  } catch {
    return null;
  }
}

/** The orchestrator a #/desk/<name> route names (or the agents list's old #/agents/<name>). */
export function deskOf(hash: string, state: AppState | null): OrchestratorView | undefined {
  let name: string;
  try {
    name = decodeURIComponent(hash.replace(/^#\/(?:desk|agents)\//, ''));
  } catch {
    return undefined;
  }
  return orchestrators(state).find((o) => o.name === name);
}

/** The Desk to open by default: the one last opened here (`lastDesk`), running or not, else the
 *  first running one, else the first configured. */
export function defaultDesk(state: AppState | null, lastDesk: string | null): OrchestratorView | undefined {
  const all = orchestrators(state);
  return all.find((o) => o.name === lastDesk) ?? all.find((o) => o.paneId) ?? all[0];
}

// An orchestrator's pane opens as its Desk; every other pane as its own view.
export function paneRoute(state: AppState | null, paneId: string): string {
  const o = orchestratorOfPane(state, paneId);
  return o ? deskHash(o.name) : `#/pane/${encodeURIComponent(paneId)}`;
}

/** The routes shown in front of another screen: a pane's drawer, Settings. */
export const isOverlay = (hash: string): boolean => hash.startsWith('#/pane/') || hash === '#/settings';

/** The screen under an overlay after arriving from `fromHash`: a Desk it came from; from another overlay (which it
 *  replaced) the same; else (a fresh open, a reload) none: #/desk, the default Desk it closes to. */
export function nextOverlayBase(fromHash: string | null, prev: string): string {
  if (fromHash?.startsWith('#/desk/')) return fromHash;
  return fromHash && isOverlay(fromHash) ? prev : '#/desk';
}

/** Whether the overlay's history entry sits right on its screen's (`base`), so a close can go back to it:
 *  opened from that screen; from another overlay (a replace) the same; else (a fresh open, a reload) not. */
export function nextOverlayOverBase(fromHash: string | null, base: string, prev: boolean): boolean {
  if (fromHash === base) return true;
  return fromHash && isOverlay(fromHash) ? prev : false;
}

export function resolveRoute(hash: string, state: AppState | null, lastDesk: string | null): Route {
  // Opening the app without a route (the PWA's start_url) lands on the default Desk (a stopped
  // one shows Start), replaced so the empty-hash entry stays out of history; before a State, the first one routes it.
  // #/desk (older links) too. No Desk in the State: the screen that says what one is, not a spinner that never ends.
  if ((!hash || hash === '#/desk') && state) {
    const desk = defaultDesk(state, lastDesk);
    return desk ? { kind: 'redirect', hash: deskHash(desk.name), replace: true } : { kind: 'none' };
  }
  if (!hash) return { kind: 'loading' };
  if (hash === '#/desk' || hash.startsWith('#/desk/')) {
    if (!state) return { kind: 'loading' };
    const o = deskOf(hash, state);
    return o ? { kind: 'desk', name: o.name, paneId: o.paneId } : { kind: 'redirect', hash: '#/desk', replace: true }; // gone: the default one
  }
  // a Desk's route from when Desks were Homes (a notification, a bookmark, an open tab): #/home/<name> is #/desk/<name>
  if (hash === '#/home' || hash.startsWith('#/home/')) return { kind: 'redirect', hash: `#/desk${hash.slice(6)}`, replace: true };
  // the agents list's old routes: #/agents/<name> its Desk, #/agents the default one
  if (hash === '#/agents' || hash.startsWith('#/agents/')) {
    if (!state) return { kind: 'loading' };
    const o = deskOf(hash, state);
    return { kind: 'redirect', hash: o ? deskHash(o.name) : '#/desk', replace: true };
  }
  if (hash.startsWith('#/pane/')) {
    let paneId: string;
    try {
      paneId = decodeURIComponent(hash.slice('#/pane/'.length));
    } catch {
      return { kind: 'redirect', hash: '#/desk', replace: true }; // malformed pane hash — don't break routing
    }
    // an orchestrator always opens as its Desk (notification clicks, stale links, …)
    const o = orchestratorOfPane(state, paneId);
    return o ? { kind: 'redirect', hash: deskHash(o.name), replace: true } : { kind: 'pane', paneId };
  }
  if (hash === '#/settings') return { kind: 'settings' };
  return { kind: 'redirect', hash: '#/desk', replace: true }; // #/ and anything else: the default Desk
}
