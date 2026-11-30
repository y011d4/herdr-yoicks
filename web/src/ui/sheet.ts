/**
 * ui/sheet.ts — a sheet over a screen that is no route: on a history entry of its own at the same URL (no
 * hashchange), so the phone's Back closes it; a close by any other means takes that entry back off, and leaving
 * for another screen closes it. A Desk's Rules (ui/Rules.tsx) and its schedules (ui/Schedules.tsx) are such
 * sheets, one registry each, opened from Settings' Desks (over it) or the Desk's warning line.
 */
import { useEffect } from 'react';
import { back } from '../nav.ts';
import { focused } from './Modals.tsx';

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
      if (e.key === 'Escape' && !e.isComposing && escapes.at(-1) === close && !document.querySelector('[data-modal-backdrop], [role="menu"]')) close();
    };
    // capture, as Mantine's: before a layer over it closes on the same key
    addEventListener('keydown', onKey, true);
    return () => {
      removeEventListener('keydown', onKey, true);
      escapes.splice(escapes.lastIndexOf(close), 1);
    };
  }, [close]);
}

/** The sheet on show: what it is of (a Desk's name), its history entry's mark, and what had the focus (it gets it back). */
export interface OpenSheet { name: string; mark: number; opener: HTMLElement | null }

// The last few sheets' names by their history entries, so Back or Forward onto one shows it again (after a
// reload the map is empty and such an entry shows its screen alone).
const MARKS_KEPT = 5;

/** A registry of one kind of sheet; `key` names its mark in history.state. */
export function historySheet(key: string) {
  let current: OpenSheet | null = null;
  const listeners = new Set<() => void>();
  const marks = new Map<number, string>();
  const set = (next: OpenSheet | null): void => { current = next; for (const fn of listeners) fn(); };
  const onTop = (): unknown => history.state?.[key];

  // Off its entry (the phone's Back, another screen's link), the sheet goes; onto one (Forward after a close, Back to
  // one another screen was opened over), it shows again. A hash change comes after its popstate: it leaves the sheet
  // that popstate just showed.
  addEventListener('popstate', () => {
    const mark = onTop();
    if (current && mark !== current.mark) set(null);
    const name = typeof mark === 'number' ? marks.get(mark) : undefined;
    if (!current && name !== undefined) set({ name, mark: mark as number, opener: null });
  });
  addEventListener('hashchange', () => { if (current && onTop() !== current.mark) set(null); });

  return {
    subscribe: (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    get: (): OpenSheet | null => current,
    /** Opens `name`'s sheet. */
    open(name: string): void {
      if (current) return;
      const mark = Math.random(); // this sheet's entry, not one a reload left behind
      marks.set(mark, name);
      if (marks.size > MARKS_KEPT) marks.delete(marks.keys().next().value!);
      history.pushState({ [key]: mark }, '');
      set({ name, mark, opener: focused() });
    },
    /** Closes the sheet, takes its history entry back off when it is still the one on top, and gives the focus back
     *  (Mantine's own focus return needs `opened` to turn false; these Modals unmount). */
    close(): void {
      const open = current;
      if (!open) return;
      set(null);
      if (onTop() === open.mark) back();
      // a sheet shown again from its history entry has no opener: ⚙, where such sheets are reached from
      (open.opener?.isConnected ? open.opener : document.getElementById('btn-settings'))?.focus({ preventScroll: true });
    },
  };
}
