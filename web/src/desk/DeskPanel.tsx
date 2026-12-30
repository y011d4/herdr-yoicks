/**
 * desk/DeskPanel.tsx — the Desk on show's column (`name`; none before a State or with no Desk): beside the rail on a PC
 * (desk/Sidebar.tsx), in the drawer of Desks on a phone (desk/DeskDrawer.tsx, `close`: ✕ beside its name, and an Ask
 * closes the drawer first, the composer then in sight). Its name, then Needs you (its question, its account's blocked
 * agents, its to-do list), its other agents by urgency, and last Other: the agents no Desk's account lists; each part drawn
 * as the right pane's are (shared/Column.tsx), on a PC on the chat's background too. There, what needs the
 * user and the agents share the height as its topics and pages do, each scrolling on its own under its headings, the line
 * between them moved by its handle (shared/Resize.tsx's PANELS.needs; style.css's PC block). In the drawer the two are tabs
 * (shared/Column.tsx's Tabs), as its topics and pages are: To-do, and Agents, which has the blocked ones too, first, counted in
 * red on the tab; what the Desk itself waits on the user for is over both. `deskSheet`, the drawer's registry, has the tab.
 * It holds still while a finger is down (useHeldState, which `behind` is for), and keeps its scrollTop when a push reorders the rows (no
 * scroll anchoring).
 */
import { CloseButton, Text } from '@mantine/core';
import { useRef, useSyncExternalStore } from 'react';
import { historySheet } from '../app/sheet.ts';
import { Head, Note, PART, Tabs } from '../shared/Column.tsx';
import { byUrgency, type DashboardCard, deskGroups, deskSummary } from '../shared/dashboard-group.ts';
import { draftKey, setQuote } from '../shared/drafts.ts';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { StatusCounts } from '../shared/Status.tsx';
import { deskNamed, store } from '../shared/store.ts';
import { NeedsBadge, NeedsList, needsYou, openTodos, useActed, useMinute } from '../todos/Todos.tsx';
import { todoQuote } from '../transcript/quotes.ts';
import type { TodoItem } from '../types.ts';
import { AgentRow, agentCards, askAbout, orchestratorLabel, useHeldState } from './AgentRow.tsx';

const subscribeHash = (fn: () => void): (() => void) => {
  addEventListener('hashchange', fn);
  return () => removeEventListener('hashchange', fn);
};

/** The drawer of Desks (desk/DeskDrawer.tsx), of the tab it is on: `To-do` or `Agents`. */
export const deskSheet = historySheet('deskDrawer');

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
  const rest = close ? cards : cards.filter((c) => !s.blocked.includes(c)); // a PC's blocked ones are under Needs you
  const other = byUrgency(
    deskGroups(agentCards(state), state?.orchestrators ?? []).find((g) => !g.desk)?.cards ?? [],
    store.seenDone,
  );
  // the drawer's tab, as it was while it slides out; then the drawer draws this anew (SideDrawer.tsx), on To-do
  const last = useRef('To-do');
  const tab = useSyncExternalStore(deskSheet.subscribe, () => (last.current = deskSheet.get()?.name ?? last.current));
  const list = !close || tab === 'To-do';
  const box = useRef<HTMLElement>(null);
  const waiting = s.blocked.length + deskSummary(other, store.seenDone).blocked.length;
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
      ref={box}
      id="desk-panel"
      aria-label={o ? `${orchestratorLabel(o)}: what needs you, and its agents` : 'Agents'}
      {...hold}
      className={`flex flex-col ${close ? 'min-w-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]' : 'w-[var(--desk-w,300px)] shrink-0 border-r border-(--color-border) [--color-surface:var(--color-bg)]'} bg-(--color-surface)`}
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
            {!close && <Head name="Needs you" n={n} />}
            <NeedsList o={o} s={s} now={now} ask={ask} askAgent={askAgent} close={close} list={list} />
            {list && !o.todos?.length && (close || !n) && <Note>{close ? 'No to-dos.' : 'Nothing waits on you.'}</Note>}
          </section>
          {!close && <ResizeHandle panel={PANELS.needs} className="relative -my-1" />}
        </>
      )}
      {/* its line on the box, not on the agents: they scroll under it */}
      {!(close && o && list) && (
        <div className={o && !close ? PART : undefined}>
          {o && (
            <section data-panel="agents">
              <Head name={!close && 'Agents'}>
                <StatusCounts n={s} />
              </Head>
              {rest.map((c) => (
                <AgentRow key={c.pane.paneId} card={c} ask={askAgent} askOff={askOff} close={close} />
              ))}
              {!rest.length && <Note>{s.blocked.length ? 'Only the ones waiting on you.' : 'No agents.'}</Note>}
            </section>
          )}
          {other.length > 0 && (
            <section data-panel="other" className={o && PART}>
              <Head name="Other" />
              {other.map((c) => (
                <AgentRow key={c.pane.paneId} card={c} close={close} />
              ))}
            </section>
          )}
        </div>
      )}
      {close && o && (
        <Tabs
          at={tab}
          pick={(name) => {
            box.current!.scrollTop = 0; // the other one from its top
            deskSheet.turn(name);
          }}
          tabs={[
            ['To-do', openTodos(o).length],
            [
              'Agents',
              cards.length + other.length,
              !!waiting && (
                <>
                  <NeedsBadge n={waiting} />
                  <span className="sr-only"> waiting on you</span>
                </>
              ),
            ],
          ]}
        />
      )}
    </aside>
  );
}
