/**
 * app/sheet.ts — a sheet over a screen that is no route: on a history entry of its own at the same URL (no
 * hashchange), so the phone's Back closes it; a close by any other means takes that entry back off, and leaving
 * for another screen closes it. A registry per kind: a Desk's Rules (settings/RulesSheet.tsx), its schedules
 * (schedules/SchedulesSheet.tsx), a phone's list of topics (topics/Topics.tsx's TopicSheet), its drawer of Desks
 * (desk/DeskDrawer.tsx, which a Desk picked in it takes along: `move`).
 */
import { useEffect } from 'react';
import { back } from './nav.ts';

/** What has the focus, but for a Mantine menu's item (gone once picked): that menu's button. */
export function focused(): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null;
  const menu = active?.closest('[data-menu-dropdown]');
  return menu ? document.getElementById(menu.getAttribute('aria-labelledby') ?? '') : active;
}

/** Whether Escape `e` is the element it came from's own (`data-own-escape`: an agent row's stop confirm, which Escape
 *  answers Keep), not a sheet's or a drawer's around it, whose capture listeners hear it first. Those take no repeat
 *  either: an Escape held on Keep would close the drawer once Keep had put the row back. */
export const ownEscape = (e: KeyboardEvent): boolean =>
  e.target instanceof Element && !!e.target.closest('[data-own-escape]');

// the sheets on show that take Escape, the top one last: Settings, then a Rules or Schedules sheet over it
const escapes: (() => void)[] = [];

/** A sheet's own Escape, in place of its Modal's (closeOnEscape off). Mantine's modals each close on any Escape outside
 *  a shared stack, so a sheet would close with the confirm over it (Take out, Restart the bridge…), and what was typed
 *  in it would go with it, and Settings with the sheet over it. `close` (null: the sheet isn't on show) runs only for
 *  the top sheet, and with no dialog of Modals.tsx's open, as the agent drawer's does, nor a menu (Add from
 *  template…): that Escape is the menu's (`over`: what else has it; a sheet's own overlay may be a backdrop too). */
export function useSheetEscape(close: (() => void) | null, over = '[data-modal-backdrop], [role="menu"]'): void {
  useEffect(() => {
    if (!close) return;
    escapes.push(close);
    const onKey = (e: KeyboardEvent): void => {
      if (
        e.key === 'Escape' &&
        !e.repeat &&
        !e.isComposing &&
        escapes.at(-1) === close &&
        !ownEscape(e) &&
        !document.querySelector(over)
      )
        close();
    };
    // capture, as Mantine's: before a layer over it closes on the same key
    addEventListener('keydown', onKey, true);
    return () => {
      removeEventListener('keydown', onKey, true);
      escapes.splice(escapes.lastIndexOf(close), 1);
    };
  }, [close, over]);
}

/** The sheet on show: what it is of (a Desk's name; the drawer of Desks: its tab), its history entry's mark, and the URL it was
 *  opened at (`at`: moved on from it, its entry is no longer one of its own). */
interface OpenSheet {
  name: string;
  mark: number;
  at: string;
}

// The last few sheets' names (and the URLs they were opened at) by their history entries, so Back or Forward onto one
// shows it again as it was, a moved one known as moved (after a reload the map is empty and such an entry shows its
// screen alone).
const MARKS_KEPT = 5;

/** A registry of one kind of sheet; `key` names its mark in history.state. */
export function historySheet(key: string) {
  let current: OpenSheet | null = null;
  const listeners = new Set<() => void>();
  const marks = new Map<number, { name: string; at: string }>();
  let opener: HTMLElement | null = null; // what had the focus as the one on show, or the last one, was opened
  let gives = true; // whether a close gives it back: not one with `focus` false
  const set = (next: OpenSheet | null): void => {
    if (next) gives = true;
    current = next;
    for (const fn of listeners) fn();
  };
  // With no opener (shown again from its history entry), or one gone (its topbar drawn anew for a Desk picked in the drawer):
  // a phone's square of Desks, else ⚙, where such sheets are reached from.
  const giveFocus = (): void => {
    if (gives)
      (opener?.isConnected
        ? opener
        : (document.getElementById('btn-desks') ?? document.getElementById('btn-settings'))
      )?.focus({ preventScroll: true });
  };
  const onTop = (): unknown => history.state?.[key];
  let moving = false; // move's own navigation: its popstate is no leaving

  // Off its entry (the phone's Back, another screen's link), the sheet goes; onto one (Forward after a close, Back to
  // one another screen was opened over), it shows again. A hash change comes after its popstate: it leaves the sheet
  // that popstate just showed.
  addEventListener('popstate', () => {
    if (moving) return;
    const mark = onTop();
    if (current && mark !== current.mark) set(null);
    const known = typeof mark === 'number' ? marks.get(mark) : undefined;
    if (!current && known) {
      opener = null;
      set({ ...known, mark: mark as number });
    }
  });
  addEventListener('hashchange', () => {
    if (current && onTop() !== current.mark) set(null);
  });

  return {
    subscribe: (fn: () => void): (() => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    get: (): OpenSheet | null => current,
    /** Gives the focus back, unless its last close was not to: `close` has; a drawer (shared/SideDrawer.tsx) after a Back too. */
    giveFocus,
    open(name: string): void {
      if (current) return;
      const mark = Math.random(); // this sheet's entry, not one a reload left behind
      marks.set(mark, { name, at: location.href });
      if (marks.size > MARKS_KEPT) marks.delete(marks.keys().next().value!);
      history.pushState({ [key]: mark }, '');
      opener = focused();
      set({ name, mark, at: location.href });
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
    /** The sheet on show is of `name` from now on (a drawer's tab), and so is its entry: Back onto it shows that. */
    turn(name: string): void {
      if (!current) return;
      marks.get(current.mark)!.name = name;
      set({ ...current, name });
    },
    /** Closes the sheet, takes its history entry back off when it is still the one on top (moved on, `move`: only the
     *  mark, the entry being the route's now), and gives the focus back, unless `focus` is false (what closed it took
     *  the focus: an Ask, into the composer). Mantine's own focus return needs `opened` to turn false; these Modals
     *  unmount. */
    close(focus = true): void {
      const open = current;
      if (!open) return;
      gives = focus;
      set(null);
      if (onTop() === open.mark) {
        if (location.href === open.at)
          back(history.state.confirm ? 2 : 1); // one of Modals.tsx's over it goes too
        else history.replaceState(null, '');
      }
      giveFocus();
    },
  };
}
