/**
 * nav.ts — the moves more than one screen makes: opening an overlay and closing it. An agent (#/pane/<id>)
 * opens in a drawer (app/AgentDrawer.tsx), Settings (#/settings) in a sheet (settings/SettingsSheet.tsx), in
 * front of the screen they were opened from (store.view.paneBackRoute), one at a time. Going from one
 * overlay to another replaces the history entry, so the phone's Back still closes it; a close goes back
 * to the entry under it when the overlay was opened on top of it here, else replaces itself with that
 * screen.
 */
import { apiPost } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import { deskNamed, deskTopics, deskTopicsRead, setTopic, store, topicPicks } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { isOverlay, paneRoute } from './routes.ts';

/** To `hash`: from an overlay to an overlay in place, else as a new history entry. */
export function go(hash: string): void {
  if (isOverlay(hash) && isOverlay(location.hash)) location.replace(hash);
  else location.hash = hash;
}

// the Desk Settings opens on ('+': the form for one more); null: the one on screen
let settingsOn: string | null = null;
// a field of that Desk's form to show, focused, as Settings opens there (openSettings's `field`)
let settingsField: SettingsField | null = null;
/** A field of a Desk's form in Settings (settings/DeskSettings.tsx) that openSettings can bring into view. */
export type SettingsField = 'repos';

/** Opens Settings (⚙) on `desk`'s part (settings/Settings.tsx; '+': the form for one more Desk), else on the Desk on screen; with
 *  `field`, that field of its form scrolled into view and focused (the repository picker's Edit…). */
export function openSettings(desk: string | null = null, field?: SettingsField): void {
  settingsOn = desk;
  settingsField = desk && field ? field : null;
  go('#/settings');
}

/** The form for one more Desk: no Desk's name (they are letters, digits, - and _). */
export const NEW_DESK = '+';
export const addDesk = (): void => openSettings(NEW_DESK);

/** The field of its Desk's form Settings is to show as it opens (openSettings's); null: none. */
export const settingsFieldAsked = (): SettingsField | null => settingsField;

/** The Desk Settings is to open on (openSettings); null: the one on screen. */
export const settingsDesk = (): string | null => settingsOn;
/** Settings has opened on it: the next open by a link or Back is on the Desk on screen again, and shows no field. */
export const settingsOpened = (): void => {
  settingsOn = null;
  settingsField = null;
};

/** Opens an agent the way a click on it does: on a PC (WIDE_QUERY) in herdr (focusInHerdr: the PC's herdr switches to its
 *  pane), on a phone in its drawer (showAgent); an orchestrator's pane is its Desk at every width. */
export function openAgent(paneId: string): void {
  const hash = paneRoute(store.appState, paneId);
  if (hash.startsWith('#/pane/') && matchMedia(WIDE_QUERY).matches) focusInHerdr(paneId);
  else go(hash);
}

/** Opens an agent in this app, its drawer (an orchestrator's pane: its Desk), at every width: a PC's Show here. */
export const showAgent = (paneId: string): void => go(paneRoute(store.appState, paneId));

/** Takes the user to blocked agent `paneId`'s question (its row's Answer…): its card in the Desk's chat on show
 *  (questions/QuestionCard.tsx), which opens itself on its `answer` event the next frame, after `close` (the phone's
 *  drawer of Desks it was tapped in; the focus left where it is, or a phone's keyboard would come up). With no card on
 *  show (an agent of no Desk, a stopped Desk's, nothing read, an overlay over the chat), its drawer (showAgent). */
export function answerAgent(paneId: string, close?: (focus?: boolean) => void): void {
  const card = isOverlay(location.hash)
    ? null
    : document.querySelector(`#screen [data-question-card="${CSS.escape(paneId)}"]`);
  if (!card) {
    showAgent(paneId);
    return;
  }
  close?.(false);
  requestAnimationFrame(() => card.dispatchEvent(new Event('answer')));
}

/** herdr's pane.focus: the PC's herdr switches to the pane's workspace, tab and pane; a toast says how it went (the
 *  browser can't bring the terminal to the front). */
export function focusInHerdr(paneId: string): void {
  apiPost(`/api/panes/${encodeURIComponent(paneId)}/focus`).then(
    () => showToast('Opened in herdr', 'Its pane has the focus in herdr'),
    (err: Error) => showToast('Could not open in herdr', err.message),
  );
}

const agentPanes = () =>
  (store.appState?.workspaces ?? []).flatMap((w) => w.tabs.flatMap((t) => t.panes)).filter((p) => p.agent);
/** The pane of the agent herdr names `name` (a [yoicks] notice's worker), if the State has one. */
export const paneNamed = (name: string) => agentPanes().find((p) => p.agent!.herdrName === name);

/** Opens the agent herdr names `name` (a [yoicks] notice's worker), or says none is: while an agent's
 *  name isn't known (agent.list fills names in a moment after an agent shows), it may be that one. */
