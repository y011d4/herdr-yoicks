/**
 * questions/QuestionCard.tsx — what a blocked worker waits on, as a card in its Desk's chat (chat/Workers.tsx: under the worker's last
 * `→ blocked` notice while the chat has it, else at the chat's end, where it then stays: questions.ts's atChatEnd), answered there.
 *
 * Its AskUserQuestion, read whole from its transcript (questions.ts), is a card closed at first: who, how many questions and
 * their headers, the first one, Answer…, and the way to its screen. Answer… opens it in place, the chat brought to its top
 * and unpinned from its end (pane-view.ts's `unpin` event), so a message coming in doesn't carry it away; its row's Answer…
 * (nav.ts's answerAgent) does the same from elsewhere and marks it 2 s. Open, it is the
 * Desk's own question panel's parts (QuestionParts.tsx): a step per question (✓ once answered) and, among several, a last
 * one, Review; every option with its description; a single choice's tap goes on to the next question (as the TUI's digit:
 * from the only one, it sends), a multiSelect's ticks; Type something is a field of one line (the dialog's field takes no
 * newline), Enter (a phone's return key, Next) going on; a question with previews has no Type something but the preview of
 * the option picked, as text, and a field for notes on it. Review lists the answers, each with Edit; Send answers sends them
 * all (POST /api/panes/:id/answer, the bridge types them into the dialog). The head (who, the steps, the question) sticks to
 * the chat's top and the foot (Back, Next…) to its bottom while the card is in view, so the chat alone scrolls and neither
 * goes out from under the finger; a field's scroll margins are their heights, so a focused one is never under them; with a
 * phone's keyboard up (a field focused on a touch screen) the head shrinks to a line each. Chat about this, apart from the
 * answers, declines them all and sends its message to the worker (not the Desk) once its turn has ended. What the card was
 * given stays while it is closed, redrawn or the chat drawn anew (questions.ts's useCard), until the wait is over.
 * A screen-read prompt (a permission, a Codex pane, no transcript here: blocked-prompts.ts's read) is a card always open:
 * the prompt as its screen shows it and every answer a digit gives; a permission's No opens a field whose words go to the
 * worker after the No. Sending, it says so; sent, it says what was answered until the State moves the worker on; refused
 * because the screen changed (409), it says so and reads the question again, open at the one it stopped at.
 */
import { ActionIcon, Anchor, Button, SegmentedControl, Text } from '@mantine/core';
import { type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { focusInHerdr, showAgent } from '../app/nav.ts';
import { apiPost } from '../shared/api.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { showToast } from '../shared/notify.ts';
import { StatusDot } from '../shared/Status.tsx';
import { findPane, subscribe } from '../shared/store.ts';
import { useWide } from '../theme.ts';
import type { AskQuestion } from '../transcript.ts';
import type { QuestionResponse } from '../types.ts';
import { isQuestion, type RowPrompt, read as readPrompt, usePrompt } from './blocked-prompts.ts';
import { answerOf, Option, Options, OwnField, STEPS, steps } from './QuestionParts.tsx';
import { atChatEnd, readQuestion, useCard, useQuestion } from './questions.ts';

/** Pane `paneId`'s card (`name`: its worker's), drawn `at` its notice or the chat's end; nothing while nothing is read. */
export function QuestionCard({ paneId, name, at }: { paneId: string; name: string; at: 'notice' | 'end' }) {
  const blocked = useSyncExternalStore(subscribe, () => findPane(paneId)?.pane?.agent?.status === 'blocked');
  const q = useQuestion(paneId, blocked);
  const screen = usePrompt(paneId, blocked && q?.id === '');
  const box = useRef<HTMLDivElement>(null);
  const has = !!(q?.id || screen);
  // read after its notice was drawn, it grows the log, as an image coming in does: the chat's pin to its end follows it.
  // Its row's Answer… (nav.ts's answerAgent, an `answer` event): opened (its own Answer…: its top at the chat's, the chat
  // unpinned, on a PC the focus on its first option), or open already, the same done here; and marked for HIGHLIGHT_MS
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const grown = new ResizeObserver(() => el.dispatchEvent(new Event('load')));
    grown.observe(el);
    let lit: ReturnType<typeof setTimeout> | undefined;
    const answer = (): void => {
      const closed = el.querySelector<HTMLElement>('[data-action=question-open]');
      const log = el.closest('.chat-log');
      if (closed) closed.click();
      else if (log) {
        el.dispatchEvent(new Event('unpin'));
        log.scrollTop += el.getBoundingClientRect().top - log.getBoundingClientRect().top;
        if (matchMedia(DESKTOP_QUERY).matches)
          el.querySelector<HTMLElement>('.ask-opt')?.focus({ preventScroll: true });
      }
      el.dataset.highlight = '';
      clearTimeout(lit);
      lit = setTimeout(() => {
        delete el.dataset.highlight;
      }, HIGHLIGHT_MS);
    };
    el.addEventListener('answer', answer);
    return () => {
      grown.disconnect();
      el.removeEventListener('answer', answer);
      clearTimeout(lit);
    };
  }, [has]);
  if (!has) return null;
  if (at === 'end')
    atChatEnd(paneId, true); // drawn at the end: it stays there
  else if (atChatEnd(paneId)) return null; // under its notice only while it isn't at the end
  return (
    <div ref={box} className={CARD} data-chat-prompt={name} data-question-card={paneId}>
      {q?.id ? (
        <Asked key={q.id} paneId={paneId} name={name} asked={q} box={box} />
      ) : (
        <OnScreen key={screen!.id} paneId={paneId} name={name} asks={screen!} />
      )}
    </div>
  );
}

