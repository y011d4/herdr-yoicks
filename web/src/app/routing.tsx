/**
 * app/routing.tsx — what a hash shows, decided in routes.ts (resolveRoute) and rendered here (handleRoute). Each render
 * of a route replaces the screen and its topbar with fresh instances (a new key), so a screen's effects always start
 * over; only a Desk under an overlay (a pane's drawer, Settings), and back from it, stays as it is. Every State and WS
 * message lands here too (onStateUpdate, handleWsMessage), and the agent and Desk flows that replace a pane (Clear,
 * Reload) hold the screen through the gap.
 */
import { Center, Loader } from '@mantine/core';
import { deskTopbar, stoppedDeskTopbar } from '../chat/DeskBar.tsx';
import { Pane } from '../chat/Pane.tsx';
import type { AgentActions } from '../chat/PaneHeader.tsx';
import { closePaneView, paneViewOnState, resumePaneView, suspendPaneView } from '../chat/pane-state.ts';
import { openingMode } from '../chat/pane-view.ts';
import { NoDesks, noDesksTopbar, StoppedDesk } from '../chat/StoppedDesk.tsx';
import { onRulesReload } from '../settings/RulesSheet.tsx';
import { apiGet, apiPost, getToken, headlessName, orchestratorPost, setToken } from '../shared/api.ts';
import { askedQuestions, endedTurns } from '../shared/desk-news.ts';
import {
  dismissNotificationsForPane,
  notifyAgentStatus,
  notifyOrchestratorAlert,
  showToast,
} from '../shared/notify.ts';
import { playNews } from '../shared/sound.ts';
import { findPane, lastDesk, markPaneSeen, STORAGE_DESK, setAppState, setTopic, store } from '../shared/store.ts';
import { wsConnect, wsSendWatch } from '../shared/ws.ts';
import { addedTodos } from '../todos/todos.ts';
import type { AppState, ClearResponse, WsMessage } from '../types.ts';
import { confirmClear, confirmGoBack, confirmModal, openRename, stopAgentFlow } from './Modals.tsx';
import { closeOverlay, drawerShows, focusInHerdr, showAgent } from './nav.ts';
import { deskHash, deskOf, nextOverlayBase, nextOverlayOverBase, resolveRoute } from './routes.ts';
import { BARE, closeSheet, openSheet, setSettingsOpen, sheet, show, shown, view } from './shell.ts';
import { Token } from './Token.tsx';

// the screen for a State with no Desk (one element: shown once, however many States re-route onto it)
const NO_DESKS = <NoDesks />;

// The Desk under the drawer, its view waiting (chat/pane-state.ts's suspendPaneView): its hash and its pane then.
let coveredDesk: { hash: string; paneId: string | null } | null = null;

// Opening a done pane (or watching it finish) with the page visible counts as seeing it. Kept on the
// phone only: herdr can only mark a pane seen by focusing it, which would switch the PC's screen.
// Recorded against herdr's completionSeq, which follows the done status by a moment; until then each
// state push while the pane is open retries. Not while the bridge is cut off from herdr: the pane
// state shown may be stale.
export function markActivePaneSeen(): void {
  // not a Desk under Settings either: out of sight (seen as Settings closes)
  if (!view.activePaneId || document.hidden || view.settingsOpen || !store.appState?.connected) return;
  const agent = findPane(view.activePaneId)?.pane.agent;
  if (
    agent?.status !== 'done' ||
    agent.completionSeq == null ||
    store.seenDone[view.activePaneId] === agent.completionSeq
  )
    return;
  markPaneSeen(view.activePaneId);
}

// ── Server messages ───────────────────────────────────────────────────────────

// The socket the last State came on (store.wsOpens; 0: none, a poll's).
let stateSocket = 0;

