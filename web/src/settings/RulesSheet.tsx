/**
 * A Desk's Rules sheet (Settings' Desks → Rules), its body Rules.tsx's, a chunk of its own (app/lazy.tsx). On a history
 * entry of its own at the same URL (no hashchange, so no route), so the phone's Back closes it.
 */
import { Modal } from '@mantine/core';
import { useSyncExternalStore } from 'react';
import { lazyScreen } from '../app/lazy.tsx';
import { historySheet, useSheetEscape } from '../app/sheet.ts';
import { orchestratorLabel } from '../desk/AgentRow.tsx';
import { store } from '../shared/store.ts';
import { useWide } from '../theme.ts';

const Rules = lazyScreen(() => import('./Rules.tsx').then((m) => m.Rules));

const sheet = historySheet('rulesSheet');

let reloadDesk: (name: string) => void = () => {};
/** The shell's Reload of a Desk (it holds the Desk through the gap): the sheet's Reload now. */
export function onRulesReload(fn: (name: string) => void): void {
  reloadDesk = fn;
}
export const reloadRules = (name: string): void => reloadDesk(name);

export const openRules = (name: string): void => sheet.open(name);
export const closeRules = (): void => sheet.close();

export function RulesSheet() {
  const open = useSyncExternalStore(sheet.subscribe, sheet.get);
  const wide = useWide();
  useSheetEscape(open ? closeRules : null); // its own, as Schedules': the top sheet's alone (Settings may be under it)
  if (!open) return null;
  return (
    <Modal
      opened
      onClose={closeRules}
      closeOnEscape={false}
      title={`Rules · ${orchestratorLabel(store.appState?.orchestrators?.find((o) => o.name === open.name)) || open.name}`}
      fullScreen={!wide}
      centered
      size={760}
      lockScroll={false}
      transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      closeButtonProps={{ 'aria-label': 'Close', id: 'btn-rules-close' }}
      classNames={{
        content: 'settings-sheet rules-sheet flex flex-col lg:h-[min(86vh,760px)]',
        header: 'settings-sheet-head',
        title: 'settings-sheet-title',
        body: 'settings-sheet-body flex min-h-0 flex-1 flex-col',
      }}
    >
      {/* where the focus starts: not ✕ (its ring would show), not the editor (a phone's keyboard would come up) */}
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      <Rules key={open.mark} name={open.name} />
    </Modal>
  );
}
