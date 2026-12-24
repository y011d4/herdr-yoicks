/**
 * notify.ts — the toasts (a store; app/Toasts.tsx draws it): short-lived results of what the user did, and the OS
 * notifications for a status push or a Desk's alert, closed as its pane opens (dismissNotificationsForPane).
 * Neither push toasts: a worker's progress shows on the Desk, a warning on its status bar.
 */
import { go } from '../app/nav.ts';
import { deskHash, paneRoute } from '../app/routes.ts';
import { cut, oneLine } from '../transcript/markdown.ts';
import type { WsAgentStatusMessage, WsOrchestratorAlertMessage } from '../types.ts';
import { DESKTOP_QUERY } from './composer-keys.ts';
import { deskNamed, findPane, store } from './store.ts';

export const STORAGE_NOTIF = 'herdr_notifications'; // 'true': OS notifications on (Settings)

// ── Toasts ────────────────────────────────────────────────────────────────────

export interface Toast {
  id: number;
  title: string;
  body: string;
  /** on its way out (the toast-out animation) */
  fading: boolean;
}

const TOAST_MAX = 10;
const FADE_MS = 300;

let toasts: readonly Toast[] = [];
let seq = 0;
const listeners = new Set<() => void>();

function setToasts(next: readonly Toast[]): void {
  toasts = next;
  for (const fn of listeners) fn();
}

export const getToasts = (): readonly Toast[] => toasts;

export function subscribeToasts(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** A toast, gone after 4s; the stack keeps the newest TOAST_MAX (fading ones count). */
export function showToast(title: string, body: string): void {
  const id = ++seq;
  setToasts([...toasts, { id, title, body, fading: false }].slice(-TOAST_MAX));
  setTimeout(() => dismissToast(id), 4_000);
}

/** Removes a toast at once. */
export function removeToast(id: number): void {
  if (toasts.some((t) => t.id === id)) setToasts(toasts.filter((t) => t.id !== id));
}

/** Fades a toast out, then removes it. */
export function dismissToast(id: number): void {
  if (!toasts.some((t) => t.id === id)) return;
  setToasts(toasts.map((t) => (t.id === id ? { ...t, fading: true } : t)));
  setTimeout(() => removeToast(id), FADE_MS);
}

/** Every toast, at once (the tests' reset). */
export const clearToasts = (): void => setToasts([]);

// ── A status push ─────────────────────────────────────────────────────────────

const ASKED = 160; // characters of a question in a notification

/** An agent_status push: for blocked/done an OS notification while the window isn't in use (away), notifications are on
 *  and permitted. A PC has the blocked alone, as what waits for the user, by the name its row has: there, each agent's
 *  done was noise. A Desk's blocked says what it asks, from the State, which comes first; a worker's can't: its question
 *  is read only once a card or a row shows it blocked, after this push. The words go nowhere but this device's
 *  notification (ntfy and herdr's on the PC get none). */
export function notifyAgentStatus({ paneId, agent, to, workspaceLabel, tabLabel }: WsAgentStatusMessage): void {
  const pc = isPc();
  if (to !== 'blocked' && (pc || to !== 'done')) return;
  const who = [workspaceLabel, tabLabel].filter(Boolean).join(' / '); // a headless orchestrator has no tab
  const desk = store.appState?.orchestrators?.find((o) => o.paneId === paneId);
  const asks = (to === 'blocked' && desk?.headless?.pending?.questions?.map((q) => q.question).join(' / ')) || '';
  const name = (pc && findPane(paneId)?.pane.agent?.herdrName) || (agent ?? 'Agent');
  osNotify(
    `${name} ${pc ? 'needs an answer' : to}`,
    [who, cut(oneLine(asks), ASKED)].filter(Boolean).join(': '),
    paneId,
  );
}

/** An orchestrator_alert push: a Desk's new warning, or with no name a failed Claude Code check. While away, an OS
 *  notification whose tap opens its Desk (the check's: Settings). A to-do reminder has a tag of its own: it often comes
 *  as the Desk's turn that checked the item ends, whose done would replace it under the Desk's pane tag. */
export function notifyOrchestratorAlert({ name, kind, message }: WsOrchestratorAlertMessage): void {
  const o = deskNamed(name);
  const title = name ? `${o?.label || name}: ${kind}` : 'Claude Code check failed';
  // a tag that is a hash opens there (sw.ts)
  const tag = !name ? '#/settings' : kind === 'todo' ? deskHash(name) : `hl:${name}`;
  osNotify(title, message, tag);
}

/** The user isn't at this window: it is hidden or, on a PC, hasn't the focus, as one on another monitor or on a workspace in
 *  the back is never `hidden`. The browser's own UI or its devtools in front of the page look the same from here: told then
 *  too, rather than never. A phone's goes by hidden alone: without the focus (under its notification shade, say) the app is
 *  still what it shows. */
export const away = (): boolean => document.hidden || (isPc() && !document.hasFocus());
export const isPc = (): boolean => matchMedia(DESKTOP_QUERY).matches;

function osNotify(title: string, body: string, paneId: string): void {
  if (
    away() &&
    localStorage.getItem(STORAGE_NOTIF) === 'true' &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    showSystemNotification(title, body, paneId);
  }
}

// ── System (OS) notifications ─────────────────────────────────────────────────

// Shown through the service worker's registration, not `new Notification()`: the constructor throws on Android, and
// only SW-shown notifications are reachable via getNotifications() to close them later. Without a registration (a
// desktop) the page constructor is the fallback.
//
// tag === paneId: a pane's successive pushes coalesce to one OS entry (the latest wins), and it is the key
// dismissNotificationsForPane() matches on.

function showSystemNotification(title: string, body: string, paneId: string): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  // out of the user's sight: the window not in use, or Settings covering this pane
  const onShow = () => tagsOf(store.view.activePaneId).includes(paneId);
  const unseen = () => away() || (store.view.settingsOpen && onShow());
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistration()
      .then(async (reg) => {
        if (reg?.active && isPc() && !(await isGiven(reg.active, `${paneId} ${title} ${body}`))) return;
        // The window may have come into use meanwhile, its dismiss run before this notification
        // exists: check again, or a pane in sight keeps a stale one (one Settings covers isn't seen: shown).
        if (!unseen()) return;
        if (!reg) {
          pageNotification(title, body, paneId);
          return;
        }
        // showNotification() is async too: the dismiss on coming back (App.tsx) can miss it, so once it exists, close it if
        // the user now looks at this very pane (in this window; in another of theirs, these few ms aren't covered).
        return reg.showNotification(title, notificationOptions(body, paneId)).then(() => {
          if (!unseen() && onShow()) dismissNotificationsForPane(paneId);
        });
      })
      .catch(() => {
        if (unseen()) pageNotification(title, body, paneId);
      });
  } else {
    pageNotification(title, body, paneId);
  }
}

