/**
 * desk/Sidebar.tsx — the PC's left column, beside every screen but the token one on a wide screen (WIDE_QUERY: app/App.tsx
 * draws it only then): the rail of Desks, then the Desk on show's own column (desk/DeskPanel.tsx: what waits on the user
 * there, its agents, and Other's). A phone has the same two in its drawer of Desks (desk/DeskDrawer.tsx). The rail (Rail),
 * 68px: the app's mark at the topbar's height, over a line as the column's header is (so it reads as no Desk); under it
 * each orchestrator's Desk in config order, a square with its name's first letter (its name under it, cut short) that
 * opens it, the one on show marked: on its corner what waits on the user there
 * (Todos.tsx's needsYou: its account's blocked agents, its question, its items due now), at its other corner its
 * orchestrator's dot (a ring while stopped); after the last "+", one more Desk (settings/DeskSettings.tsx's sheet); at its
 * bottom the connection's dot and ⚙ (Settings). The Desk on show (`desk`) is the one under an overlay too: a drawer or
 * Settings in front of it leaves it marked and its column as it is. The column's right edge is a handle that resizes it
 * (shared/Resize.tsx).
 *
 * It gets every State push: it holds still while a finger is down (useHeldState), and its items are keyed by
 * orchestrator, so #desk-rail stays the same element.
 */
import { ActionIcon, Text } from '@mantine/core';
import type { MouseEvent, ReactNode } from 'react';
import { orchestratorStatus } from '../shared/dashboard-group.ts';
import { deskHash } from '../app/routes.ts';
import { findPane, store } from '../shared/store.ts';
import type { AppState, OrchestratorView } from '../types.ts';
import { SettingsButton, orchestratorLabel, useHeldState } from './AgentRow.tsx';
import { addDesk } from '../settings/DeskSettings.tsx';
import { DeskPanel } from './DeskPanel.tsx';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { StatusDot } from '../shared/Status.tsx';
import { NeedsBadge, needsYou, useActed, useAwaiting, useMinute } from '../todos/Todos.tsx';

// a Desk's square, and "+"'s
const SQUARE = 'relative grid size-10 shrink-0 place-items-center rounded-xl';

export function Sidebar({ dot, desk }: { dot: ReactNode; desk: string | null }) {
  return (
    <div id="sidebar">
      <Rail dot={dot} desk={desk} />
      <DeskPanel name={desk} />
      <ResizeHandle panel={PANELS.desk} className="-right-1" />
    </div>
  );
}

/** The rail of Desks, the Desk on show (`desk`) marked. A Desk picked opens it (its link), or with `pick` (the phone's
 *  drawer) is that one's. */
export function Rail({ dot, desk, pick }: { dot: ReactNode; desk: string | null; pick?: (name: string) => void }) {
  const [state, hold] = useHeldState();
  const now = useMinute();
  useActed(); // its counts leave out the items acted on
  return (
    <nav id="desk-rail" aria-label="Desks" {...hold}
      className="flex w-[68px] shrink-0 flex-col items-center gap-2 overflow-y-auto overscroll-contain [overflow-anchor:none] border-r border-(--color-border) bg-(--mantine-color-dark-9) pb-3 [scrollbar-width:none]">
      <div className="mb-1 grid h-[52px] shrink-0 place-items-center self-stretch border-b border-(--color-border)"><img src="/favicon.svg" alt="Yoicks" className="size-9 rounded-[10px]" /></div>
      {state?.orchestrators.map((o) => <RailDesk key={o.name} o={o} state={state} now={now} on={o.name === desk} pick={pick} />)}
      {state && <ActionIcon id="btn-desk-add" className={`${SQUARE} border-dashed bg-transparent text-(--color-text-dim)`} variant="default"
        size={40} radius={12} fz={20} aria-label="Add a Desk" title="Add a Desk" onClick={addDesk}>+</ActionIcon>}
      <span className="mt-auto" />
      {dot}
      <SettingsButton rail />
    </nav>
  );
}

/** Desk `o`'s orchestrator's status, as its dot shows it. */
const deskStatus = (o: OrchestratorView): string => orchestratorStatus(o, o.paneId ? findPane(o.paneId)?.pane : undefined, store.seenDone);

/** A Desk's square: its name's first letter, `n` (what waits on the user) on its corner, its dot (`status`) at the other
 *  corner, marked while `on` (on show), dimmed while stopped. The rail's, and a phone's topbar's (desk/DeskDrawer.tsx). */
export function DeskSquare({ o, n, on, status }: { o: OrchestratorView; n: number; on: boolean; status?: string }) {
  return (
    <span className={`${SQUARE} text-[17px] font-bold ${on ? 'bg-[#2c4f8f] shadow-[0_0_0_2px_var(--color-accent)]'
      : o.paneId ? 'bg-(--color-surface-2) group-hover:bg-(--color-border)' : 'text-(--color-text-dim) shadow-[inset_0_0_0_1px_var(--color-border)]'}`}>
      {Array.from(orchestratorLabel(o))[0]?.toUpperCase()}
      <span className="absolute -top-1.5 -right-2"><NeedsBadge n={n} /></span>
      {status && <span className="absolute -right-1 -bottom-1 grid size-3.5 place-items-center rounded-full bg-(--mantine-color-dark-9)"><StatusDot status={status} /></span>}
    </span>
  );
}

// A Desk on the rail: its square (its first letter; what waits there, its dot), its name under it; a link that opens it
function RailDesk({ o, state, now, on, pick }: { o: OrchestratorView; state: AppState; now: number; on: boolean; pick?: (name: string) => void }) {
  const label = orchestratorLabel(o);
  useAwaiting(o.name); // its count: its posts waiting on a reply too
  const n = needsYou(o, state, now);
  const onClick = pick && ((e: MouseEvent): void => { e.preventDefault(); pick(o.name); });
  return (
    <a href={deskHash(o.name)} data-desk={o.name} data-stopped={o.paneId ? undefined : ''} aria-current={on ? 'page' : undefined}
      aria-label={n ? `${label}, ${n} waiting on you` : label} title={label} onClick={onClick}
      className="sidebar-desk group relative flex w-full flex-col items-center gap-0.5 px-1 text-inherit no-underline
        before:absolute before:top-2 before:left-0 before:h-6 before:w-1 before:rounded-r before:bg-(--color-text) before:opacity-0 aria-[current=page]:before:opacity-100">
      <DeskSquare o={o} n={n} on={on} status={deskStatus(o)} />
      <Text span fz={11} lh={1.3} fw={on ? 600 : 400} c={on ? undefined : 'dimmed'} className="max-w-full truncate">{label}</Text>
    </a>
  );
}