// Every WS message lands here, a fallback-polled state as a `state` message (ws.ts);
// the open pane's view hears its own (pane-view.ts).
export function handleWsMessage(msg: WsMessage): void {
  if (msg.type === 'state') {
    // a Desk's question, new to-do item or turn's reply: its sound, only against a State that came on this same socket (a
    // socket's first, a load's or a reconnect's, has the Desks as they are, and a poll's may follow a gap)
    const socket = store.wsConnected ? store.wsOpens : 0;
    if (socket && socket === stateSocket) {
      const [prev, next] = [store.appState, msg.state];
      playNews({
        todos: addedTodos(prev, next),
        questions: askedQuestions(prev, next),
        replies: endedTurns(prev, next),
      });
    }
    stateSocket = socket;
    setAppState(msg.state);
    onStateUpdate();
  } else if (msg.type === 'agent_status') {
    notifyAgentStatus(msg); // for blocked/done an OS notification while the window isn't in use
  } else if (msg.type === 'orchestrator_alert') {
    notifyOrchestratorAlert(msg); // a headless orchestrator's new warning (or a failed Claude Code check)
  } else if (msg.type === 'pane_gone') {
    onPaneGone(msg.paneId);
  }
  // pane_output, transcript_items: the open pane's view (pane-view.ts); pong — no-op
}

// ── The open pane going away ──────────────────────────────────────────────────
// Pane views only show a pane; leaving it when it closes, and holding a Desk while
// its orchestrator is replaced, happen here.

/** The open pane no longer exists: say so and close its drawer. Its view stops now and it is no longer
 *  the open pane: a close going back lands a moment later, and a state meanwhile says nothing again. */
function leaveClosedPane(): void {
  showToast('Pane closed', 'This pane no longer exists.');
  closePaneView();
  view.activePaneId = null;
  closeOverlay();
}

/** herdr closed a pane (pane_gone): the open one leaves; a Desk's orchestrator going is the State's to show. */
function onPaneGone(paneId: string): void {
  if (paneId !== view.activePaneId || paneId === clearingPane) return; // a Clear's old pane: its drawer waits for the new one
  if (!view.deskMode) leaveClosedPane();
}

/** A state on a Desk whose orchestrator's pane changed: started, it re-routes onto it; none shows the stopped Desk,
 *  unless a Clear is replacing its child (true: either happened). Its child back under the same hl:<name> after a
 *  Clear's gap is the replacement: the hold ends, the view goes on (its transcript resets to the new session). */
function deskReplaced(hash: string): boolean {
  const id = deskOf(hash, store.appState)?.paneId ?? null;
  if (id === view.activePaneId) {
    // unchanged: a Clear in flight keeps holding (deskClearing), until its gap is over
    if (id && deskLostTimer) stopHoldingDesk();
    return false;
  }
  if (id || !deskClearing) {
    stopHoldingDesk();
    handleRoute();
  } else holdHomeForReplacement(); // gone mid-Clear: the replacement is on its way
  return true;
}

// ── State update handler ──────────────────────────────────────────────────────

// Every state — WS push, startup/sign-in fetch, fallback poll — lands here, so
// this is also where a first state routes the app, whichever source wins the race.
export function onStateUpdate(): void {
  if (openDefaultDesk()) return; // first state of a fresh open: decide the Desk
  // Nothing rendered yet (startup), or the token was just (re-)entered and the
  // token screen is still up: render the current route.
  if (!routeRendered || view.screen === 'token') {
    handleRoute();
    return;
  }
  const hash = location.hash;
  if (hash.startsWith('#/pane/')) {
    // If the pane vanished (e.g. seen via /api/state polling while the WS is
    // down, so the pane_gone push can't fire), leave the now-stale view.
    if (view.activePaneId && view.activePaneId !== clearingPane && !findPane(view.activePaneId)) {
      leaveClosedPane();
      return;
    }
    markActivePaneSeen(); // it may have just finished while on screen
    paneViewOnState(); // the answer panel: the agent may have just become (un)blocked (the rest follows the store: chat/Pane.tsx)
  } else if (hash.startsWith('#/desk/')) {
    if (deskReplaced(hash)) return;
    markActivePaneSeen(); // the orchestrator may have just finished while on screen
    paneViewOnState();
  } else if (hash === '#/settings' && view.deskMode) {
    // a Desk running on under Settings
    const o = deskOf(view.paneBackRoute, store.appState);
    if (o && o.paneId !== view.activePaneId) {
      // its orchestrator started, stopped or replaced: drawn afresh under it
      if (!o.paneId && deskClearing) {
        holdHomeForReplacement();
        return;
      } // a Clear's gap: the replacement is on its way
      stopHoldingDesk();
      closePaneView();
      showDesk(o.name, o.paneId, view.paneBackRoute);
      wsSendWatch();
      return;
    }
    if (o?.paneId && deskLostTimer) stopHoldingDesk(); // its child back after a Clear's gap, under it
    markActivePaneSeen();
    paneViewOnState();
  }
}

