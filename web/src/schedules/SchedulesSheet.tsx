/**
 * A Desk's Schedules sheet (Settings' Desks → Schedules; the Desk's warning line's Open while one fails), its body
 * Schedules.tsx's, a chunk of its own (app/lazy.tsx). A sheet as Rules' (app/sheet.ts: a history entry of its own, so
 * Back closes it).
 */
import { Modal } from '@mantine/core';
import { useSyncExternalStore } from 'react';
import { lazyScreen } from '../app/lazy.tsx';
import { historySheet, useSheetEscape } from '../app/sheet.ts';
import { orchestratorLabel } from '../desk/AgentRow.tsx';
import { store, subscribe } from '../shared/store.ts';
import { useWide } from '../theme.ts';

const Schedules = lazyScreen(() => import('./Schedules.tsx').then((m) => m.Schedules));

const sheet = historySheet('schedulesSheet');

export const openSchedules = (name: string): void => sheet.open(name);
const closeSchedules = (): void => sheet.close();

export function SchedulesSheet() {
  const open = useSyncExternalStore(sheet.subscribe, sheet.get);
  return open ? <Sheet key={open.mark} name={open.name} /> : null;
}

function Sheet({ name }: { name: string }) {
  const wide = useWide();
  const o = useSyncExternalStore(subscribe, () => store.appState)?.orchestrators?.find((x) => x.name === name);
  useSheetEscape(closeSchedules); // its own: not with a confirm over it (Delete…), which would take what was typed along
  return (
    <Modal
      opened
      onClose={closeSchedules}
      closeOnEscape={false}
      title={`Schedules · ${o ? orchestratorLabel(o) : name}`}
      fullScreen={!wide}
      centered
      size={560}
      lockScroll={false}
      transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      closeButtonProps={{ 'aria-label': 'Close', id: 'btn-schedules-close' }}
      classNames={{
        content: 'settings-sheet schedules-sheet flex flex-col overflow-hidden',
        header: 'settings-sheet-head',
        title: 'settings-sheet-title',
        body: 'settings-sheet-body min-h-0 flex-1 overflow-y-auto',
      }}
    >
      {/* where the focus starts: not ✕ (its ring would show), not a field (a phone's keyboard would come up) */}
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      <Schedules name={name} />
    </Modal>
  );
}