export function openAgentNamed(name: string): void {
  const agents = agentPanes();
  const pane = paneNamed(name);
  if (pane) openAgent(pane.paneId);
  else if (agents.some((p) => p.agent!.herdrName === null))
    showToast('Agent not found', `${name} isn't known yet, or is gone: try again in a moment.`);
  else showToast('Agent not found', `No running agent is named ${name}.`);
}

/** Whether Desk `desk`'s chat is on show: that Desk running on screen, nothing over it. */
const deskChatShown = (desk: string): boolean =>
  store.view.deskMode && store.view.activePaneId === `hl:${desk}` && !isOverlay(location.hash);

/** Opens worker `name` as a click on its name does where Desk `desk` names it (its chat, a to-do item):
 *  that Desk's chat on show filtered to the worker's topic (`slug`: the one the name was in, else its latest), after
 *  `close` (a phone's drawer of Desks it was tapped in); filtered to it already, or none: the agent itself (openAgentNamed). */
export function openWorker(
  name: string,
  desk: string | null,
  slug?: string | null,
  close?: (focus?: boolean) => void,
): void {
  const t = desk && deskChatShown(desk) ? deskTopics() : null;
  const s =
    t?.desk === desk ? (slug ?? t.now.get(name) ?? t.list.find((x) => x.workers.includes(name))?.slug) : undefined;
  if (!s || (store.topic?.desk === desk && store.topic.slug === s)) {
    openAgentNamed(name);
    return;
  }
  close?.(false);
  setTopic(desk!, s);
}

let waits = 0; // the taps of a topic waiting for the topics to be read: the last one alone opens
/** Opens topic `slug` of Desk `desk` as a click on it does where a to-do item names it: that Desk's chat filtered to it,
 *  after `close` (a phone's drawer of Desks) and the overlay over it (an agent's drawer, its chat suspended under it: a
 *  PC's sidebar stays usable); one neither its chat nor its whole transcript has (store.ts's deskTopics; or no chat of
 *  that Desk's drawn), or the Desk not running (what the drawer would close to has no chat), a toast says so. */
export function openTopic(desk: string, slug: string, close?: (focus?: boolean) => void): void {
  const t = deskTopics(); // the chat a Desk's chat log publishes: on screen, or suspended under an overlay
  if (!deskNamed(desk)?.paneId) {
    showToast('Desk not running', `Try #${slug} again once it runs.`);
    return;
  }
  if (t?.desk !== desk || !t.list.some((x) => x.slug === slug)) {
    // its whole transcript's topics on their way (store.ts's readDeskTopics): looked for again once they are in, unless
    // the user moved on meanwhile (another tap of the kind, a topic picked or left, another screen)
    const wait = t?.desk === desk ? deskTopicsRead(desk) : null;
    if (wait) {
      const was = [++waits, topicPicks(), location.hash];
      void wait.then(() => {
        if (was[0] === waits && was[1] === topicPicks() && was[2] === location.hash) openTopic(desk, slug, close);
      });
      return;
    }
    showToast('Not in this chat', `The Desk's chat shown has no post on #${slug}.`);
    return;
  }
  close?.(false);
  closeOverlay();
  setTopic(desk, slug);
}

// The URL a close is under way from: a second close before the history moves (a tap on ✕ as an
// answer lands, say) would go back twice. And whether a Back of the app's is under way (`back`): a
// close waits for it, or the two would go back past the screen under the drawer. A Back onto an entry
// at the same URL (an image preview's) moves no hash, so popstate ends both.
let closing: string | null = null;
let traversing = false;
const moved = (): void => {
  closing = null;
  traversing = false;
};
addEventListener('hashchange', moved);
addEventListener('popstate', moved); // first: before a close waiting on the same popstate

/** Whether a close of the overlay on show is under way (its Back not landed yet). */
const closingDrawer = (): boolean => closing === location.href;

/** Whether `paneId` is the drawer's pane now, not closing. The hash, not view.activePaneId: it changes at
 *  once; a close going Back changes it only once that lands (closingDrawer). */
export const drawerShows = (paneId: string): boolean =>
  location.hash === `#/pane/${encodeURIComponent(paneId)}` && !closingDrawer();

/** The app's every history.back(), `n` entries: one close waits for it to land. */
export function back(n = 1): void {
  traversing = true;
  if (n > 1) history.go(-n);
  else history.back();
}

/** Closes the overlay on show (a drawer, Settings): back to the screen under it. An image preview open
 *  over a drawer (Modals.tsx) has an entry of its own at the same URL on top of the drawer's: Back takes
 *  it off (closing the preview), then the drawer closes; so with the preview's own Back under way. */
export function closeOverlay(): void {
  if (!isOverlay(location.hash) || closing === location.href) return;
  if (traversing || history.state?.imagePreview != null) {
    addEventListener('popstate', closeOverlay, { once: true });
    if (!traversing) back();
    return;
  }
  closing = location.href;
  if (store.view.paneOverBase) back();
  else location.replace(store.view.paneBackRoute);
}
