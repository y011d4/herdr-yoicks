/**
 * Settings (#/settings) over the screen it was opened from (app/routing.tsx keeps that screen under it, a Desk running).
 * Escape closes it only with no confirm over it (sheet.ts's useSheetEscape). The focus starts at its top, not on ✕,
 * whose ring would show when it opens by no tap (a notification's). No scroll lock: nothing under it scrolls the page.
 *
 * Its body scrolls, not the sheet: Mantine's own layout scrolls the whole sheet under a sticky header, so whatever
 * is scrolled into view (a focused field, a row brought up by its keyboard) lands at the scroller's top, which is
 * under that header. On a PC the sheet has a height of its own and Settings' two panes scroll each.
 */
import { Modal } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { type ReactNode, useEffect } from 'react';
import { closeOverlay, settingsOpened } from '../app/nav.ts';
import { useSheetEscape } from '../app/sheet.ts';
import { WIDE_QUERY } from '../theme.ts';

// The built entry file's content hash (assets/index-<hash>.js), shown in Settings and in the prompt panel, so a stale
// cached bundle is immediately visible. 'dev' unbuilt. Here, in the entry: in a chunk (Settings.tsx's) it would be the
// chunk's.
export const BUILD = import.meta.url.match(/-([\w-]{8})\.js$/)?.[1] ?? 'dev';

export function SettingsSheet({ open, children }: { open: boolean; children: ReactNode }) {
  const wide = useMediaQuery(WIDE_QUERY, undefined, { getInitialValueInEffect: false });
  useSheetEscape(open ? closeOverlay : null);
  // what openSettings asked for goes as it closes, read or not: closed while its body was still loading (app/lazy.tsx),
  // a later open by a link would else take it
  useEffect(() => {
    if (!open) settingsOpened();
  }, [open]);
  return (
    <Modal
      opened={open}
      onClose={closeOverlay}
      closeOnEscape={false}
      title="Settings"
      fullScreen={!wide}
      centered
      size={980}
      lockScroll={false}
      transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      closeButtonProps={{ 'aria-label': 'Close', id: 'btn-settings-close' }}
      classNames={{
        content: 'settings-sheet flex flex-col overflow-hidden lg:h-[min(720px,calc(100dvh-80px))]',
        header: 'settings-sheet-head',
        title: 'settings-sheet-title',
        body: 'settings-sheet-body min-h-0 flex-1 overflow-y-auto lg:overflow-hidden',
      }}
    >
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      {children}
    </Modal>
  );
}
