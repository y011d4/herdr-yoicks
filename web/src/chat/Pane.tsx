/**
 * chat/Pane.tsx — an opened pane (#/pane/<id>, in app/AgentDrawer.tsx's drawer, with the header pieces of
 * PaneHeader.tsx) or an orchestrator's running Desk (#/desk/<name>): its status bar (DeskBar.tsx), the composer
 * (Composer.tsx) and a pane's quick keys, around the pane's body. The body (terminal, chat) is pane-view.ts,
 * imperative, in #pane-view: created on mount, destroyed on unmount, one at a time. Below it, while the view
 * reports a prompt, the answer panel (PromptPanel.tsx); last the bar of the composer and, a pane's, the terminal keys
 * (InputBar).
 * A pane's chat is read-only: its composer and keys show with its terminal.
 * An orchestrator's Desk (hl:<name>: no herdr pane, no terminal, no keys) sends through /api/orchestrators/:name/*,
 * and its question (the State's headless.pending) is HeadlessQuestions'. While the question is open the composer is
 * locked, its draft as it is: the panel's Chat about this has a field of its own.
 */
import { ActionIcon, Button, Indicator } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { HeadlessQuestions, PromptPanel } from '../questions/PromptPanel.tsx';
import { apiPost, headlessName } from '../shared/api.ts';
import { draftKey, setQuote } from '../shared/drafts.ts';
import { showToast } from '../shared/notify.ts';
import { deskNamed, findPane, store, useAppState } from '../shared/store.ts';
import { BranchedFrom, TopicBar, TopicSheet } from '../topics/Topics.tsx';
import { createChatLog } from './ChatLog.tsx';
import { addToDraft, addToTodo, Composer, inputUrl, interrupt, sendAtOnce } from './Composer.tsx';
import { type DeskActions, DeskStatus } from './DeskBar.tsx';
import { mountView, paneView, setToggle, useToggle } from './pane-state.ts';
import { createPaneView, type PanelPrompt, type PaneView } from './pane-view.ts';
import './post-keys.ts'; // j and k, Escape in a Desk's composer: a PC's keys for the chat on show

const KEYS: Array<[string, Record<string, unknown>]> = [
  ['Enter', { keys: ['enter'] }],
  ['⌫', { keys: ['backspace'] }],
  ['Esc', { keys: ['esc'] }],
  ['Ctrl+C', { keys: ['ctrl+c'] }],
  ['↑', { keys: ['up'] }],
  ['↓', { keys: ['down'] }],
  ['Tab', { keys: ['tab'] }],
  ['y', { text: 'y', enter: true }],
  ['n', { text: 'n', enter: true }],
  ['1', { text: '1' }],
  ['2', { text: '2' }],
  ['3', { text: '3' }],
];

async function sendKey(paneId: string, payload: Record<string, unknown>): Promise<void> {
  try {
    await apiPost(inputUrl(paneId), payload);
    paneView?.echo();
  } catch (err) {
    showToast('Key send failed', (err as Error).message);
  }
}

