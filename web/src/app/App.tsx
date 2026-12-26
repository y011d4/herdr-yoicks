/**
 * app/App.tsx — the app shell, drawn into #app: on a wide screen the PC sidebar, the rail of Desks (desk/Sidebar.tsx;
 * a phone has them in a drawer, desk/DeskDrawer.tsx), the topbar (the screen on show fills its three slots), the connection dot and the reconnect
 * banner, #screen, a phone's row of Desks under it (desk/DeskTabs.tsx), a PC's right pane beside it (the Desk's topics: topics/Topics.tsx's TopicsPane), the toasts, the agent
 * drawer and the modals (portalled into #modal-root). What it shows is shell.ts's, which routing.tsx sets. start()
 * (main.tsx) loads the token, connects, fetches the first State and listens: hashchange, the SW's navigate message,
 * visibilitychange and focus, the viewport.
 */
import { useMediaQuery } from '@mantine/hooks';
import { Fragment, type ReactNode, useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { DeskDrawer } from '../desk/DeskDrawer.tsx';
import { DeskTabs } from '../desk/DeskTabs.tsx';
import { apiGet, getToken, hashToken, loadToken, onUnauthorized } from '../shared/api.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { away, dismissNotificationsForPane } from '../shared/notify.ts';
import { deskNamed, setAppState, store, subscribe, useStore } from '../shared/store.ts';
import { onWsMessage, wsConnect, wsSendWatch } from '../shared/ws.ts';
import { WIDE_QUERY } from '../theme.ts';
import type { AppState } from '../types.ts';
import { AgentDrawer } from './AgentDrawer.tsx';
import { go } from './nav.ts';
import { deskName } from './routes.ts';
import '../desk/desk-keys.ts'; // Ctrl+1…9: the N-th Desk
import { Sidebar } from '../desk/Sidebar.tsx';
import { SchedulesSheet } from '../schedules/SchedulesSheet.tsx';
import { RulesSheet } from '../settings/RulesSheet.tsx';
import { SettingsSheet } from '../settings/SettingsSheet.tsx';
import { TopicsPane } from '../topics/Topics.tsx';
import { lazyScreen } from './lazy.tsx';
import { Modals } from './Modals.tsx';
import {
  agentActions,
  handleRoute,
  handleWsMessage,
  markActivePaneSeen,
  onStateUpdate,
  renderTokenScreen,
  routeRendered,
  signIn,
} from './routing.tsx';
import { linkUp, sheet, shown, subscribeShell, updateConnBadge, view } from './shell.ts';
import { Toasts } from './Toasts.tsx';

const Settings = lazyScreen(() => import('../settings/Settings.tsx').then((m) => m.Settings));

export function App() {
  const { kind, node, topbar, key, hash } = useSyncExternalStore(subscribeShell, () => shown);
  const link = useSyncExternalStore(subscribeShell, () => linkUp);
  const wide = useMediaQuery(WIDE_QUERY, false, { getInitialValueInEffect: false }); // read now: no first paint without it
  const drawer = useSyncExternalStore(subscribeShell, () => sheet);
  const settings = useSyncExternalStore(subscribeShell, () => view.settingsOpen) && kind !== 'token';
  // the screen under an overlay is out of reach, the keyboard's too; a wide screen's sidebar isn't under a
  // drawer (Settings is a modal: Mantine's overlay covers the sidebar too)
  const under = (drawer?.open || settings) && kind !== 'token' ? true : undefined;
  const slot = (content: ReactNode): ReactNode => <Fragment key={key}>{content}</Fragment>;
  const side = wide && kind !== 'token';
  // the sidebar's Desk: the one on show, or under an overlay (a drawer, Settings: `shown` stays the Desk's)
  const desk = hash ? deskName(hash) : null;
  // its color (Settings): the root's data-desk-color tints the whole app (style.css); the browser's bar takes its frame's
  // tone, style.css's dark.9, --desk at 28% over black ('' none: index.html's)
  const color = useStore(() => deskNamed(desk)?.color ?? '');
  useEffect(() => {
    const root = document.documentElement;
    if (color) root.dataset.deskColor = color;
    else delete root.dataset.deskColor; // none: no attribute (style.css tints on its presence)
    const d = getComputedStyle(root).getPropertyValue('--desk').trim();
    document
      .querySelector('meta[name=theme-color]')
      ?.setAttribute(
        'content',
        d ? d.replace(/\w\w/g, (h) => ((parseInt(h, 16) * 0.28 + 256.5) | 0).toString(16).slice(1)) : '#111318',
      );
  }, [color]);
  // the connection: in the topbar, or at the rail's bottom while there is one (the topbar is the screen's own then);
  // style.css shows it only while the link is down
  const connTitle = link === null ? 'Disconnected' : link ? 'Connected' : 'Reconnecting…';
  const dotProps = {
    className: link ? 'conn-dot connected' : 'conn-dot',
    title: connTitle,
    role: 'img',
    'aria-label': connTitle,
  };
  const dot = <div id="conn-dot" {...dotProps}></div>;
  return (
    <>
      {/* a PC's: never over the token screen. Its slot stays when it isn't drawn, so the elements
          after it (#topbar, #reconnect-banner, #screen) stay the same as it comes and goes. */}
      {side && <Sidebar dot={dot} desk={desk} />}
      <header id="topbar" className="topbar" inert={under} style={topbar ? undefined : { display: 'none' }}>
        <div id="topbar-left">{slot(topbar?.left)}</div>
        <div className="topbar-title" id="topbar-title">
          {slot(topbar?.title)}
        </div>
        {!side && dot}
        <div id="topbar-right">{slot(topbar?.right)}</div>
      </header>
      {/* never over the token screen: leaving it while the link is down shows it */}
      <div
        id="reconnect-banner"
        role="status"
        aria-live="polite"
        inert={under}
        className={link === false && kind !== 'token' ? 'visible' : undefined}
      >
        <span className="loading-spinner" style={{ width: 14, height: 14, borderWidth: 2 }}></span>
        Reconnecting&hellip;
      </div>
      <main id="screen" inert={under}>
        {slot(node)}
      </main>
      {!side && kind !== 'token' && <DeskTabs desk={desk} inert={under} />}
      {/* a PC's right pane: the topics of the Desk on show, a third column while it runs */}
      {side && desk && <TopicsPane desk={desk} covered={!!under} />}
      <div id="toast-container" aria-live="assertive" aria-atomic="false">
        <Toasts />
      </div>
      {/* a phone's drawer of Desks: its rail has the connection's dot too (the topbar's keeps the id) */}
      {createPortal(
        <>
          {!side && kind !== 'token' && <DeskDrawer desk={desk} dot={<div {...dotProps}></div>} />}
          <AgentDrawer sheet={kind === 'token' ? null : drawer} actions={agentActions} />
          <SettingsSheet open={settings}>
            <Settings onSignedOut={() => renderTokenScreen()} />
          </SettingsSheet>
          {kind !== 'token' && (
            <>
              <RulesSheet />
              <SchedulesSheet />
            </>
          )}
          <Modals />
        </>,
        document.getElementById('modal-root')!,
      )}
    </>
  );
}

// ── Startup ───────────────────────────────────────────────────────────────────

// Keep the app shell exactly as tall as the *visible* area. When the soft keyboard opens the visual
// viewport shrinks; a full-height body would then be taller than it, and the browser would keep
// re-scrolling it to keep the caret in view (the screen jitters up and down while typing). Android
// also gets interactive-widget=resizes-content (index.html); this covers iOS, which ignores that hint.
// A pinch zoom shrinks visualViewport.height too (the same screen shows fewer CSS px), but not the
// screen above the keyboard: × scale undoes it, else zooming in leaves the space below #app empty.
// The root has data-keyboard while the keyboard is up (desk/DeskTabs.tsx hides): well under the tallest the screen has
// been at this width. At another width it starts over; with the keyboard up, from the shorter of the sides it had, a turned
// phone's height (never more than it has, or the row would stay hidden; so turned upright under the keyboard it is lost
// until that closes). Never on a PC, whose window is only made lower.
function bindViewportHeight(): void {
  const vv = window.visualViewport;
  if (!vv) return; // older browsers keep the height:100% fallback
  const root = document.documentElement;
  let width = 0;
  let tallest = 0;
  const apply = (): void => {
    const w = Math.round(vv.width * vv.scale);
    const h = vv.height * vv.scale;
    tallest = Math.max(h, w === width ? tallest : root.hasAttribute('data-keyboard') ? Math.min(width, tallest) : 0);
    width = w;
    root.style.setProperty('--app-height', `${h}px`);
    root.toggleAttribute('data-keyboard', h < tallest * 0.8 && !matchMedia(DESKTOP_QUERY).matches);
  };
  apply();
  vv.addEventListener('resize', apply);
}

/** Back at a window whose pane was open all along (no route change fires handleRoute): the OS notifications raised for it
 *  meanwhile close. */
function onBack(): void {
  if (away() || !view.activePaneId || view.settingsOpen) return; // a Desk under Settings: as it closes
  dismissNotificationsForPane(view.activePaneId);
  markActivePaneSeen();
}

/** Once, before the first render (main.tsx). */
export function start(): void {
  bindViewportHeight();

  // A 401 drops the token (api.ts): ask for it again
  onUnauthorized(() => renderTokenScreen('Session expired or token invalid. Please enter your token.'));
  onWsMessage(handleWsMessage);
  subscribe(updateConnBadge); // the socket's link (ws.ts)

  const token = loadToken();

  window.addEventListener('hashchange', (e) => {
    // the connect link opened over the app: a fragment's navigation loads no page, so its token is taken here (and
    // signed in with, unless it is the one the app has)
    const was = getToken();
    const t = hashToken() && loadToken();
    if (t && t !== was) signIn(t);
    else handleRoute(e);
  });

  if (!token) {
    renderTokenScreen();
  } else {
    wsConnect();
    apiGet('/api/state')
      .then((state) => {
        if (store.appState) return; // a WS push landed first: it is newer and has routed already
        setAppState(state as AppState);
        onStateUpdate();
      })
      .catch((err: Error) => {
        if (err.message !== '401' && !routeRendered) {
          // Try to render with null state, WS will populate later
          handleRoute();
        }
      });
  }

  // A notification's tap (sw.ts) opens its pane
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (evt: MessageEvent<{ type: string; url: string }>) => {
      if (evt.data?.type === 'navigate') go(evt.data.url);
    });
  }

  // Pause the pane watch while hidden, resume it when visible (the open pane's view
  // re-reads its screen or transcript from its own listener, pane-view.ts)
  document.addEventListener('visibilitychange', () => {
    if (view.paneViewMode !== 'chat') wsSendWatch();
    onBack();
  });
  // a PC's window gets the focus back without having been hidden (shared/notify.ts's away)
  addEventListener('focus', onBack);
}