// ── Routing ───────────────────────────────────────────────────────────────────

// Opening the app without a route (the PWA's start_url) is decided once, on the first
// state (resolveRoute): location.replace keeps the empty-hash entry out of history.
function openDefaultDesk(): boolean {
  if (location.hash) return false;
  const route = resolveRoute('', store.appState, lastDesk());
  if (route.kind !== 'redirect') return false; // no state yet
  location.replace(route.hash);
  return true;
}

// Set once a route has been rendered: until then, the first state (WS push or
// fetch, whichever lands first) renders it (onStateUpdate).
export let routeRendered = false;

// A cleared orchestrator leaves a gap: its old pane is gone before the replacement is
// detected as an agent. Its Desk holds through that gap instead of showing the stopped
// Desk, and gives up only if no orchestrator shows up in time.
const DESK_REPLACE_GRACE_MS = 8_000;
let deskLostTimer: ReturnType<typeof setTimeout> | null = null;
let deskClearing = false; // a Desk's Clear is in flight or replacing its orchestrator
let deskReplacing = 0; // counts the Clears and Reloads of a Desk: a late answer acts only while its own is the last

function holdHomeForReplacement(): void {
  if (deskLostTimer) return;
  deskLostTimer = setTimeout(() => {
    deskLostTimer = null;
    deskClearing = false;
    const covered = location.hash === '#/settings' && view.deskMode; // a Desk running on under Settings
    const hash = covered ? view.paneBackRoute : location.hash;
    if (!hash.startsWith('#/desk/') || deskOf(hash, store.appState)?.paneId) return; // left, or onStateUpdate re-resolved
    showToast('Orchestrator stopped', 'It did not come back.');
    if (covered)
      onStateUpdate(); // the stopped Desk, drawn afresh under Settings
    else handleRoute(); // the stopped Desk
  }, DESK_REPLACE_GRACE_MS);
}

function stopHoldingDesk(): void {
  if (deskLostTimer) clearTimeout(deskLostTimer);
  deskLostTimer = null;
  deskClearing = false;
}