// the card: as wide as a message at most, the waiting color on its left edge. No overflow of its own (a Mantine Card's
// `hidden`): its head and foot stick to the chat's edges, which another scroll box between would stop.
// Marked (`data-highlight`, its row's Answer… took the user here): its outline, over its edge and its stuck head, for
// HIGHLIGHT_MS, pulsing twice unless motion is reduced (style.css's card-highlight)
const CARD =
  'question-card group/card flex w-full max-w-[600px] flex-col gap-2.5 self-center rounded-[10px] border border-l-3 border-(--color-border) border-l-(--color-blocked) bg-(--color-surface) px-3 pb-3 pt-2.5 ' +
  'data-highlight:outline-2 data-highlight:-outline-offset-2 data-highlight:outline-(--color-blocked) motion-safe:data-highlight:animate-[card-highlight_1s_ease-in-out_2]';
export const HIGHLIGHT_MS = 2000;
// stuck, flush with the chat's top and bottom (sticky sits inside the chat's padding: 12px over it, 20px under it), over what
// scrolls under them
const HEAD =
  'sticky top-[-12px] z-2 -mx-3 -mt-2.5 flex flex-col gap-2 rounded-t-[10px] border-b border-(--color-border) bg-(--color-surface) px-3 pb-2 pt-2.5 touch:group-has-[textarea:focus]/card:gap-1';
const FOOT =
  'sticky bottom-[-20px] z-2 -mx-3 flex gap-1.5 border-y border-(--color-border) bg-(--color-surface) px-3 py-2';
// a field in the card scrolled into view (focused, typed in) clears the head and the foot (their heights: Asked's ResizeObserver)
const FIELD = { input: 'scroll-mt-[calc(var(--card-head,0px)+8px)] scroll-mb-[calc(var(--card-foot,0px)+8px)]' };

const hasPreview = (q: AskQuestion): boolean => q.options.some((o) => !!o.preview);
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Its worker, what it asks, and (open) ▴, which closes it, keeping what it was given. */
function Who({ name, what, close }: { name: string; what: string; close?: () => void }) {
  return (
    <div className="flex min-h-7 items-center gap-1.5 text-[13.5px]">
      <StatusDot status="blocked" />
      <b className="min-w-0 truncate">{name}</b>
      <Text span fz={13} c="dimmed" className="shrink-0">
        {what}
      </Text>
      <span className="flex-1" />
      {close && (
        <ActionIcon
          variant="subtle"
          color="gray"
          size={28}
          aria-label="Close (keeps what you gave)"
          data-action="question-close"
          onClick={close}
        >
          &#9650;
        </ActionIcon>
      )}
    </div>
  );
}

