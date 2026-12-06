/**
 * ui/DeskPanel.tsx — a PC's Desk column, in the left column beside the rail of Desks (ui/Sidebar.tsx, from WIDE_QUERY's
 * 1024px): the Desk on show (`name`; none before a State or with no Desk) running or stopped. At the topbar's height its
 * name; then what that Desk has for the user: Needs you (its count: Todos.tsx's needsYou), its orchestrator's question,
 * its account's blocked agents (as rows) and its to-do list (Ask the orchestrator quotes an item in the composer beside
 * it); then its other agents, working, done and idle (byUrgency); last Other, the agents no Desk's account lists, blocked
 * first (no Desk has them, whichever is on show). A click on an agent's row opens its menu (Dashboard.tsx's AgentRow):
 * Open in herdr, Show here, Ask a running Desk's orchestrator about it (into the composer beside it; none while an agent's
 * drawer covers that composer: the sidebar stays usable beside the drawer), Stop. A phone has the same in its drawer of
 * Desks (ui/DeskDrawer.tsx, `close`): as wide as the drawer, with ✕ beside its name, and an Ask closes the drawer first,
 * the composer then in sight. Beside (or, a phone's, over) a running Desk's chat, its rows have their agent's thread
 * (ui/Thread.tsx) too, and under its agents "Ended today ·" names the workers that ended today, each opening its thread (a
 * phone's over the drawer, which Back shows again). A phone's has two tabs under its name, Desk (all of the above) and
 * Activity (the Desk's Recent activity, ui/Activity.tsx; a PC has it in its right pane), which says how many came since
 * the user last looked.
 * It holds still while a finger is down (useHeldState), and keeps its scrollTop when a push reorders the rows (no
 * scroll anchoring).
 */
import { Anchor, CloseButton, Group, SegmentedControl, Text } from '@mantine/core';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { newSince, useActivity } from '../activity.ts';
import { byUrgency, deskGroups, deskSummary, type DashboardCard } from '../dashboard-group.ts';
import { draftKey, setQuote } from '../drafts.ts';
import { deskThreads, openThread, store, subscribe, threadName, type DeskThreads } from '../store.ts';
import { paneNamed } from '../nav.ts';
import { todoQuote } from '../transcript.ts';
import type { TodoItem } from '../types.ts';
import { ActivityList, useLook } from './Activity.tsx';
import { AgentRow, agentCards, askAbout, orchestratorLabel, useHeldState } from './Dashboard.tsx';
import { StatusCounts } from './Status.tsx';
import { NeedsList, needsYou, useActed, useMinute } from './Todos.tsx';

const subscribeHash = (fn: () => void): (() => void) => {
  addEventListener('hashchange', fn);
  return () => removeEventListener('hashchange', fn);
};

const heading = (text: string, end?: ReactNode) => (
  <div className="flex items-center gap-2 px-3 pt-4 pb-1.5">
    <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.06em">{text}</Text>
    {end && <span className="ml-auto">{end}</span>}
  </div>
);

/** The threads of Desk chat `t` whose workers have ended (none runs under its name, or one started under it since) and that
 *  had something since `today` (its midnight): each name's latest. */
function endedToday(t: DeskThreads, today: number): [string, string][] {
  const out = new Map<string, string>();
  for (const [key, list] of t.threads) {
    const name = threadName(key);
    if ((paneNamed(name) && t.latest.get(name) === key) || !list.some((it) => (it.ts ?? 0) >= today)) continue;
    out.set(name, key);
  }
  return [...out];
}

