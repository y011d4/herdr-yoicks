/** chat/PaneHeader.tsx — an opened pane's header pieces (app/AgentDrawer.tsx's): its title (PaneTitle, a Desk's state
 *  too: DeskState), its terminal ⇄ chat toggle (ViewToggle) and its ⋮ (AgentMenu). */
import { Menu, SegmentedControl, Text } from '@mantine/core';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { TopbarIcon } from '../desk/AgentRow.tsx';
import { canReview, openReview, runningReview, stopReview } from '../review/Review.tsx';
import { modelLabel } from '../shared/dashboard-group.ts';
import { actionItem, CLEAR_ICON, EDIT_ICON, icon, OUT, REVIEW_ICON, STOP_ICON } from '../shared/rows.tsx';
import { StatusDot } from '../shared/Status.tsx';
import { findPane, useAppState } from '../shared/store.ts';
import { type Mode, paneView, useToggle } from './pane-state.ts';

// The title: the pane's agent and where it is, or for a Desk (a PC's header: DeskTopTitle) what it's up to.
// A pane gone from the State keeps its last title (a Desk holds through its orchestrator's replacement).
export function PaneTitle({ paneId, desk }: { paneId: string; desk: boolean }) {
  const state = useAppState();
  const last = useRef<ReactNode>(null);
  const found = findPane(paneId);
  if (found || last.current === null) {
    if (desk) {
      const st = found?.pane?.agent?.status ?? '';
      const sub = st === 'working' ? 'working…' : st === 'blocked' ? 'needs you' : 'ready';
      last.current = <DeskState status={st || 'idle'} text={sub} />;
    } else {
      const name =
        found?.pane?.agent?.herdrName ||
        found?.pane?.agent?.displayName ||
        found?.pane?.agent?.name ||
        found?.pane?.title ||
        paneId;
      // the name and (dim) its model when known (short: it fits a phone's), then where it is: the tab, unless the name
      // already says it (agent start labels the tab by the name); under them, small, what it is for, as its orchestrator
      // said (one line, all of it on hover)
      const purpose = state?.purposes?.[paneId];
      const model = state?.models?.[paneId];
      const where = [
        model ? modelLabel(model) : '',
        !found
          ? ''
          : found.tab.label && found.tab.label !== name
            ? `${found.ws.label} / ${found.tab.label}`
            : found.ws.label,
      ]
        .filter(Boolean)
        .join(' · ');
      const head = (
        <>
          {name}
          {where ? <Subtitle>{`· ${where}`}</Subtitle> : null}
        </>
      );
      last.current = !purpose ? (
        head
      ) : (
        <>
          <div className="truncate">{head}</div>
          <Text className="title-purpose" fz={12} fw={400} lh={1.3} c="dimmed" truncate title={purpose}>
            {purpose}
          </Text>
        </>
      );
    }
  }
  return last.current;
}

// a pane's terminal ⇄ chat (Chat | Term, the one on show marked: each segment's label carries data-mode), hidden
// until it has a transcript. A Desk has no terminal.
export function ViewToggle({ paneId }: { paneId: string }) {
  const { shown, mode } = useToggle(paneId);
  const hidden = shown ? undefined : { display: 'none' };
  return (
    <SegmentedControl
      id="btn-view-toggle"
      size="xs"
      radius="xl"
      style={hidden}
      value={mode ?? 'chat'}
      data={[
        { value: 'chat', label: <span data-mode="chat">Chat</span> },
        { value: 'terminal', label: <span data-mode="terminal">Term</span> },
      ]}
      onChange={(m) => paneView?.setMode(m as Mode, true)}
    />
  );
}

// the dim part of a title: where the pane is, or what the Desk is up to (`c`: its status's color)
const Subtitle = ({ className = '', c, children }: { className?: string; c?: string; children: string }) => (
  <Text span className={`topbar-subtitle ${className}`} fz={12} fw={400} ml={6} c={c ?? 'dimmed'}>
    {children}
  </Text>
);

export interface AgentActions {
  rename: () => void;
  clear: () => void;
  stop: () => void;
  openInHerdr: () => void;
}

/** Whether ⋮'s menu is open: the drawer's Escape closes the drawer only while it isn't (app/AgentDrawer.tsx). */
export let agentMenuOpen = false;

/** A pane's ⋮: Mantine's menu under it (closes on a pick, a tap outside or Escape). Each item
 *  44px tall, the app's touch target. Any Escape while it is open closes it: Mantine's own handler is the
 *  dropdown's, and its focus moves in only a moment after it opens (a timer), so an Escape from ⋮ before that
 *  closed nothing, the menu staying and, with a menu open, the drawer too. `wide` (a PC) adds Open in herdr first:
 *  from a phone it would switch the PC's screen out of sight. */
export function AgentMenu({
  actions,
  paneId,
  wide = false,
}: {
  actions: AgentActions;
  paneId?: string;
  wide?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const state = useAppState();
  const review = paneId ? runningReview(state, { paneId }) : null;
  useLayoutEffect(() => {
    // as it commits: no Escape meanwhile finds the menu shown and the drawer not told
    agentMenuOpen = opened;
    if (!opened) return;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) setOpened(false);
    };
    addEventListener('keydown', onKey, true);
    return () => {
      agentMenuOpen = false;
      removeEventListener('keydown', onKey, true);
    };
  }, [opened]);
  return (
    <Menu id="btn-agent-menu" position="bottom-end" width={246} radius="md" opened={opened} onChange={setOpened}>
      <Menu.Target>
        <TopbarIcon label="Agent actions">&#8942;</TopbarIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {wide && (
          <Menu.Item id="am-herdr" {...actionItem(icon(OUT))} onClick={actions.openInHerdr}>
            Open in herdr
          </Menu.Item>
        )}
        {paneId && (review || canReview(state, paneId)) && (
          <Menu.Item
            id="am-review"
            {...actionItem(REVIEW_ICON)}
            onClick={() => {
              void openReview({ paneId });
            }}
          >
            {review ? 'Open review' : 'Review diff'}
          </Menu.Item>
        )}
        {review && (
          <Menu.Item
            id="am-review-stop"
            {...actionItem(STOP_ICON)}
            onClick={() => {
              void stopReview(review.id);
            }}
          >
            Stop review
          </Menu.Item>
        )}
        <Menu.Item id="am-rename" {...actionItem(EDIT_ICON)} onClick={actions.rename}>
          Rename…
        </Menu.Item>
        <Menu.Item id="am-clear" {...actionItem(CLEAR_ICON)} onClick={actions.clear}>
          Clear (fresh session)…
        </Menu.Item>
        <Menu.Item id="am-stop" {...actionItem(STOP_ICON)} color="var(--color-blocked)" onClick={actions.stop}>
          Stop agent…
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

// A Desk's state, a PC's topbar title (its name, right before it, is the Desk column's, desk/DeskPanel.tsx): its dot and a word on it,
// colored while it works or needs the user
export const DeskState = ({ status, text }: { status: string; text: string }) => (
  <span className="flex items-center gap-2">
    <StatusDot status={status} />
    <Text span className="desk-state" fz={13} c={status === 'working' || status === 'blocked' ? status : 'dimmed'}>
      {text}
    </Text>
  </span>
);
