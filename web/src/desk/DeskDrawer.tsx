/**
 * desk/DeskDrawer.tsx — a phone's drawer of Desks (below WIDE_QUERY; a PC has the same in its sidebar, desk/Sidebar.tsx):
 * the rail and the Desk on show's column in Mantine's Drawer from the left. A Desk's topbar opens it from the Desk's
 * square (DesksButton) or its "Needs you · n" (NeedsOpen). It is on a history entry of its own at the same URL
 * (app/sheet.ts's historySheet), so Back closes it and no route changes; a Desk picked on its rail is shown under it and
 * it stays open (sheet.ts's `move`). Its Escape is its own (useSheetEscape), so a menu open in it takes the first. The
 * focus goes back to what opened it, unless an Ask took it into the composer.
 */
import { Button, Drawer, UnstyledButton } from '@mantine/core';
import { type ReactNode, useSyncExternalStore } from 'react';
import { deskHash } from '../app/routes.ts';
import { historySheet, useSheetEscape } from '../app/sheet.ts';
import { deskSummary } from '../shared/dashboard-group.ts';
import { store, subscribe } from '../shared/store.ts';
import { useWide } from '../theme.ts';
import { needsYou, openTodos, useActed, useMinute } from '../todos/Todos.tsx';
import { agentCards } from './AgentRow.tsx';
import { DeskPanel } from './DeskPanel.tsx';
import { DeskSquare, Rail } from './Sidebar.tsx';

const sheet = historySheet('deskDrawer');
// whether its close gives the focus back to its opener (Mantine's returnFocus): not after an Ask, which took it
let giveBack = true;

export function openDeskDrawer(name: string): void {
  giveBack = true;
  sheet.open(name);
}
/** Closes the drawer; with `focus` false the focus stays where it is (an Ask's: in the composer). */
export function closeDeskDrawer(focus = true): void {
  giveBack = focus;
  sheet.close(false); // the focus is Mantine's to give back
}
// a close by ✕, the dimmed screen or Escape: stable, for useSheetEscape
const close = (): void => closeDeskDrawer();
// a Desk picked on its rail: shown under the drawer, which stays
const pick = (name: string): void => sheet.move(deskHash(name));

const useAppState = () => useSyncExternalStore(subscribe, () => store.appState);

/** The drawer, over Desk `desk` (the one on show, app/App.tsx's), `dot` the connection's at its rail's bottom. */
export function DeskDrawer({ desk, dot }: { desk: string | null; dot: ReactNode }) {
  const open = !!useSyncExternalStore(sheet.subscribe, sheet.get);
  useSheetEscape(open ? close : null);
  return (
    <Drawer.Root
      opened={open}
      onClose={close}
      position="left"
      closeOnEscape={false}
      lockScroll={false}
      returnFocus={giveBack}
      scrollAreaComponent={Fill}
      classNames={{ root: 'desk-drawer', content: 'desk-drawer-content' }}
    >
      <Drawer.Overlay color="#000" backgroundOpacity={0.55} />
      <Drawer.Content aria-label="Desks" data-desk-drawer="">
        {/* where the focus starts: not ✕ (its ring would show), nor a row (its menu would seem to wait) */}
        <div className="absolute size-0 outline-none" tabIndex={-1} data-autofocus />
        <Rail dot={dot} desk={desk} pick={pick} />
        <DeskPanel name={desk} close={closeDeskDrawer} />
      </Drawer.Content>
    </Drawer.Root>
  );
}

// the content's one child, in place of Mantine's scroll area (100vh tall): the two columns side by side, each scrolling
const Fill = ({ children }: { children?: ReactNode }) => <div className="flex h-full min-h-0">{children}</div>;

/** A phone's Desk topbar's left: the Desk's square, on its corner what waits on the user at the other Desks; it opens
 *  the drawer. None on a PC, whose sidebar has the rail. */
export function DesksButton({ name }: { name: string }) {
  const state = useAppState();
  const now = useMinute();
  useActed(); // its count leaves out the items acted on
  const open = !!useSyncExternalStore(sheet.subscribe, sheet.get);
  const wide = useWide();
  const o = state?.orchestrators.find((x) => x.name === name);
  if (wide || !o || !state) return null;
  const others = state.orchestrators.reduce((n, x) => (x === o ? n : n + needsYou(x, state, now)), 0);
  return (
    <UnstyledButton
      id="btn-desks"
      className="-ml-1.5 grid size-11 place-items-center rounded-xl"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={others ? `Desks, ${others} waiting on you at the others` : 'Desks'}
      title="Desks"
      onClick={() => openDeskDrawer(name)}
    >
      <DeskSquare o={o} n={others} on />
    </UnstyledButton>
  );
}

/** A phone's Desk topbar's right: "Needs you · n" while something waits on the user at this Desk, "To-do · n" (dim)
 *  while only items due later wait, else nothing. It opens the drawer. None on a PC, whose sidebar has them. */
export function NeedsOpen({ name }: { name: string }) {
  const state = useAppState();
  const now = useMinute();
  useActed(); // its count leaves out the items acted on
  const wide = useWide();
  const o = state?.orchestrators.find((x) => x.name === name);
  if (wide || !o || !state) return null;
  const n = needsYou(o, state, now);
  const todos = openTodos(o).length;
  if (!n && !todos) return null;
  return (
    <Button
      className="shrink-0"
      data-action="needs"
      size="compact-sm"
      radius="xl"
      fz={13}
      fw={700}
      variant={n ? 'filled' : 'default'}
      color="blocked"
      c={n ? 'white' : 'dimmed'}
      data-blocked={deskSummary(agentCards(state, o), store.seenDone).blocked.length}
      aria-haspopup="dialog"
      onClick={() => openDeskDrawer(name)}
    >
      {n ? `Needs you · ${n}` : `To-do · ${todos}`}
    </Button>
  );
}
