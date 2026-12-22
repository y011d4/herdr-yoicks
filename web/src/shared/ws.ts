/**
 * ws.ts — the bridge WebSocket: pings, reconnects with backoff, polls /api/state while it is down (as `state`
 * messages to the onWsMessage listeners) and keeps the server-side watches in step with the pane on screen.
 */

import type { AppState, WsMessage } from '../types.ts';
import { apiGet, getToken } from './api.ts';
import { emit, store } from './store.ts';
import { watchMessages } from './watch.ts';

const WS_PING_INTERVAL_MS = 30_000;
const WS_RECONNECT_BASE_MS = 1_000;
const WS_RECONNECT_MAX_MS = 15_000;
const STATE_POLL_INTERVAL_MS = 10_000; // fallback when WS is down

let wsSocket: WebSocket | null = null;
let wsReconnectDelay = WS_RECONNECT_BASE_MS;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let wsPingTimer: ReturnType<typeof setInterval> | null = null;
let statePollTimer: ReturnType<typeof setInterval> | null = null;

const listeners = new Set<(msg: WsMessage) => void>();

export function onWsMessage(fn: (msg: WsMessage) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function dispatch(msg: WsMessage): void {
  for (const fn of listeners) fn(msg);
}

export function wsConnect(): void {
  const token = getToken();
  if (!token) return;
  if (wsSocket && wsSocket.readyState <= 1 /* OPEN or CONNECTING */) return;

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws: WebSocket;
  try {
    // the token as a subprotocol, never in the URL (a proxy's access log keeps that); the bridge answers 'yoicks'
    ws = new WebSocket(`${proto}//${location.host}/ws`, ['yoicks', `yoicks.token.${token}`]);
  } catch {
    startStatePoll(); // a token no protocol can carry (a space): polled instead, whose 401 signs out
    return;
  }
  wsSocket = ws;

  ws.addEventListener('open', () => {
    store.wsConnected = true;
    store.wsOpens++;
    wsReconnectDelay = WS_RECONNECT_BASE_MS;
    emit();
    stopStatePoll();
    wsSendWatch(); // re-establish pane watch after reconnect

    if (wsPingTimer) clearInterval(wsPingTimer);
    wsPingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, WS_PING_INTERVAL_MS);
  });

  ws.addEventListener('message', (evt: MessageEvent<string>) => {
    let msg: WsMessage;
    try {
      msg = JSON.parse(evt.data) as WsMessage;
    } catch {
      return;
    }
    dispatch(msg);
  });

  ws.addEventListener('close', () => {
    // A delayed close from a socket we've already replaced isn't ours to act on.
    if (wsSocket !== ws) return;
    store.wsConnected = false;
    emit();
    if (wsPingTimer) clearInterval(wsPingTimer);
    // signed out (a 401 too): no polling, no reconnect
    if (!getToken()) return;
    startStatePoll();
    scheduleWsReconnect();
  });

  ws.addEventListener('error', () => {
    // close event will follow
  });
}

function scheduleWsReconnect(): void {
  if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
  wsReconnectTimer = setTimeout(() => {
    wsConnect();
    wsReconnectDelay = Math.min(wsReconnectDelay * 2, WS_RECONNECT_MAX_MS);
  }, wsReconnectDelay);
}

// The server's watches for the active pane (watch.ts decides); re-sent on reconnect and mode switches.
export function wsSendWatch(): void {
  if (!wsSocket || wsSocket.readyState !== WebSocket.OPEN) return;
  const { activePaneId, paneViewMode } = store.view;
  for (const m of watchMessages(activePaneId, paneViewMode, document.hidden)) wsSocket.send(JSON.stringify(m));
}

// ── Fallback state polling (when WS is down) ──────────────────────────────────

function startStatePoll(): void {
  if (statePollTimer) return;
  statePollTimer = setInterval(async () => {
    if (!getToken()) return;
    try {
      const state = (await apiGet('/api/state')) as AppState;
      // the socket back meanwhile: its own State is newer, and one dispatched now would pass for one that came on it
      if (store.wsConnected) return;
      dispatch({ type: 'state', state });
    } catch {
      // the next poll tries again
    }
  }, STATE_POLL_INTERVAL_MS);
}

function stopStatePoll(): void {
  if (statePollTimer) clearInterval(statePollTimer);
  statePollTimer = null;
}

/** Sign-out: close the socket for good (its late close is ignored) and stop every timer. */
export function wsSignOut(): void {
  if (wsSocket) {
    wsSocket.close();
    wsSocket = null;
  }
  if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
  wsReconnectDelay = WS_RECONNECT_BASE_MS;
  if (wsPingTimer) clearInterval(wsPingTimer);
  stopStatePoll();
  store.wsConnected = false;
}
