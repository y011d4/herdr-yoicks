/**
 * desk/desk-keys.ts — on a PC, Ctrl+1…9 opens the N-th Desk in the rail's order (the State's orchestrators, as
 * Sidebar.tsx draws them), as its link would, from anywhere, the composer too: caught on its way down (capture), before
 * any field's own keys. Never a key an IME takes, nor on a touch device (composer-keys.ts's DESKTOP_QUERY); a number with
 * no Desk is left to the browser. Chromium reserves none of Ctrl+1…9 (accelerator_table.cc's kReservedCommandIds), so
 * even a tab's page gets them first and preventDefault keeps the tab from switching; Firefox on Linux binds none.
 */
import { deskHash } from '../app/routes.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { store } from '../shared/store.ts';

addEventListener('keydown', (e) => {
  const n = /^Digit([1-9])$/.exec(e.code)?.[1];
  const o = n && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && !e.isComposing && e.keyCode !== 229
    && matchMedia(DESKTOP_QUERY).matches && store.appState?.orchestrators[+n - 1];
  if (!o) return;
  e.preventDefault();
  location.hash = deskHash(o.name);
}, true);
