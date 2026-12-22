/**
 * desk/DeskPanel.tsx — the Desk on show's column (`name`; none before a State or with no Desk): beside the rail on a PC
 * (desk/Sidebar.tsx), in the drawer of Desks on a phone (desk/DeskDrawer.tsx, `close`: ✕ beside its name, and an Ask
 * closes the drawer first, the composer then in sight). Its name, then Needs you (its question, its account's blocked
 * agents, its to-do list), its other agents by urgency, and last Other: the agents no Desk's account lists.
 * It holds still while a finger is down (useHeldState), and keeps its scrollTop when a push reorders the rows (no
 * scroll anchoring).
 */
import { CloseButton, Text } from '@mantine/core';
import { type ReactNode, useSyncExternalStore } from 'react';
import { byUrgency, type DashboardCard, deskGroups, deskSummary } from '../shared/dashboard-group.ts';
import { draftKey, setQuote } from '../shared/drafts.ts';
import { StatusCounts } from '../shared/Status.tsx';
import { store } from '../shared/store.ts';
import { NeedsList, needsYou, useActed, useMinute } from '../todos/Todos.tsx';
import { todoQuote } from '../transcript/quotes.ts';
import type { TodoItem } from '../types.ts';
import { AgentRow, agentCards, askAbout, orchestratorLabel, useHeldState } from './AgentRow.tsx';

const subscribeHash = (fn: () => void): (() => void) => {
  addEventListener('hashchange', fn);
  return () => removeEventListener('hashchange', fn);
};

const heading = (text: string, end?: ReactNode) => (
  <div className="flex items-center gap-2 px-3 pt-4 pb-1.5">
    <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.06em">
      {text}
    </Text>
    {end && <span className="ml-auto">{end}</span>}
  </div>
);

export function DeskPanel({ name, close }: { name: string | null; close?: (focus?: boolean) => void }) {
  const [state, hold] = useHeldState();
  const now = useMinute();
  useActed(); // its counts leave out the items acted on
  const o = state?.orchestrators.find((x) => x.name === name);
  const cards = byUrgency(agentCards(state, o), store.seenDone);
  const s = deskSummary(cards, store.seenDone);
  const n = o && state ? needsYou(o, state, now) : 0;
  const rest = cards.filter((c) => !s.blocked.includes(c)); // the blocked ones are under Needs you
  const other = byUrgency(
    deskGroups(agentCards(state), state?.orchestrators ?? []).find((g) => !g.desk)?.cards ?? [],
    store.seenDone,
  );
  // an agent's drawer over the Desk: its composer is out of reach (the sidebar is not)
  const covered = useSyncExternalStore(subscribeHash, () => location.hash.startsWith('#/pane/'));
  // a running Desk's composer, beside it, takes an item's quote
  const ask =
    o?.paneId && !covered
      ? (it: TodoItem): void => {
          close?.(false);
          setQuote(draftKey('', o.name), todoQuote(it));
        }
      : undefined;
  // its account's agents only (`agents` known): the orchestrator's tools refuse any other
  const askAgent =
    o?.paneId && o.agents && !covered
      ? (c: DashboardCard): void => {
          close?.(false);
          askAbout(o.name, c);
        }
      : undefined;
  const askOff = !!o?.headless?.pending; // the composer is the question's then
  return (
    <aside
      id="desk-panel"
      aria-label={o ? `${orchestratorLabel(o)}: what needs you, and its agents` : 'Agents'}
      {...hold}
      className={`${close ? 'min-w-0 flex-1' : 'w-[var(--desk-w,300px)] shrink-0 border-r border-(--color-border)'} overflow-y-auto overscroll-contain [overflow-anchor:none] bg-(--color-surface) px-2 pb-4`}
    >
      {/* the topbar's height, kept in view over the list */}
      <div className="sticky top-0 z-1 -mx-2 flex h-[52px] items-center border-b border-(--color-border) bg-(--color-surface) px-4">
        {o && (
          <Text id="desk-panel-name" fw={700} fz={17} truncate>
            {orchestratorLabel(o)}
          </Text>
        )}
        {close && (
          <CloseButton
            id="btn-desk-drawer-close"
            aria-label="Close"
            size="xl"
            iconSize={18}
            className="-mr-2 ml-auto shrink-0 text-(--color-text-dim) hover:text-(--color-text)"
            onClick={() => close()}
          />
        )}
      </div>
      {o && (
        <>
          <section data-panel="needs">
            {heading(n ? `Needs you · ${n}` : 'Needs you')}
            <div className="px-3">
              {n || o.todos?.length ? (
                <NeedsList o={o} s={s} now={now} ask={ask} askAgent={askAgent} close={close} />
              ) : (
                <Text fz={13} c="dimmed">
                  Nothing waits on you.
                </Text>
              )}
            </div>
          </section>
          <section data-panel="agents">
            {heading('Agents', <StatusCounts n={s} />)}
            {rest.map((c) => (
              <AgentRow key={c.pane.paneId} card={c} ask={askAgent} askOff={askOff} />
            ))}
            {!rest.length && (
              <Text fz={13} c="dimmed" px={12}>
                {s.blocked.length ? 'Only the ones waiting on you.' : 'No agents.'}
              </Text>
            )}
          </section>
        </>
      )}
      {other.length > 0 && (
        <section data-panel="other">
          {heading('Other')}
          {other.map((c) => (
            <AgentRow key={c.pane.paneId} card={c} close={close} />
          ))}
        </section>
      )}
    </aside>
  );
}