/** The way to answer on its screen: its drawer, and on a PC herdr's pane. */
function Elsewhere({ paneId }: { paneId: string }) {
  const wide = useWide();
  return (
    <Text fz={12} c="dimmed">
      Or on its screen:{' '}
      <Anchor component="button" fz={12} data-action="question-screen" onClick={() => showAgent(paneId)}>
        Screen
      </Anchor>
      {wide && (
        <>
          {' '}
          ·{' '}
          <Anchor component="button" fz={12} onClick={() => focusInHerdr(paneId)}>
            herdr &#8599;
          </Anchor>
        </>
      )}
    </Text>
  );
}

/** Said once an answer went: until the State moves the worker on, or `sending` while it goes. */
const Sent = ({ text, sending }: { text: string; sending: boolean }) => (
  <Text fz={13} c={sending ? 'dimmed' : 'done'} lineClamp={3} data-sent="">
    {sending ? `Sending… ${text}` : `✓ You answered ${text}`}
  </Text>
);

/** A refusal of an answer: said, and (the screen changed) the question read again, `again`. */
function refused(err: unknown, name: string, again: () => void): void {
  const e = err as { code?: string; message: string };
  if (e.code === 'not_delivered') {
    showToast('Message not delivered', `${name} got the answer, but not the message: tell it on its screen.`);
    return;
  }
  if (e.code === 'question_changed' || e.code === 'prompt_changed') {
    showToast('Question changed', `${name}'s screen changed before your answer was typed: look at it again.`);
    again();
  } else showToast(e.code === 'answer_in_progress' ? 'Already answering' : 'Send failed', e.message);
}

const post = (paneId: string, body: Record<string, unknown>): Promise<unknown> =>
  apiPost(`/api/panes/${encodeURIComponent(paneId)}/answer`, body);

