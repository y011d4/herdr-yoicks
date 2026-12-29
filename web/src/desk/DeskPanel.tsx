/**
 * desk/DeskPanel.tsx — the Desk on show's column (`name`; none before a State or with no Desk): beside the rail on a PC
 * (desk/Sidebar.tsx), in the drawer of Desks on a phone (desk/DeskDrawer.tsx, `close`: ✕ beside its name, and an Ask
 * closes the drawer first, the composer then in sight). Its name, then Needs you (its question, its account's blocked
 * agents, its to-do list), its other agents by urgency, and last Other: the agents no Desk's account lists; each part drawn
 * as the right pane's are (shared/Column.tsx), on a PC on the chat's background too. There, what needs the
 * user and the agents share the height as its topics and pages do, each scrolling on its own under its headings, the line
 * between them moved by its handle (shared/Resize.tsx's PANELS.needs; style.css's PC block); in the drawer all is one list.
 * It holds still while a finger is down (useHeldState, which `behind` is for), and keeps its scrollTop when a push reorders the rows (no
 * scroll anchoring).
 */
import { CloseButton, Text } from '@mantine/core';
import { useSyncExternalStore } from 'react';
import { Head, Note, PART } from '../shared/Column.tsx';
import { byUrgency, type DashboardCard, deskGroups, deskSummary } from '../shared/dashboard-group.ts';
import { draftKey, setQuote } from '../shared/drafts.ts';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { StatusCounts } from '../shared/Status.tsx';
import { deskNamed, store } from '../shared/store.ts';
import { NeedsList, needsYou, useActed, useMinute } from '../todos/Todos.tsx';
import { todoQuote } from '../transcript/quotes.ts';
import type { TodoItem } from '../types.ts';
import { AgentRow, agentCards, askAbout, orchestratorLabel, useHeldState } from './AgentRow.tsx';

const subscribeHash = (fn: () => void): (() => void) => {
  addEventListener('hashchange', fn);
  return () => removeEventListener('hashchange', fn);
};

export function DeskPanel({
  name,
  close,
  behind,
}: {
  name: string | null;
  close?: (focus?: boolean) => void;
  behind?: () => boolean;
}) {
  const [state, hold] = useHeldState(behind);
  const now = useMinute();
  useActed(); // its counts leave out the items acted on
  const o = deskNamed(name, state);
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
      className={`${close ? 'min-w-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none] pb-4' : 'flex w-[var(--desk-w,300px)] shrink-0 flex-col border-r border-(--color-border) [--color-surface:var(--color-bg)]'} bg-(--color-surface)`}
    >
      {/* a top bar, the start of the topbar on a PC (style.css); kept in view over the list */}
      <div className="topbar sticky top-0 z-1 gap-0">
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
          <section id="desk-needs" data-panel="needs">
            <Head name="Needs you" n={n} />
            {n || o.todos?.length ? (
              <NeedsList o={o} s={s} now={now} ask={ask} askAgent={askAgent} close={close} behind={behind} />
            ) : (
              <Note>Nothing waits on you.</Note>
            )}
          </section>
          {!close && <ResizeHandle panel={PANELS.needs} className="relative -my-1" />}
        </>
      )}
      {/* its line on the box, not on the agents: they scroll under it */}
      <div className={o && PART}>
        {o && (
          <section data-panel="agents">
            <Head name="Agents">
              <StatusCounts n={s} />
            </Head>
            {rest.map((c) => (
              <AgentRow key={c.pane.paneId} card={c} ask={askAgent} askOff={askOff} behind={behind} />
            ))}
            {!rest.length && <Note>{s.blocked.length ? 'Only the ones waiting on you.' : 'No agents.'}</Note>}
          </section>
        )}
        {other.length > 0 && (
          <section data-panel="other" className={o && PART}>
            <Head name="Other" />
            {other.map((c) => (
              <AgentRow key={c.pane.paneId} card={c} close={close} behind={behind} />
            ))}
          </section>
        )}
      </div>
    </aside>
  );
}