export function handleRoute(e?: Event): void {
  if (!getToken()) {
    stopHoldingDesk();
    renderTokenScreen();
    return;
  }
  if (openDefaultDesk()) return; // the hashchange re-enters handleRoute
  routeRendered = true;
  const from = e instanceof HashChangeEvent ? new URL(e.oldURL).hash : null;
  const route = resolveRoute(location.hash, store.appState, lastDesk());
  if (route.kind === 'settings') {
    openSettingsRoute(from);
    wsSendWatch();
    return;
  }
  if (route.kind !== 'redirect') setSettingsOpen(false);
  // back from Settings over a Desk, which ran on under it: it stays as it is, in sight again (also while a
  // Clear's replacement is on its way: the hold goes on)
  if (
    route.kind === 'desk' &&
    from === '#/settings' &&
    view.deskMode &&
    shown.hash === location.hash &&
    (view.activePaneId === route.paneId || (deskClearing && !route.paneId))
  ) {
    if (view.activePaneId) dismissNotificationsForPane(view.activePaneId);
    markActivePaneSeen();
    wsSendWatch();
    return;
  }
  stopHoldingDesk(); // a route rendered afresh (left the Desk, or its replacement is in) ends any hold

  // Back from a drawer onto the Desk under it, its orchestrator's pane the same: its view goes on as it
  // was, nothing drawn afresh (a new view would empty its chat until the transcript came again).
  if (
    route.kind === 'desk' &&
    sheet?.open &&
    coveredDesk?.hash === location.hash &&
    coveredDesk.paneId === route.paneId &&
    shown.hash === location.hash
  ) {
    closePaneView(); // the drawer's
    closeSheet();
    coveredDesk = null;
    view.deskMode = true;
    view.activePaneId = route.paneId;
    resumePaneView();
    if (route.paneId) dismissNotificationsForPane(route.paneId);
    markActivePaneSeen();
    wsSendWatch();
    return;
  }
  // A drawer opening over the Desk on screen: the Desk's view waits under it, not ended.
  if (route.kind === 'pane' && view.deskMode && !sheet?.open && shown.hash) {
    coveredDesk = { hash: shown.hash, paneId: view.activePaneId };
    suspendPaneView();
  } else if (route.kind !== 'pane') coveredDesk = null;

  closePaneView(); // the drawer's pane, or a Desk's (left)
  view.activePaneId = null;
  view.deskMode = false;

  if (route.kind === 'pane') {
    openPaneRoute(route.paneId, from);
    wsSendWatch();
    return;
  }
  if (route.kind !== 'redirect') closeSheet();
  if (route.kind === 'redirect') {
    if (route.replace) location.replace(route.hash);
    else location.hash = route.hash;
    return;
  }
  if (route.kind === 'loading') {
    // can't resolve the orchestrator yet — the first state re-routes (onStateUpdate)
    routeRendered = false;
    show(
      'loading',
      <Center flex={1}>
        <Loader size={20} />
      </Center>,
      BARE,
    );
  } else if (route.kind === 'none') {
    // no Desk to open: what one is, and Add a Desk (Settings in reach). Each State re-routes, as while loading: the
    // first Desk there is (added, then taken up by the bridge's restart) opens
    routeRendered = false;
    if (shown.node !== NO_DESKS) show('loading', NO_DESKS, noDesksTopbar());
  } else if (route.kind === 'desk') {
    showDesk(route.name, route.paneId, location.hash);
  }

  wsSendWatch(); // sync the server-side pane watch with the current route
}

/** The screen under an overlay that has none on show (opened afresh: a notification, a reload): an empty one with the
 *  bare topbar. A Desk is drawn only as it is on show: under the drawer its view would run beside the drawer's; closing
 *  the overlay goes to `base` (#/desk: the default Desk), drawn then. */
const showBase = (base: string): void => show('loading', null, BARE, base);

/** #/settings: Settings in front of the screen it was opened from, as it is (a Desk's view running on),
 *  else in front of showBase's. Opened from a pane's drawer, in the drawer's place (it replaced
 *  the drawer's entry: nav.ts's go), over the drawer's screen. */
function openSettingsRoute(from: string | null): void {
  setSettingsOpen(true); // first: a Desk drawn under it is out of sight (markActivePaneSeen)
  if (from === null && shown.hash === view.paneBackRoute) return; // drawn again with no hash change: as it is
  const base = nextOverlayBase(from, view.paneBackRoute);
  if (sheet?.open) {
    // one overlay at a time
    closePaneView(); // the drawer's
    view.activePaneId = null;
    view.deskMode = false;
    closeSheet();
    // the drawer's Desk under it, its view waiting: it goes on under Settings as it was (drawn afresh when
    // its orchestrator's pane changed meanwhile)
    const o = base.startsWith('#/desk/') && shown.hash === base ? deskOf(base, store.appState) : undefined;
    if (o && coveredDesk?.hash === base && coveredDesk.paneId === o.paneId && resumePaneView()) {
      view.deskMode = true;
      view.activePaneId = o.paneId;
    } else if (o) showDesk(o.name, o.paneId, base);
    coveredDesk = null;
  }
  if (shown.hash !== base) {
    closePaneView();
    view.activePaneId = null;
    view.deskMode = false;
    showBase(base);
  }
  view.paneOverBase = nextOverlayOverBase(from, base, view.paneOverBase);
  view.paneBackRoute = base;
}