export function DeskPanel({ name, close }: { name: string | null; close?: (focus?: boolean) => void }) {
  const [state, hold] = useHeldState();
  const now = useMinute();
  useActed(); // its counts leave out the items acted on
  const o = state?.orchestrators.find((x) => x.name === name);
  const cards = byUrgency(agentCards(state, o), store.seenDone);
  const s = deskSummary(cards, store.seenDone);
  const n = o && state ? needsYou(o, state, now) : 0;
  const rest = cards.filter((c) => !s.blocked.includes(c)); // the blocked ones are under Needs you
  const other = byUrgency(deskGroups(agentCards(state), state?.orchestrators ?? []).find((g) => !g.desk)?.cards ?? [], store.seenDone);
  // an agent's drawer over the Desk: its composer is out of reach (the sidebar is not)
  const covered = useSyncExternalStore(subscribeHash, () => location.hash.startsWith('#/pane/'));
  // a running Desk's composer, beside it, takes an item's quote
  const ask = o?.paneId && !covered ? (it: TodoItem): void => { close?.(false); setQuote(draftKey('', o.name), todoQuote(it)); } : undefined;
  // its account's agents only (`agents` known): the orchestrator's tools refuse any other
  const askAgent = o?.paneId && o.agents && !covered ? (c: DashboardCard): void => { close?.(false); askAbout(o.name, c); } : undefined;
  const askOff = !!o?.headless?.pending; // the composer is the question's then
  // its chat on show: its agents' threads (ui/Thread.tsx), and the ones whose workers ended today
  const threads = useSyncExternalStore(subscribe, deskThreads);
  const thread = o?.paneId && !covered && threads?.desk === o.name ? o.name : undefined;
  const ended = thread ? endedToday(threads!, new Date(now).setHours(0, 0, 0, 0)) : [];
  // a phone's: Desk | Activity, its Recent activity (ui/Activity.tsx) a tab of its own (a PC's is the right pane)
  const [tab, setTab] = useState<'desk' | 'activity'>('desk');
  const desk = close && o ? o.name : null;
  const act = useActivity(desk, tab === 'activity', state);
  const from = useLook(desk, act, tab === 'activity');
  const activity = !!desk && tab === 'activity';
  const fresh = newSince(act, from.id);
  return (
    <aside id="desk-panel" aria-label={o ? `${orchestratorLabel(o)}: what needs you, and its agents` : 'Agents'} {...hold}
      className={`${close ? 'min-w-0 flex-1' : 'w-[var(--desk-w,300px)] shrink-0 border-r border-(--color-border)'} overflow-y-auto overscroll-contain [overflow-anchor:none] bg-(--color-surface) px-2 pb-4`}>
      {/* the topbar's height, kept in view over the list */}
      <div className="sticky top-0 z-1 -mx-2 flex h-[52px] items-center border-b border-(--color-border) bg-(--color-surface) px-4">
        {o && <Text id="desk-panel-name" fw={700} fz={17} truncate>{orchestratorLabel(o)}</Text>}
        {close && <CloseButton id="btn-desk-drawer-close" aria-label="Close" size="xl" iconSize={18} className="-mr-2 ml-auto shrink-0 text-(--color-text-dim) hover:text-(--color-text)" onClick={() => close()} />}
      </div>
      {desk && (
        <div className="sticky top-[52px] z-1 -mx-2 border-b border-(--color-border) bg-(--color-surface) px-3 py-2">
          <SegmentedControl fullWidth value={tab} onChange={(v) => setTab(v as 'desk' | 'activity')} data-desk-tabs=""
            data={[{ value: 'desk', label: 'Desk' }, { value: 'activity', label: (
              <span className="inline-flex items-center gap-1.5">Activity{fresh && (
                <span className="rounded-full bg-(--color-accent)/16 px-1.5 text-[11px] font-bold text-(--color-accent)" data-activity-new={fresh}>{fresh}</span>)}</span>
            ) }]} />
        </div>
      )}
      {activity && <div className="-mx-2"><ActivityList desk={desk} act={act} from={from} close={close} /></div>}
      {o && !activity && (
        <>
          <section data-panel="needs">
            {heading(n ? `Needs you · ${n}` : 'Needs you')}
            <div className="px-3">
              {n || o.todos?.length ? <NeedsList o={o} s={s} now={now} ask={ask} askAgent={askAgent} thread={thread} close={close} /> : <Text fz={13} c="dimmed">Nothing waits on you.</Text>}
            </div>
          </section>
          <section data-panel="agents">
            {heading('Agents', <StatusCounts n={s} />)}
            {rest.map((c) => <AgentRow key={c.pane.paneId} card={c} ask={askAgent} askOff={askOff} thread={thread} />)}
            {!rest.length && <Text fz={13} c="dimmed" px={12}>{s.blocked.length ? 'Only the ones waiting on you.' : 'No agents.'}</Text>}
            {ended.length > 0 && (
              <Group data-ended-threads="" gap="2px 10px" px={12} pt={8} fz={13} c="dimmed">
                <span>Ended today ·</span>
                {ended.map(([name, key]) => <Anchor key={key} component="button" type="button" fz={13} c="dimmed" className="hover:text-(--color-text)"
                  data-thread-ended={name} onClick={() => openThread(o.name, key)}>{`${name} ›`}</Anchor>)}
              </Group>
            )}
          </section>
        </>
      )}
      {other.length > 0 && !activity && (
        <section data-panel="other">
          {heading('Other')}
          {other.map((c) => <AgentRow key={c.pane.paneId} card={c} close={close} />)}
        </section>
      )}
    </aside>
  );
}
