/**
 * ui/sheet.ts — a sheet over a screen that is no route: on a history entry of its own at the same URL (no
 * hashchange), so the phone's Back closes it; a close by any other means takes that entry back off, and leaving
 * for another screen closes it. A Desk's Rules (ui/Rules.tsx) and its schedules (ui/Schedules.tsx) are such
 * sheets, one registry each, opened from Settings' Desks (over it) or the Desk's warning line; a phone's drawer of
 * Desks (ui/DeskDrawer.tsx), which a Desk picked in it takes along to that Desk (`move`); and a phone's thread (ui/Thread.tsx).
 * A sheet opened over another (a thread from the drawer) hides that one, its entry left under the new one's: Back onto it
 * shows it again.
 */
import { useEffect } from 'react';
import { back } from '../nav.ts';
import { focused } from './Modals.tsx';

/** Whether Escape `e` is the element it came from's own (`data-own-escape`: an agent row's stop confirm, which Escape
 *  answers Keep), not a sheet's or a drawer's around it, whose capture listeners hear it first. Those take no repeat
 *  either: an Escape held on Keep would close the drawer once Keep had put the row back. */
export const ownEscape = (e: KeyboardEvent): boolean => e.target instanceof Element && !!e.target.closest('[data-own-escape]');

// the sheets on show that take Escape, the top one last: Settings, then a Rules or Schedules sheet over it
const escapes: (() => void)[] = [];

/** A sheet's own Escape, in place of its Modal's (closeOnEscape off). Mantine's modals each close on any Escape outside
 *  a shared stack, so a sheet would close with the confirm over it (Take out, Restart the bridge…), and what was typed
 *  in it would go with it, and Settings with the sheet over it. `close` (null: the sheet isn't on show) runs only for
 *  the top sheet, and with no dialog of Modals.tsx's open, as the agent drawer's does, nor a menu (Add from
 *  template…): that Escape is the menu's. */
export function useSheetEscape(close: (() => void) | null): void {
  useEffect(() => {
    if (!close) return;
    escapes.push(close);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.repeat && !e.isComposing && escapes.at(-1) === close && !ownEscape(e) && !document.querySelector('[data-modal-backdrop], [role="menu"]')) close();
    };
    // capture, as Mantine's: before a layer over it closes on the same key
    addEventListener('keydown', onKey, true);
    return () => {
      removeEventListener('keydown', onKey, true);
      escapes.splice(escapes.lastIndexOf(close), 1);
    };
  }, [close]);
}

/** The sheet on show: what it is of (a Desk's name), its history entry's mark, what had the focus (it gets it back), and
 *  the URL it was opened at (`at`: moved on from it, its entry is no longer one of its own). */
export interface OpenSheet { name: string; mark: number; opener: HTMLElement | null; at: string }

// The last few sheets' names (and the URLs they were opened at) by their history entries, so Back or Forward onto one
// shows it again as it was, a moved one known as moved (after a reload the map is empty and such an entry shows its
// screen alone).
const MARKS_KEPT = 5;

// each registry's sheet hidden, its history entry as it is: another sheet is opening over it
const hides = new Set<() => void>();

/** A registry of one kind of sheet; `key` names its mark in history.state. */
export function historySheet(key: string) {
  let current: OpenSheet | null = null;
  const listeners = new Set<() => void>();
  const marks = new Map<number, { name: string; at: string }>();
  const set = (next: OpenSheet | null): void => { current = next; for (const fn of listeners) fn(); };
  const onTop = (): unknown => history.state?.[key];
  let moving = false; // move's own navigation: its popstate is no leaving
  const hide = (): void => { if (current) set(null); };
  hides.add(hide);

  // Off its entry (the phone's Back, another screen's link), the sheet goes; onto one (Forward after a close, Back to
  // one another screen was opened over), it shows again. A hash change comes after its popstate: it leaves the sheet
  // that popstate just showed.
  addEventListener('popstate', () => {
    if (moving) return;
    const mark = onTop();
    if (current && mark !== current.mark) set(null);
    const known = typeof mark === 'number' ? marks.get(mark) : undefined;
    if (!current && known) set({ ...known, mark: mark as number, opener: null });
  });
  addEventListener('hashchange', () => { if (current && onTop() !== current.mark) set(null); });

  return {
    subscribe: (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    get: (): OpenSheet | null => current,
    /** Opens `name`'s sheet. */
    open(name: string): void {
      if (current) return;
      for (const other of hides) if (other !== hide) other();
      const mark = Math.random(); // this sheet's entry, not one a reload left behind
      marks.set(mark, { name, at: location.href });
      if (marks.size > MARKS_KEPT) marks.delete(marks.keys().next().value!);
      history.pushState({ [key]: mark }, '');
      set({ name, mark, opener: focused(), at: location.href });
    },
    /** The sheet on show is of `name` now (another thread in its place): Back or Forward onto its entry shows that. */
    rename(name: string): void {
      if (!current) return;
      current.name = name;
      const m = marks.get(current.mark);
      if (m) m.name = name;
    },
    /** Takes the sheet on show along to route `hash`, still on show: its entry becomes that route's (the route before it
     *  stays under it, as a link's would), so Back closes it onto that one. The URL changes at once (a fragment), so the
     *  mark is back on the entry before the hashchange looks for it; the popstate a fragment's navigation fires at once
     *  (the HTML spec's, Chrome's), with no state yet, is let by. */
    move(hash: string): void {
      const open = current;
      if (!open || location.hash === hash) return;
      moving = true;
      try {
        location.replace(hash);
      } finally {
        moving = false;
      }
      history.replaceState({ [key]: open.mark }, '');
    },
    /** Closes the sheet, takes its history entry back off when it is still the one on top (moved on, `move`: only the
     *  mark, the entry being the route's now), and gives the focus back, unless `focus` is false (what closed it took
     *  the focus: an Ask, into the composer). Mantine's own focus return needs `opened` to turn false; these Modals
     *  unmount. */
    close(focus = true): void {
      const open = current;
      if (!open) return;
      set(null);
      if (onTop() === open.mark) {
        if (location.href === open.at) back();
        else history.replaceState(null, '');
      }
      if (!focus) return;
      // a sheet shown again from its history entry has no opener: ⚙, where such sheets are reached from
      (open.opener?.isConnected ? open.opener : document.getElementById('btn-settings'))?.focus({ preventScroll: true });
    },
  };
}