function Asked({
  paneId,
  name,
  asked,
  box,
}: {
  paneId: string;
  name: string;
  asked: QuestionResponse;
  box: RefObject<HTMLDivElement | null>;
}) {
  const qs = asked.questions ?? [];
  const n = qs.length;
  const [c, set] = useCard(paneId, asked.id, n);
  const several = n > 1;
  const review = several && c.step === n;
  const q = review ? null : qs[c.step];
  const answers = qs.map((x, i) => answerOf(x, c.drafts[i]));
  const unanswered = answers.findIndex((a) => !a);
  const reach = unanswered < 0 ? (several ? n : n - 1) : unanswered; // no step past the first question without an answer
  const head = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const turned = useRef<'open' | 'step' | null>(null); // what the last change was: the chat follows it (below)
  const focused = useRef(false); // the focus was in the card as the step changed

  // the heads' heights, for the fields' scroll margins
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !c.open) return;
    const sized = new ResizeObserver(() => {
      el.style.setProperty('--card-head', `${head.current?.offsetHeight ?? 0}px`);
      el.style.setProperty('--card-foot', `${foot.current?.offsetHeight ?? 0}px`);
    });
    for (const p of [head.current, foot.current]) if (p) sized.observe(p);
    return () => sized.disconnect();
  }, [c.open]);
  // opened: the card's top at the chat's (once); another question: the card's top back in view if it went above, the focus,
  // when it was in the card, on that question's step (a keyboard goes on from there)
  useLayoutEffect(() => {
    const how = turned.current;
    turned.current = null;
    const el = box.current,
      log = el?.closest('.chat-log');
    if (!how || !el || !log) return;
    const off = el.getBoundingClientRect().top - log.getBoundingClientRect().top;
    if (how === 'open' || off < 0) log.scrollTop += off;
    const desk = matchMedia(DESKTOP_QUERY).matches;
    if (how === 'open' && desk) el.querySelector<HTMLElement>('.ask-opt')?.focus({ preventScroll: true });
    if (how === 'step' && focused.current)
      (
        el.querySelector<HTMLElement>('[role=radiogroup] input:checked') ?? el.querySelector<HTMLElement>('.ask-opt')
      )?.focus({ preventScroll: true });
    focused.current = false;
  }, [c.open, c.step]);

  function open(): void {
    box.current?.dispatchEvent(new Event('unpin')); // a message coming in no longer carries the chat to its end
    turned.current = 'open';
    set({ open: true });
  }
  function go(step: number): void {
    focused.current = !!box.current?.contains(document.activeElement);
    turned.current = 'step';
    set({ step });
  }
  const edit = (patch: Partial<(typeof c.drafts)[number]>) =>
    c.drafts.map((d, i) => (i === c.step ? { ...d, ...patch } : d));

  /** Every answer, in one POST: the dialog's keys typed by the bridge. */
  async function send(drafts = c.drafts): Promise<void> {
    if (c.sending) return;
    const body = qs.map((x, i) => {
      const d = drafts[i];
      const text = d.typing ? oneLine(d.own) : '';
      const pick = x.multiSelect
        ? x.options.map((o) => o.label).filter((l) => d.picked.includes(l))
        : text
          ? []
          : d.picked.slice(0, 1);
      const notes = hasPreview(x) ? oneLine(c.notes[i]) : '';
      return { pick, ...(text ? { text } : {}), ...(notes ? { notes } : {}) };
    });
    set({ drafts, sending: true, sent: qs.map((x, i) => answerOf(x, drafts[i])).join(' · ') });
    try {
      await post(paneId, { id: asked.id, answers: body });
      set({ sending: false });
    } catch (err) {
      const at = (err as { step?: number }).step;
      set({ sending: false, sent: '', open: true, step: Math.min(at ?? c.step, several ? n : n - 1) });
      refused(err, name, () => {
        void readQuestion(paneId, true);
      });
    }
  }
  /** On from this question with its answer (`drafts`): the next one, Review, or (the only one) sent. */
  function advance(drafts = c.drafts): void {
    if (c.sending) return;
    if (!several) {
      void send(drafts);
      return;
    }
    set({ drafts });
    go(c.step + 1);
  }
  async function chat(): Promise<void> {
    const text = c.chat.trim();
    if (!text || c.sending) return;
    set({ sending: true, sent: `with a message to ${name}: ${oneLine(text)}` });
    try {
      await post(paneId, { id: asked.id, chat: text });
      set({ sending: false });
    } catch (err) {
      set((err as { code?: string }).code === 'not_delivered' ? { sending: false } : { sending: false, sent: '' });
      refused(err, name, () => {
        void readQuestion(paneId, true);
      });
    }
  }

  if (c.sent) return <Sent text={c.sent} sending={c.sending} />;
  const what = several ? `asks ${n} questions` : 'asks a question';
  if (!c.open)
    return (
      <>
        <Who name={name} what={what} />
        {several && (
          <Text fz={12} c="dimmed" truncate="end" mt={-6}>
            {qs.map((x) => x.header).join(' · ')}
          </Text>
        )}
        <Text fz={14} lh={1.4} lineClamp={2} className="wrap-anywhere">
          {qs[0]?.question}
        </Text>
        <div className="flex items-center gap-3">
          <Button size="compact-md" color="blocked" data-action="question-open" onClick={open}>
            Answer…
          </Button>
          <span className="flex-1" />
          <Elsewhere paneId={paneId} />
        </div>
      </>
    );
  const d = q ? c.drafts[c.step] : null;
  const previews = !!q && hasPreview(q);
  const typed = !!d?.typing && !!d.own.trim();
  const shown = q && previews ? (q.options.find((o) => d!.picked.includes(o.label)) ?? null) : null;
  const lastQ = c.step === n - 1;
  return (
    <>
      <div ref={head} className={HEAD} data-card-head="">
        <Who name={name} what={what} close={() => set({ open: false })} />
        {several && (
          <SegmentedControl
            data-card-steps=""
            aria-label="Questions"
            fullWidth
            size="xs"
            disabled={c.sending}
            value={String(c.step)}
            onChange={(to) => go(Number(to))}
            classNames={{ ...STEPS, label: `${STEPS.label} touch:group-has-[textarea:focus]/card:py-0.5` }}
            data={[...steps(qs, answers, reach), { value: String(n), disabled: reach < n, label: 'Review' }]}
          />
        )}
        <Text
          className="question-card-q whitespace-pre-wrap wrap-anywhere touch:group-has-[textarea:focus]/card:truncate touch:group-has-[textarea:focus]/card:whitespace-nowrap"
          fz={15}
          fw={600}
          lh={1.4}
        >
          {q ? q.question : 'Review your answers'}
        </Text>
      </div>
      {q && d ? (
        <Options>
          <Text fz={12.5} c="dimmed" mt={-4}>
            {q.multiSelect ? 'Pick any number' : previews ? 'Pick one · each has a preview' : 'Pick one'}
          </Text>
          {q.options.map((o, i) => {
            const on = d.picked.includes(o.label) && (q.multiSelect || !typed);
            return (
              <Option
                key={o.label}
                num={on ? '✓' : q.multiSelect ? '' : String(i + 1)}
                label={o.label}
                description={o.description}
                marked={on}
                pressed={on}
                disabled={c.sending || !o.label}
                side={
                  o.preview ? (
                    <Text span fz={12} c="accent" className="shrink-0">
                      preview
                    </Text>
                  ) : undefined
                }
                onClick={() => {
                  if (q.multiSelect)
                    set({
                      drafts: edit({ picked: on ? d.picked.filter((l) => l !== o.label) : [...d.picked, o.label] }),
                    });
                  else if (previews) set({ drafts: edit({ picked: [o.label] }) });
                  else advance(edit({ picked: [o.label], typing: false }));
                }}
              />
            );
          })}
          {!previews && (
            <>
              <Option
                extra
                data-action="question-own"
                num={q.multiSelect ? (d.typing ? '✓' : '') : String(q.options.length + 1)}
                label="Type something"
                description=""
                marked={q.multiSelect && d.typing}
                pressed={d.typing}
                disabled={c.sending}
                onClick={() => set({ drafts: edit({ typing: !d.typing }) })}
              />
              {d.typing && (
                <OwnField
                  key={c.step}
                  line
                  classNames={FIELD}
                  aria-label={`Your answer to: ${q.question}`}
                  placeholder="Your answer"
                  value={d.own}
                  disabled={c.sending}
                  onChange={(e) => set({ drafts: edit({ own: e.currentTarget.value }) })}
                  enter={() => {
                    if (answers[c.step]) advance();
                  }}
                  cancel={() => set({ drafts: edit({ typing: false }) })}
                />
              )}
            </>
          )}
          {shown?.preview && (
            <>
              <Text fz={12} c="dimmed" mt={4}>
                Preview ·{' '}
                <Text span fz={12} fw={650} c="var(--color-text)">
                  {shown.label}
                </Text>
              </Text>
              {/* the model's text: shown as text, never HTML */}
              <pre
                className="m-0 overflow-x-auto rounded-lg border border-(--color-border) bg-(--color-bg) px-3 py-2 font-mono text-[12.5px] leading-[1.45]"
                data-preview=""
              >
                {shown.preview}
              </pre>
              <OwnField
                key={`notes${c.step}`}
                line
                autoFocus={false}
                classNames={{ ...FIELD, label: 'mb-1 text-[12px] font-normal text-(--color-text-dim)' }}
                label="Notes on this choice (optional)"
                placeholder="Add notes…"
                value={c.notes[c.step]}
                disabled={c.sending}
                onChange={(e) => set({ notes: c.notes.map((x, i) => (i === c.step ? e.currentTarget.value : x)) })}
                enter={() => {
                  if (answers[c.step]) advance();
                }}
                cancel={() => (document.activeElement as HTMLElement | null)?.blur()}
              />
            </>
          )}
        </Options>
      ) : (
        <div className="flex flex-col gap-1.5" data-review="">
          {qs.map((x, i) => (
            <div
              key={i}
              className="flex items-start gap-2 rounded-lg border border-(--color-border) bg-(--color-surface-2) px-3 py-2"
            >
              <div className="min-w-0 flex-1 wrap-anywhere">
                <Text fz={12.5} c="dimmed">
                  {x.question}
                </Text>
                <Text fz={14} fw={600}>
                  {answers[i]}
                </Text>
                {hasPreview(x) && oneLine(c.notes[i]) && <Text fz={12.5}>{`Notes: ${oneLine(c.notes[i])}`}</Text>}
              </div>
              <Anchor component="button" fz={13} disabled={c.sending} data-action="question-edit" onClick={() => go(i)}>
                Edit
              </Anchor>
            </div>
          ))}
        </div>
      )}
      <div ref={foot} className={FOOT} data-card-foot="">
        {c.step > 0 && (
          <Button variant="default" disabled={c.sending} data-action="question-back" onClick={() => go(c.step - 1)}>
            &larr; Back
          </Button>
        )}
        {review ? (
          <Button
            className="min-w-0 flex-1"
            loading={c.sending}
            data-action="question-send"
            onClick={() => {
              void send();
            }}
          >
            Send answers
          </Button>
        ) : (
          <Button
            className="min-w-0 flex-1"
            disabled={!answers[c.step]}
            loading={c.sending}
            data-action="question-next"
            onClick={() => advance()}
          >
            {lastQ ? (several ? 'Review →' : 'Send') : 'Next →'}
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Option
          extra
          data-action="question-chat"
          num="…"
          label="Chat about this"
          description={`Don't answer: tell ${name} something instead`}
          marked={false}
          pressed={c.chatting}
          disabled={c.sending}
          onClick={() => set({ chatting: !c.chatting })}
        />
        {c.chatting && (
          <>
            <OwnField
              classNames={FIELD}
              aria-label={`To ${name} about its questions`}
              placeholder={`Write to ${name}…`}
              value={c.chat}
              disabled={c.sending}
              onChange={(e) => set({ chat: e.currentTarget.value })}
              enter={() => {
                void chat();
              }}
              cancel={() => set({ chatting: false })}
            />
            <div className="flex items-center gap-2">
              <Text fz={12} c="dimmed" className="min-w-0 flex-1">
                It declines the questions, then gets this once its turn has ended.
              </Text>
              <Button
                disabled={!c.chat.trim()}
                loading={c.sending}
                data-action="question-chat-send"
                onClick={() => {
                  void chat();
                }}
              >{`Send to ${name}`}</Button>
            </div>
          </>
        )}
      </div>
      <Elsewhere paneId={paneId} />
    </>
  );
}

/** A prompt read off its screen: always open, every answer a digit gives (none that asks for typing or ticks a box). */
function OnScreen({ paneId, name, asks }: { paneId: string; name: string; asks: RowPrompt }) {
  const [c, set] = useCard(paneId, asks.id, 0);
  const ask = isQuestion(asks); // an AskUserQuestion's tab, not a permission
  const press = asks.options.filter(
    (o) => +o.send >= 1 && +o.send <= 9 && !/^(\[.\] |Type something|Chat about this)/i.test(o.label),
  );
  const tells = (label: string): boolean => !ask && /^No\b/i.test(label); // a permission's No: words for the worker after it
  async function answer(send: string, label: string, text = ''): Promise<void> {
    if (c.sending) return;
    set({ sending: true, sent: label });
    try {
      await post(paneId, { prompt: asks.id, press: send, ...(text ? { text } : {}) });
      set({ sending: false });
    } catch (err) {
      set((err as { code?: string }).code === 'not_delivered' ? { sending: false } : { sending: false, sent: '' });
      refused(err, name, () => {
        void readPrompt(paneId);
      });
    }
  }
  if (c.sent) return <Sent text={c.sent} sending={c.sending} />;
  const no = press.find((o) => tells(o.label));
  return (
    <>
      <Who name={name} what={ask ? 'asks a question' : 'asks for permission'} />
      {/* the screen's dashed rules between its parts: line breaks */}
      <Text fz={14} lh={1.45} className="whitespace-pre-wrap wrap-anywhere">
        {asks.question.replace(/\s*[╌┄─-]{8,}\s*/g, '\n')}
      </Text>
      <Options>
        {press.map((o) => (
          <Option
            key={o.send}
            num={o.send}
            label={o.label}
            description={o.description}
            marked={false}
            pressed={o === no ? c.chatting : undefined}
            disabled={c.sending}
            data-answer={o.send}
            onClick={() => {
              if (o === no) set({ chatting: !c.chatting });
              else void answer(o.send, o.label);
            }}
          />
        ))}
        {no && c.chatting && (
          <>
            <OwnField
              aria-label={`What ${name} should do instead`}
              placeholder={`And tell ${name} what to do instead (optional)`}
              value={c.chat}
              disabled={c.sending}
              onChange={(e) => set({ chat: e.currentTarget.value })}
              enter={() => {
                void answer(no.send, no.label, c.chat.trim());
              }}
              cancel={() => set({ chatting: false })}
            />
            <Button
              loading={c.sending}
              data-action="question-no"
              onClick={() => {
                void answer(no.send, no.label, c.chat.trim());
              }}
            >
              {c.chat.trim() ? `${no.label}, and send this to ${name}` : no.label}
            </Button>
          </>
        )}
      </Options>
      {press.length < asks.options.length && (
        <Text fz={12} c="dimmed">
          Its other answers (typing one, picking several) are on its screen.
        </Text>
      )}
      <Elsewhere paneId={paneId} />
    </>
  );
}