/** Whether this window is the one of the browser's to tell `tell` (sw.ts decides). No answer (an older service worker, right
 *  after a deploy): yes, as one too many is better than none. */
const isGiven = (sw: ServiceWorker, tell: string): Promise<boolean> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e: MessageEvent<boolean>) => resolve(e.data);
    setTimeout(resolve, 3_000, true);
    sw.postMessage({ tell }, [port2]);
  });

// renotify: a new one replacing the pane's older one still in the notification center alerts again; without it the
// replacement is silent. TypeScript's DOM lib dropped renotify, browsers didn't.
const notificationOptions = (body: string, paneId: string): NotificationOptions =>
  ({ body, tag: paneId, renotify: true }) as NotificationOptions;

// Page-constructor notifications are not reachable via getNotifications(): tracked per pane to close on its open.
const pageNotifications = new Map<string, Notification[]>();

function pageNotification(title: string, body: string, paneId: string): void {
  try {
    const n = new Notification(title, notificationOptions(body, paneId));
    n.onclick = () => {
      window.focus();
      go(paneId.startsWith('#/') ? paneId : paneRoute(store.appState, paneId));
    };
    const list = pageNotifications.get(paneId) ?? [];
    list.push(n);
    pageNotifications.set(paneId, list);
    n.addEventListener('close', () => {
      const cur = pageNotifications.get(paneId);
      if (!cur) return;
      const rest = cur.filter((x) => x !== n);
      if (rest.length) pageNotifications.set(paneId, rest);
      else pageNotifications.delete(paneId);
    });
  } catch {
    // `new Notification()` is an illegal constructor on some platforms — ignore
  }
}

// A pane's notifications' tags: a Desk's, its to-do reminders' too (its route).
const tagsOf = (paneId: string | null): string[] =>
  !paneId ? [] : paneId.startsWith('hl:') ? [paneId, deskHash(paneId.slice(3))] : [paneId];

/** Close any OS notifications for a pane once its page is opened (a Desk's: its to-do reminders' too). */
export function dismissNotificationsForPane(paneId: string): void {
  const tags = tagsOf(paneId);
  for (const tag of tags) {
    const tracked = pageNotifications.get(tag);
    if (tracked) {
      for (const n of tracked) n.close();
      pageNotifications.delete(tag);
    }
  }
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .getRegistration()
    .then((reg) =>
      Promise.all(tags.map((tag) => reg?.getNotifications({ tag }).then((ns) => ns.forEach((n) => n.close())))),
    )
    .catch(() => {});
}
