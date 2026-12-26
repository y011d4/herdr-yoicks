/**
 * desk/DeskTabs.tsx — a phone's row of Desks at the screen's bottom, under the composer (below WIDE_QUERY; app/App.tsx
 * draws it after #screen, so it stays the same element from Desk to Desk): a tap opens one, in the rail's order. Each has
 * its orchestrator's dot, its name and what waits on the user there. None with one Desk; hidden while the soft keyboard
 * is up (App.tsx's data-keyboard), which leaves the chat little room. Too many for the width scroll sideways.
 */
import { deskHash } from '../app/routes.ts';
import { StatusDot } from '../shared/Status.tsx';
import { NeedsBadge, needsYou, useActed, useMinute } from '../todos/Todos.tsx';
import { orchestratorLabel, useHeldState } from './AgentRow.tsx';
import { deskStatus } from './Sidebar.tsx';

/** The Desk on show brought into the row's view as it becomes that one (a ref: not at each State, the user may have
 *  scrolled on). Its result is dropped: a newer browser's is a promise, which React would take for the ref's cleanup. */
const inView = (a: HTMLElement | null): void => {
  a?.scrollIntoView({ inline: 'center', block: 'nearest' });
};

export function DeskTabs({ desk, inert }: { desk: string | null; inert?: true }) {
  const [state, hold] = useHeldState();
  const now = useMinute();
  useActed(); // its counts leave out the items acted on
  if (!state || state.orchestrators.length < 2) return null;
  return (
    <nav
      id="desk-tabs"
      aria-label="Desks"
      inert={inert}
      {...hold}
      className="flex shrink-0 overflow-x-auto overscroll-contain bg-(--color-surface) pb-(--safe-bottom) [scrollbar-width:none] in-data-keyboard:hidden"
    >
      {state.orchestrators.map((o) => {
        const on = o.name === desk;
        const label = orchestratorLabel(o);
        const n = needsYou(o, state, now);
        const status = deskStatus(o);
        return (
          <a
            key={o.name}
            ref={on ? inView : undefined}
            href={deskHash(o.name)}
            data-tab={o.name}
            data-desk-color={o.color || undefined}
            aria-current={on ? 'page' : undefined}
            aria-label={`${label}, ${status}${n ? `, ${n} waiting on you` : ''}`}
            className="flex h-11 min-w-22 flex-1 items-center justify-center gap-1.5 border-t-2 border-(--color-border) px-2 text-[13px] text-(--color-text-dim) no-underline
              aria-[current=page]:border-(--desk,var(--color-accent)) aria-[current=page]:bg-(--color-surface-2) aria-[current=page]:font-semibold aria-[current=page]:text-(--color-text)"
          >
            <StatusDot status={status} />
            <span className="truncate">{label}</span>
            <NeedsBadge n={n} />
          </a>
        );
      })}
    </nav>
  );
}