/** #/pane/<id>: the pane in the drawer, over the Desk it was opened from (left as it is: its view stopped, its chat
 *  as it was), else over showBase's. */
function openPaneRoute(paneId: string, from: string | null): void {
  const base = nextOverlayBase(from, view.paneBackRoute);
  if (shown.hash !== base) showBase(base);
  view.paneOverBase = nextOverlayOverBase(from, base, view.paneOverBase);
  view.paneBackRoute = base;
  view.activePaneId = paneId;
  // A pane view mounts after the route's watch goes out (handleRoute's wsSendWatch): set the mode it
  // opens on now, or that watch follows the last pane's view.
  view.paneViewMode = openingMode(paneId);
  dismissNotificationsForPane(paneId);
  markActivePaneSeen();
  openSheet(paneId);
}

// ── Token screen ──────────────────────────────────────────────────────────────

export function renderTokenScreen(message?: string): void {
  closePaneView();
  view.activePaneId = null;
  closeSheet(true);
  setSettingsOpen(false);
  show('token', <Token message={message} onToken={signIn} />);
}

export function signIn(token: string): void {
  setToken(token);
  setAppState(null); // drop pre-expiry state, so whichever of WS / HTTP lands first wins
  wsConnect();
  apiGet('/api/state')
    .then((state) => {
      if (store.appState) return; // a WS push landed first: it is newer and has routed already
      setAppState(state as AppState);
      onStateUpdate(); // routes off the token screen
    })
    .catch((err: Error) => {
      // a WS state push already proved the token and opened the app: keep it
      if (err.message !== '401' && !store.appState) {
        renderTokenScreen('Could not connect. Check the token and try again.');
      }
    });
}

// ── Agent lifecycle UI (rename / clear / stop) ────────────────────────────────

// A pane's ⋮ (chat/PaneHeader.tsx's AgentMenu); a Desk's (its DeskMenu) goes through the same confirm flows. A
// headless orchestrator's (hl:<name>) go to /api/orchestrators/:name/*: it has no herdr pane.
export function agentActions(paneId: string): AgentActions {
  return {
    rename: () => {
      const agent = findPane(paneId)?.pane.agent;
      openRename(paneId, agent?.displayName || agent?.name || '');
    },
    clear: () => {
      void clearAgentFlow(paneId);
    },
    stop: () => {
      void stopAgentFlow(paneId);
    },
    openInHerdr: () => focusInHerdr(paneId),
  };
}

// The pane a Clear is replacing: its going is expected (its drawer stays for the new pane).
let clearingPane: string | null = null;

async function clearAgentFlow(paneId: string): Promise<void> {
  const hl = headlessName(paneId);
  const ok = hl
    ? confirmClear()
    : confirmModal(
        'Clear agent?',
        'Starts a fresh session (same profile & directory) and closes the current one. In-session context is lost.',
        'Clear',
        false,
      );
  if (!(await ok)) return;
  if (view.deskMode) {
    deskClearing = true;
    deskReplacing++;
  } // the gap before the replacement isn't a stop
  else clearingPane = paneId;
  try {
    const res = hl
      ? await orchestratorPost<{ paneId: string }>(hl, 'clear')
      : await apiPost<ClearResponse>(`/api/agents/${encodeURIComponent(paneId)}/clear`);
    showToast('Cleared', 'Started a fresh session');
    if (hl && store.topic?.desk === hl) setTopic(hl, null); // a topic gone with it
    // Clearing an orchestrator keeps the user on its Desk: the state may not know the
    // replacement yet, so stay on #/desk/<name> and let onStateUpdate re-resolve it. The hold's
    // timer bounds the Clear's flag too: it ends within 8s even if no gap is ever seen.
    if (view.deskMode) {
      if (deskClearing) holdHomeForReplacement();
      return;
    }
    if (!drawerShows(paneId)) return; // another pane (or none) opened meanwhile: it stays
    if (res.paneId)
      showAgent(res.paneId); // the replacement, in the drawer the Clear came from
    else closeOverlay();
  } catch (err) {
    stopHoldingDesk();
    showToast('Clear failed', (err as Error).message);
    if (view.deskMode)
      handleRoute(); // it may have stopped meanwhile: show what the State says
    else if (drawerShows(paneId) && !findPane(paneId)) leaveClosedPane(); // gone, the Clear failed or not
  } finally {
    if (clearingPane === paneId) clearingPane = null;
  }
}

