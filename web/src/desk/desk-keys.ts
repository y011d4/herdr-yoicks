/**
 * desk/desk-keys.ts — on a PC, Ctrl+1…9 is the app's, never the browser's tab switch: the N-th Desk in the rail's order
 * (the State's orchestrators, as Sidebar.tsx draws them), as its link would, from anywhere, the composer too: caught on
 * its way down (capture), before any field's own keys. Nothing while the rail is out of reach: a dialog (a Mantine Modal:
 * a Clear's confirm would stay over another Desk; a row's sheet, a long press on a touchscreen PC), the token screen (its
 * State a stale one); nor on a number with no Desk. A key an IME takes, and any on a touch device (composer-keys.ts's
 * DESKTOP_QUERY), are left as they are. Chromium reserves none of Ctrl+1…9 (accelerator_table.cc's kReservedCommandIds),
 * so even a tab's page gets them first and preventDefault keeps the tab from switching; Firefox on Linux binds none.
 */
import { deskHash } from '../app/routes.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { store } from '../shared/store.ts';

addEventListener(
  'keydown',
  (e) => {
    const n = /^Digit([1-9])$/.exec(e.code)?.[1];
    if (
      !n ||
      !e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      e.metaKey ||
      e.isComposing ||
      e.keyCode === 229 ||
      !matchMedia(DESKTOP_QUERY).matches
    )
      return;
    e.preventDefault();
    const o =
      store.view.screen !== 'token' &&
      !document.querySelector('.mantine-Modal-content,[data-modal-backdrop]') &&
      store.appState?.orchestrators[+n - 1];
    if (o) location.hash = deskHash(o.name);
  },
  true,
);
