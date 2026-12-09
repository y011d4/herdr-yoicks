/**
 * settings/SettingsSheet.tsx — Settings (#/settings) in front of the screen it was opened from (app/App.tsx keeps
 * that screen as it is under it, a Desk running): Mantine's Modal, centered on a wide screen (lg, 1024px),
 * the whole screen, sliding up, on a phone. ✕, a tap outside, Escape and the phone's Back close it (nav.ts's
 * closeOverlay; Back is the hash change itself; Escape only with no confirm over it: sheet.ts's useSheetEscape). The focus starts at its top, not on ✕ (whose ring would
 * show when it opens by no tap, a notification's), and goes back to what opened it. No scroll lock: nothing
 * under it scrolls the page.
 *
 * Its body scrolls, not the sheet: Mantine's own layout scrolls the whole sheet under a sticky header, so whatever
 * is scrolled into view (a focused field, a row brought up by its keyboard, the banner a part shot asks for) lands at
 * the scroller's top, which is under that header. With the header outside the scroller nothing can. On a PC the sheet
 * has a height of its own and Settings' two panes scroll each (its list of Desks, the part on show).
 */
import { Modal } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { ReactNode } from 'react';
import { closeOverlay } from '../app/nav.ts';
import { WIDE_QUERY } from '../theme.ts';
import { useSheetEscape } from '../app/sheet.ts';

export function SettingsSheet({ open, children }: { open: boolean; children: ReactNode }) {
  const wide = useMediaQuery(WIDE_QUERY, undefined, { getInitialValueInEffect: false });
  useSheetEscape(open ? closeOverlay : null);
  return (
    <Modal opened={open} onClose={closeOverlay} closeOnEscape={false} title="Settings" fullScreen={!wide} centered size={980} lockScroll={false}
      transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      closeButtonProps={{ 'aria-label': 'Close', id: 'btn-settings-close' }}
      classNames={{ content: 'settings-sheet flex flex-col overflow-hidden lg:h-[min(720px,calc(100dvh-80px))]', header: 'settings-sheet-head', title: 'settings-sheet-title',
        body: 'settings-sheet-body min-h-0 flex-1 overflow-y-auto lg:overflow-hidden' }}>
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      {children}
    </Modal>
  );
}