/** A pane, or (with `desk`: the orchestrator `name`) a running orchestrator's Desk. */
export function Pane({
  paneId,
  desk,
  actions,
  name = '',
}: {
  paneId: string;
  desk: boolean;
  actions?: DeskActions;
  name?: string;
}) {
  const state = useAppState();
  const { mode } = useToggle(paneId);
  const [prompt, setPrompt] = useState<PanelPrompt | null>(null); // the answer panel's, while blocked in chat
  const [jump, setJump] = useState<{ unread: boolean } | null>(null); // the chat's ↓, while scrolled up from its end
  const [above, setAbove] = useState(0); // a Desk's posts unread, their line over what its chat shows
  const body = useRef<HTMLDivElement>(null);
  const hl = headlessName(paneId);
  const own = useRef<PaneView | null>(null); // this screen's view (paneView: the one on show, a drawer's over a Desk)
  useEffect(() => {
    const view = createPaneView(body.current!, paneId, {
      showToggle: (shown) => setToggle(paneId, { shown }),
      modeChanged: () => setToggle(paneId, { mode: store.view.paneViewMode }),
      prompt: setPrompt,
      jump: (away, unread) => setJump(away ? { unread } : null),
      above: setAbove,
      // a Desk's: beside its draft, but not while its question is open (the composer is locked then)
      reply: (quote, text) => {
        if (hl && deskNamed(hl)?.headless?.pending) {
          showToast('Answer the question first', 'Replies wait while its question is open.');
          return;
        }
        setQuote(draftKey(paneId, name), quote);
        if (text) addToDraft(draftKey(paneId, name), text);
      },
      todo: (line) => {
        if (hl) void addToTodo(hl, line);
      },
      answer: async (text) => !!hl && sendAtOnce(hl, text),
      interrupt: (message) => {
        if (hl) void interrupt(hl, message ? { message } : undefined);
      },
      clear: actions?.clear,
      chatLog: createChatLog,
    });
    own.current = view;
    const unmount = mountView(view, paneId);
    return () => {
      unmount();
      setPrompt(null);
      setJump(null);
      setAbove(0);
    };
  }, [paneId]);
  // while the orchestrator works: what it does, and its ■, at its chat's end (ChatLog.tsx's Typing)
  const working = findPane(paneId)?.pane?.agent?.status === 'working';
  // A pane's chat is for reading: typing and keys are its terminal's (one tap away). Shown until the
  // view is in chat: a bar showing up later would shrink a terminal already scrolled to its bottom
  // (hiding one grows the chat).
  const readOnly = !desk && mode === 'chat';
  const headless = hl ? deskNamed(hl, state)?.headless : null;
  const pending = headless?.pending;
  // a compaction running: the typing bubble says "compacting…"; where it cut, or failed, is a divider in the chat (ChatItem.tsx)
  const compacting = headless?.compact?.state === 'running';
  return (
    <>
      <div
        id="screen-pane"
        className={desk ? 'screen-desk' : undefined}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}
      >
        {desk && <DeskStatus name={name} state={state} actions={actions} />}
        {desk && <TopicBar desk={name} />}
        {desk && <BranchedFrom desk={name} />}
        {!!above && <UnreadAbove n={above} go={(read) => own.current?.toLine(read)} />}
        {/* the engine's (pane-view.ts): the terminal and the chat (its images and workers' names: chat/ChatItem.tsx, chat/Workers.tsx) */}
        <div id="pane-view" ref={body} style={{ display: 'contents' }}></div>
        {/* over the chat's bottom-right corner, above whatever is under it; with nothing under it (a pane's chat
          at rest), above the phone's home indicator. On a PC at the readable column's edge. */}
        {jump && (
          <div className="relative z-[1] h-0 shrink-0">
            <Indicator
              className={`absolute right-4 lg:right-(--wide-gutter) ${readOnly && !working && !prompt ? 'bottom-[calc(var(--safe-bottom)+12px)]' : 'bottom-3'}`}
              color="accent"
              size={10}
              offset={5}
              withBorder
              disabled={!jump.unread}
            >
              <ActionIcon
                id="btn-chat-bottom"
                variant="default"
                size="xl"
                radius="xl"
                fz={18}
                className="shadow-md"
                aria-label={jump.unread ? 'Jump to the latest message (new messages)' : 'Jump to the latest message'}
                title="Jump to the latest message"
                onClick={() => own.current?.toBottom()}
              >
                &#8595;
              </ActionIcon>
            </Indicator>
          </div>
        )}
        {prompt && paneView && <PromptPanel paneId={paneId} prompt={prompt} view={paneView} />}
        {hl && headless && (
          <HeadlessQuestions
            name={hl}
            pending={headless.pending}
            deferred={headless.deferred ?? []}
            keep={(text, focus) => addToDraft(draftKey(paneId, name), text, focus)}
            clear={actions?.clear}
          />
        )}
        {/* what its chat's typing bubble shows (ChatLog.tsx's Typing), for a screen reader: always there, so a change is heard */}
        {desk && (
          <div className="sr-only" role="status">
            {!working
              ? ''
              : compacting
                ? 'The orchestrator is compacting its conversation.'
                : 'The orchestrator is working on a reply.'}
          </div>
        )}
        {/* Esc: Claude Code's interrupt, the one key a read-only chat keeps */}
        {readOnly && working && (
          <div className={`${BAR} px-3 pt-2 pb-[calc(var(--safe-bottom)+8px)]`}>
            <Button
              variant="default"
              fullWidth
              id="btn-pane-interrupt"
              onClick={() => {
                void sendKey(paneId, { keys: ['esc'] });
              }}
            >
              &#9632; Interrupt
            </Button>
          </div>
        )}
        {/* hidden, not unmounted: what is typed stays, as across a terminal ⇄ chat switch */}
        <InputBar
          paneId={paneId}
          desk={desk}
          name={name}
          locked={pending?.permission ? 'run' : !!pending}
          working={working}
          hidden={readOnly}
          clear={actions?.clear}
        />
        {desk && <TopicSheet desk={name} />}
      </div>
    </>
  );
}

/** Over the top of a Desk's chat scrolled past the line of what is read (read-line.ts): the posts unread, a tap on which goes
 *  to the line, and ✕, which marks them all as read. */
export function UnreadAbove({ n, go }: { n: number; go: (read: boolean) => void }) {
  const look = { variant: 'default', h: 36, radius: 'xl', c: 'var(--color-read)', bd: '1px solid var(--color-read)' };
  return (
    <div className="relative z-[1] h-0 shrink-0">
      <Button.Group className="absolute top-2 left-1/2 -translate-x-1/2 rounded-full shadow-md" data-unread="">
        <Button {...look} px={14} fz={13} title="Go to where you read up to" onClick={() => go(false)}>
          {`↑ ${n} new`}
        </Button>
        <Button {...look} px={12} aria-label="Mark all as read" title="Mark all as read" onClick={() => go(true)}>
          ✕
        </Button>
      </Button.Group>
    </div>
  );
}

/** The bar under a pane or a Desk: its composer and, a pane's (a Desk has no terminal), the terminal keys, a row that
 *  scrolls sideways, its scrollbar hidden. */
export function InputBar({
  paneId,
  desk,
  name,
  locked,
  working = false,
  hidden = false,
  clear,
}: {
  paneId: string;
  desk: boolean;
  name: string;
  locked: boolean | 'run';
  working?: boolean;
  hidden?: boolean;
  clear?: () => void;
}) {
  return (
    <div className={`input-bar ${BAR} pb-(--safe-bottom)`} style={hidden ? { display: 'none' } : undefined}>
      <Composer paneId={paneId} desk={desk} name={name} locked={locked} working={working} clear={clear} />
      {!desk && (
        <div
          id="quickkey-row"
          className="flex gap-1.5 overflow-x-auto px-3 pb-2 [scrollbar-width:none] lg:px-(--wide-gutter)"
        >
          {KEYS.map(([label, payload]) => (
            <Button
              key={label}
              className={QKEY}
              variant="default"
              size="compact-md"
              h={36}
              radius={6}
              ff="monospace"
              fz={12}
              fw={400}
              onClick={() => {
                void sendKey(paneId, payload);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

// the bottom bars: the composer's and a read-only chat's ■
const BAR = 'shrink-0 border-t border-(--color-border) bg-(--color-surface)';
const QKEY =
  'qkey shrink-0 text-(--color-text-dim) active:border-(--color-accent) active:bg-(--color-accent) active:text-white';