// A Desk's Reload (its ⋮'s Reload rules, its Rules sheet's Reload now): its child starts again on the same session and reads its rules as
// they are now; or, for a message's Go back to before this…, on a new one that ends right `before` it. The gap in
// between is held as a Clear's (the same hl:<name> comes back; its chat goes on). A failure
// touches the screen only while that Desk is still the one on show (another Desk opened meanwhile has its own state)
// and no Clear or Reload was begun since (that one holds the Desk now).
async function reloadDeskFlow(name: string, before?: string): Promise<void> {
  if (before && !(await confirmGoBack())) return;
  const mine = ++deskReplacing;
  deskClearing = true;
  try {
    await orchestratorPost(name, before ? 'rewind' : 'reload', { message: before });
    if (before && store.topic?.desk === name) setTopic(name, null); // it may have begun after it
    if (before) showToast('Went back', 'The orchestrator goes on from before it');
    else showToast('Rules reloaded', 'The orchestrator started again on its session');
    wsSendWatch(); // the chat of the session it runs on now, at once
    if (mine === deskReplacing && deskClearing) holdHomeForReplacement(); // bounds the flag, as a Clear's; one begun since has its own
  } catch (err) {
    showToast(before ? 'Could not go back' : 'Reload failed', (err as Error).message);
    if (mine !== deskReplacing) return; // a Clear or a Reload begun since holds the Desk now
    if (location.hash !== deskHash(name)) {
      if (deskClearing) holdHomeForReplacement();
      return;
    }
    stopHoldingDesk();
    if (view.deskMode) handleRoute(); // it may have stopped meanwhile: show what the State says
  }
}
onRulesReload((name) => {
  void reloadDeskFlow(name);
});

// ── A running Desk ────────────────────────────────────────────────────────────

/** The Desk `hash` (#/desk/<name>): its orchestrator's pane running (`paneId`), else stopped. */
function showDesk(name: string, paneId: string | null, hash: string): void {
  view.deskMode = true;
  view.activePaneId = paneId;
  try {
    localStorage.setItem(STORAGE_DESK, name);
  } catch {
    /* memory-only */
  }
  if (paneId) {
    if (!view.settingsOpen) dismissNotificationsForPane(paneId); // under Settings: as it closes
    markActivePaneSeen();
    view.paneViewMode = openingMode(paneId); // as openPaneRoute's
    const actions = {
      clear: () => {
        void clearAgentFlow(paneId);
      },
      stop: () => {
        void stopAgentFlow(paneId);
      },
      reload: () => {
        void reloadDeskFlow(name);
      },
      goBack: (id: string) => {
        void reloadDeskFlow(name, id);
      },
    };
    show('pane', <Pane paneId={paneId} desk actions={actions} name={name} />, deskTopbar(paneId, name, actions), hash);
  } else {
    // its warnings offer Clear while stopped too (a fresh session)
    show(
      'pane',
      <StoppedDesk
        name={name}
        clear={() => {
          void clearAgentFlow(`hl:${name}`);
        }}
      />,
      stoppedDeskTopbar(name),
      hash,
    );
  }
}
