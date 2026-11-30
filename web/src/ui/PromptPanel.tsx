/**
 * ui/PromptPanel.tsx — the answer panel of a blocked pane in chat, shown by ui/Pane.tsx while
 * pane-view.ts reports a prompt (it polls the screen and decides when the panel shows): the
 * question and a button per option of the menu read off the screen, with the raw screen as
 * collapsible context below. A Desk's composer stays available; a pane's chat has none (read-only).
 *
 * A tap presses the option's digit, one atomic keystroke that selects and submits it (CLAUDE.md),
 * with the prompt's identity as expect_prompt: the bridge re-reads the screen and presses only into
 * that prompt, else answers 409 (prompt_changed). The buttons are keyed on that identity, so a poll
 * can't swap a button out from under a tap, and a new prompt gets fresh ones. An option that asks for
 * typing ("Type something.", "Chat about this") switches the view to the terminal once it lands: the
 * composer is there.
 */
import { Button, Loader, SegmentedControl, Text, Textarea, UnstyledButton, type TextareaProps } from '@mantine/core';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { apiPost, orchestratorPost } from '../api.ts';
import { DESKTOP_QUERY, enterSends } from '../composer-keys.ts';
import { showToast } from '../notify.ts';
import type { PaneView, PanelPrompt } from '../pane-view.ts';
import type { PromptOption } from '../prompt.ts';
import type { AskQuestion } from '../transcript.ts';
import { Disclosure } from './ChatLog.tsx';
import { confirmModal } from './Modals.tsx';
import { BUILD } from './Settings.tsx';

const COOLDOWN_MS = 1500; // the floor of the re-tap block after a sent answer

export function PromptPanel({ paneId, prompt, view }: { paneId: string; prompt: PanelPrompt; view: Pick<PaneView, 'answered' | 'reread' | 'setMode'> }) {
  const { parsed, id, screen } = prompt;
  const busy = useRef(false); // an answer is in flight or just sent: taps are ignored
  const gen = useRef(0); // per answer, so a stale POST or timer can't release a newer answer's guard
  const cooldown = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const term = useRef<HTMLDetailsElement>(null);
  const [sending, setSending] = useState(false); // the buttons are disabled
  const [sent, setSent] = useState<string | null>(null); // the tapped option, on this prompt's buttons

  const endCooldown = (): void => {
    if (cooldown.current) { clearTimeout(cooldown.current); cooldown.current = null; }
    busy.current = false;
    setSending(false);
  };

  // The panel goes (the pane left `blocked`, or the terminal is shown) with its guard: a new
  // blocked episode is a new prompt.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (cooldown.current) clearTimeout(cooldown.current);
    };
  }, []);

  // A new prompt on screen: its buttons are fresh, not the answered ones, so they're tappable at once
  // (even blocked → blocked with no unblock seen). A screen with no menu in between is left to the
  // unblock or the floor. The terminal collapses only under a question: bare Yes/No buttons need it
  // open, to read what they answer.
  useLayoutEffect(() => {
    setSent(null);
    if (parsed) endCooldown();
    term.current!.open = !parsed?.question;
  }, [id]);

  async function tap(o: PromptOption): Promise<void> {
    const to = parseInt(o.send, 10);
    // Claude's menus never exceed ~6 options: a multi-digit one would submit on its first digit, so
    // it's refused, and the terminal below stays the way to answer it.
    if (busy.current || !id || !Number.isInteger(to) || to < 1 || to > 9) return;
    const mine = ++gen.current;
    busy.current = true;
    if (cooldown.current) { clearTimeout(cooldown.current); cooldown.current = null; }
    setSending(true);
    setSent(o.send);
    const post = apiPost(`/api/panes/${encodeURIComponent(paneId)}/input`, { press: String(to), expect_prompt: id });
    // "Chat about this" hands the turn back to the user in this pane (no closing the drawer after it);
    // "Type something." opens a text field in the prompt, no answer yet (nothing to confirm). Both wait
    // for typing, which is the terminal's (a pane's chat is read-only): it opens once the press lands.
    const chat = /^Chat about this/i.test(o.label);
    const typing = /^(?:\[.\] )?Type something/i.test(o.label); // a multi-select's has its box: "[ ] Type something"
    if (!typing) view.answered(id, chat, post);
    // the view's to do, not the panel's: the pane may leave `blocked` (the panel gone) before the press answers
    if (chat || typing) post.then(() => view.setMode('terminal', false), () => {});
    try {
      await post;
      if (!alive.current || mine !== gen.current) return;
      // The digit submitted the prompt, but the panel shows it (tappable) until the pane's status
      // refreshes: the guard holds through that, so a double tap can't press the digit again into
      // the next prompt. A new prompt or the pane leaving `blocked` releases it sooner.
      cooldown.current = setTimeout(() => { if (mine === gen.current) endCooldown(); }, COOLDOWN_MS);
    } catch (err) {
      if (mine !== gen.current) return; // a newer answer owns the guard
      setSent(null);
      endCooldown();
      if ((err as { code?: string }).code === 'prompt_changed') {
        // the prompt moved on before the digit landed: show the live one, for a new tap
        await view.reread(() => mine === gen.current);
        showToast('Prompt changed', 'The prompt updated before your tap was sent — try again.');
      } else {
        showToast('Send failed', (err as Error).message);
      }
    }
  }

  return (
    <div className={`${PANEL} ${RULE}`} id="chat-prompt">
      <Head>&#9203; Waiting for your input <Text span ff="monospace" fz={10} fw={400} c="dimmed">{BUILD}</Text></Head>
      <Question>{parsed?.question ?? ''}</Question>
      <Options>
        {parsed?.options.map((o) => (
          // while an answer is settling, the buttons take no taps: a double tap can't press the digit again into the next prompt
          <Option key={`${id}\n${o.send}`} num={o.send} label={o.label} description={o.description} marked={sent === o.send} disabled={sending}
            onClick={() => { void tap(o); }} />
        ))}
      </Options>
      <Disclosure className="chat-prompt-term text-[11px]" ref={term} summary={<span className="inline-block pt-0.5 pb-1.5">Terminal</span>}>
        {screen === null
          ? <div className="chat-prompt-screen"><Loader size={20} /></div>
          : <div className="chat-prompt-screen" dangerouslySetInnerHTML={{ __html: screen }}></div>}
      </Disclosure>
    </div>
  );
}

/** A Desk's questions minimized or brought back by hand, by orchestrator and id, while they are there: one not here comes in
 *  full, one put off as its line. */
const folded = new Map<string, Map<string, boolean>>();
type Asked = { id: string; questions: AskQuestion[] };
/** What was written about a question and not sent, for the Desk's draft; `focus`: typing goes on there. */
type Keep = (text: string, focus?: boolean) => void;

/** Orchestrator `name`'s questions, above its composer: the ones put off (the State's headless.deferred), oldest first, then
 *  the open one (headless.pending). Put off, the open one becomes the last of the others: its panel (its key, its place) stays as it is. */
export function HeadlessQuestions({ name, pending, deferred, keep }: { name: string; pending: Asked | null; deferred: Asked[]; keep: Keep }) {
  const all = [...deferred, ...(pending ? [pending] : [])];
  const ids = all.map((q) => q.id).join(' ');
  useEffect(() => { // the folds of the ones gone
    const mine = folded.get(name);
    for (const id of mine?.keys() ?? []) if (!all.some((q) => q.id === id)) mine!.delete(id);
  }, [name, ids]);
  if (!all.length) return null;
  // One box for them all, no taller than 60% of what the screen shows: however many wait, the composer and some of the chat stay
  // in view; where even that is too much (a phone's keyboard up, a long draft), it gives way, not the composer. It scrolls from its
  // end (column-reverse: the open one is first in the DOM, last on screen), the oldest out of view first.
  return (
    <div className="flex min-h-0 flex-col-reverse overflow-y-auto max-h-[calc(var(--app-height,100dvh)*0.6)]" data-questions="">
      {[...all].reverse().map((q) => <HeadlessPrompt key={q.id} name={name} pending={q} deferred={q !== pending} behind={q !== pending && !!pending} keep={keep} />)}
    </div>
  );
}
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** What the panel has of one question: a single choice's tapped option or a multiSelect's checked ones, whether its
 *  "Type something." is open, and what is typed in it. One per question, so going back to it finds it as it was left. */
interface Draft { picked: string[]; typing: boolean; own: string }

/** A question's answer as it stands ('' = none yet): a multiSelect's checked ones in the options' order, then the typed
 *  one (as the TUI joins them); a single choice's typed one, else the tapped option. */
function answerOf(q: AskQuestion, d: Draft): string {
  const typed = d.typing ? d.own.trim() : '';
  if (!q.multiSelect) return typed || d.picked[0] || '';
  return [...q.options.map((o) => o.label).filter((l) => d.picked.includes(l)), ...(typed ? [typed] : [])].join(', ');
}

const blank = (questions: AskQuestion[]): Draft[] => questions.map(() => ({ picked: [], typing: false, own: '' }));


/**
 * One of a headless orchestrator's questions (HeadlessQuestions). The open one (the State's headless.pending: its
 * AskUserQuestion, which the bridge holds open): the questions one at a time, a tap per option, a multiSelect one as checks and
 * Next/Send, then every answer in one POST …/answer with the question's id. A stale id answers 409
 * (stale_question: answered, declined or interrupted meanwhile). The parent keys it on that id, so a
 * new question gets a fresh panel; the sent one stays disabled until the State takes it away.
 * Several questions: nothing is sent before the last one's answer, and until then each can be gone back to and
 * changed. Their steps are above the question (a radio group: each one's header, cut short where four don't fit, ✓
 * once it has an answer; the arrow keys move between them); under its options, Back from the second question on, and
 * Next (Send on the last) once it has an answer. A question keeps what it was given (its option or checks,
 * its typed answer) while another shows; one with an answer is left by Next as it is, or by a tap on another option.
 * No step past the first question without an answer, so the last one's Send has them all.
 * Under each question's options, as in Claude Code's TUI: "Type something." opens a field whose text
 * is that question's answer (a multiSelect's: with the checked ones); Enter in it is the button under
 * it, as the composer's Enter (composer-keys.ts): on a PC Next, Send only on the last question, so the
 * others still get their answers; Shift+Enter, and a phone's return key, a newline. "Chat about this" answers
 * none: it opens a field of its own under it, as Type something. does (the composer below stays locked
 * while the question is open, its draft as it is), whose message goes with the question's id and the
 * answers so far (the bridge's /send), and the bridge refuses the question with Claude Code's words for
 * it, those answers in them, so the orchestrator reads the message with them. Enter there is its Send.
 * Escape closes either field, and so does a tap on its option again (a phone has no Escape); what was
 * typed is there when it opens again.
 * Written about the question and not sent as the panel goes (answered or withdrawn meanwhile, the Desk
 * left, a send that fails after that): `keep` gets it, for the Desk's draft (ui/Pane.tsx's addToDraft).
 * The panel flashes as it comes (style.css).
 * Minimize shrinks it to one line above the composer, so the chat shows (several questions, a phone);
 * a tap on that line brings it back as it was, the answers so far in it.
 * "Answer later", in its head, puts it off (POST …/answer {defer}): its orchestrator's turn goes on without the answer, the
 * composer is free again, and the question stays as its line. The bridge does the same when news for the
 * orchestrator has waited behind a question open for a minute; this panel then stays as it is under the
 * finger (the parent keeps its key), only its head and its last options change.
 * One put off (`deferred`: the State's headless.deferred) is the same panel, as its line until tapped: its
 * answers go the same way (the bridge sends them as a message quoting the question), "Dismiss" drops it
 * unanswered after a confirm (…/answer {dismiss}: its orchestrator is told no answer comes), and it has no Chat about
 * this (the composer is free). While another question is open (`behind`) it waits as its line: the bridge would refuse
 * its answer, which Claude Code would hold behind the open one.
 */
function HeadlessPrompt({ name, pending, deferred, behind, keep }: { name: string; pending: Asked; deferred: boolean; behind: boolean; keep: Keep }) {
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>(() => blank(pending.questions));
  const [chatting, setChatting] = useState(false); // "Chat about this" is open
  const [about, setAbout] = useState(''); // and what is written about the question in it
  const ownOpt = useRef<HTMLButtonElement>(null); // the two options: the focus goes back as Escape closes their field
  const chatOpt = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null); // the panel
  // "Type something." was opened on this visit of the question: its field takes the focus. One found open on coming
  // back doesn't (a phone's keyboard would come up over the question).
  const ownFocus = useRef(false);
  const focused = useRef(false); // the focus was in the panel as the step changed
  const [sending, setSending] = useState(false);
  const busy = useRef(false); // set at once, so a second tap before the re-render sends nothing
  const unsent = useRef(''); // what the open Chat about this field has
  unsent.current = chatting ? about.trim() : '';
  const chatSent = useRef(false); // …on its way, or sent
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (!chatSent.current && unsent.current) keep(unsent.current);
    };
  }, []);
  const [small, setSmall] = useState(() => folded.get(name)?.get(pending.id) ?? deferred);
  const minimize = (on: boolean): void => {
    folded.set(name, (folded.get(name) ?? new Map()).set(pending.id, on));
    setSmall(on);
  };
  const off = useRef(deferred); // put off by now: a send's tail reads it
  off.current = deferred;
  const chatDone = useRef(false); // …and answered: sent
  // the panel waited for the question to go, which a question put off doesn't: once its message is sent, it takes taps again
  const release = (): void => {
    busy.current = false;
    setSending(false);
  };
  // Put off: its Chat about this goes (the composer is free again). What was written there and not sent goes to the composer,
  // the focus with it. A message on its way goes as any other (the bridge leaves the question as it is), and the panel stays
  // as it is until that send has settled.
  useEffect(() => {
    if (!deferred) return;
    if (chatting && !chatSent.current && about.trim()) keep(about.trim(), true);
    if (chatDone.current) release();
    setAbout('');
    setChatting(false);
  }, [deferred]);
  // Another question shows from its top, and the focus, when it was in the panel, goes to its step: what had it went
  // with the last question (its option, its field, Back on the first), is switched off (Next without an answer) or is
  // under the options, out of view now. A keyboard goes on from there: the arrow keys to another step, Tab to the options.
  useLayoutEffect(() => {
    const p = box.current;
    if (!p) return;
    p.scrollTop = 0;
    if (focused.current) p.querySelector<HTMLElement>('[role=radiogroup] input:checked')?.focus({ preventScroll: true });
    focused.current = false;
  }, [step]);
  const q = pending.questions[step];
  if (!q) return null;
  const d = drafts[step];
  const count = pending.questions.length;
  const last = step + 1 === count;
  const n = q.options.length;
  const answers = pending.questions.map((x, i) => answerOf(x, drafts[i]));
  const unanswered = answers.findIndex((a) => !a); // the first question without an answer: no step past it
  const reach = unanswered < 0 ? count - 1 : unanswered;
  /** The answers `all` has, by question: every one at the last question's Send, those so far for Chat about this. */
  const given = (all: Draft[]): Record<string, string> => Object.fromEntries(
    pending.questions.map((x, i) => [x.question, answerOf(x, all[i])]).filter(([, a]) => a));
  /** The drafts with this question's changed. */
  const edit = (patch: Partial<Draft>): Draft[] => drafts.map((x, i) => (i === step ? { ...x, ...patch } : x));

  function go(to: number): void {
    ownFocus.current = false;
    focused.current = !!box.current?.contains(document.activeElement);
    setStep(to);
  }

  const failed = (err: unknown, what: string): void => {
    const stale = (err as { code?: string }).code === 'stale_question';
    showToast(stale ? 'Question changed' : `${what} failed`, stale ? 'It was answered or withdrawn before yours arrived.' : (err as Error).message);
  };

  // the answers, or (one put off) its dismissal; sent, the panel waits (disabled) for the State to take the question away.
  // `tap`: the answer is a tap that was all of it (one question, a single choice), which has no Send to try again with
  async function submit(body: Record<string, unknown>, what = 'Answer', tap = false): Promise<void> {
    busy.current = true;
    setSending(true);
    try {
      await orchestratorPost(name, 'answer', { id: pending.id, ...body });
    } catch (err) {
      busy.current = false;
      setSending(false);
      if ((err as { code?: string }).code === 'stale_question') { // gone; any other refusal (one put off behind an open question, say) keeps the answers, to send again
        setStep(0);
        setDrafts(blank(pending.questions));
      } else if (tap) {
        // not sent: its option shows as not chosen again, for another tap (what its Type something. holds stays)
        setDrafts((now) => now.map((x) => ({ ...x, picked: [] })));
      }
      failed(err, what);
    }
  }

  // Dismiss, after a confirm: it can't be taken back, and it stands where Chat about this stood until the bridge put the question off
  async function dismiss(): Promise<void> {
    if (busy.current) return;
    if (await confirmModal('Dismiss this question?', 'It goes unanswered, and the orchestrator is told no answer will come.', 'Dismiss', true)) void submit({ dismiss: true }, 'Dismiss');
  }

  // Answer later: put off, it stays as its line (the State's deferred), the answers so far in it
  async function later(): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    try {
      await orchestratorPost(name, 'answer', { id: pending.id, defer: true });
      minimize(true);
    } catch (err) {
      failed(err, 'Answer later');
    }
    busy.current = false;
    setSending(false);
  }

  /** On from this question, `all` having its answer: the next one, or from the last every answer in one POST. */
  function advance(all: Draft[]): void {
    if (busy.current) return;
    setDrafts(all);
    if (last) void submit({ answers: given(all) }, 'Answer', count === 1 && !q.multiSelect && !all[step].typing);
    else go(step + 1);
  }

  // Chat about this: the message, naming the question; sent, the panel waits (disabled) for the State to take the question away
  async function sendChat(): Promise<void> {
    const text = about.trim();
    if (!text || busy.current) return;
    busy.current = chatSent.current = true;
    setSending(true);
    const soFar = given(drafts);
    try {
      await orchestratorPost(name, 'send', { text, question: pending.id, ...(Object.keys(soFar).length ? { answers: soFar } : {}) });
      chatDone.current = true;
      if (off.current) release();
    } catch (err) {
      busy.current = chatSent.current = false;
      setSending(false);
      if (gone.current || off.current) keep(text); // the question (or the Desk) went meanwhile, or was put off: no field left to keep it
      showToast('Send failed', (err as Error).message);
    }
  }

  const next = (): void => { if (answers[step] && !sending) advance(drafts); }; // Next, or Send on the last
  const typed = d.typing && !!d.own.trim();
  // Next shows where it has something to do: a multiSelect's checks and a typed answer wait for it; among several
  // questions it also leaves an answered one as it is (a single question's tapped option is sent by the tap)
  const nextOn = q.multiSelect || d.typing || (count > 1 && !!answers[step]);
  // the open question's ids are its own: one put off is found by data-deferred (several may show)
  const id = (s: string): string | undefined => (deferred ? undefined : s);
  const root = { id: id('headless-prompt'), 'data-deferred': deferred ? pending.id : undefined };
  const panel = `${PANEL} ${deferred ? 'border-t border-(--color-border)' : RULE}`;
  // the same element either way: expanding doesn't flash it again
  if (small || behind) return (
    <div ref={box} className={`${panel} py-0`} {...root} data-minimized="">
      <UnstyledButton id={id('headless-prompt-expand')} data-action="question-expand" disabled={behind}
        className="flex min-h-11 w-full items-center gap-2 text-left" onClick={() => minimize(false)}>
        <Text span fz={13} fw={650} c={deferred ? 'dimmed' : 'blocked'} className="min-w-0 flex-1 truncate">
          &#9203; {deferred ? `Later: ${oneLine(pending.questions[0].question)}${count > 1 ? ` (+${count - 1})` : ''}` : `${count > 1 ? `Questions (${count})` : 'Question'} — tap to answer`}
        </Text>
        {!behind && <Text span fz={12} c="dimmed" aria-hidden>&#9650;</Text>}
      </UnstyledButton>
    </div>
  );
  return (
    <div ref={box} className={panel} {...root}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1"><Head>&#9203; {deferred ? 'Later · ' : ''}{q.header || 'Question'}{count > 1 ? ` (${step + 1}/${count})` : ''}</Head></div>
        {/* in its head, not under its options: there a phone's panel (it scrolls) would hide it */}
        {!deferred && (
          <Button id="headless-prompt-later" {...HEAD_BUTTON} disabled={sending} title="It waits here; the orchestrator goes on without it"
            onClick={() => { void later(); }}>Answer later</Button>
        )}
        <Button id={id('headless-prompt-minimize')} data-action="question-minimize" {...HEAD_BUTTON} onClick={() => minimize(true)}>Minimize &#9660;</Button>
      </div>
      {count > 1 && (
        <SegmentedControl id={id('headless-prompt-steps')} data-action="question-steps" aria-label="Questions" fullWidth size="xs" mb={8} disabled={sending} classNames={STEPS}
          value={String(step)} onChange={(to) => go(Number(to))}
          data={pending.questions.map((x, i) => ({ value: String(i), disabled: i > reach, label: (
            <span className="line-clamp-2 wrap-anywhere" title={x.header} data-answered={answers[i] ? '' : undefined}>
              {answers[i] ? <><span aria-hidden>&#10003; </span><span className="sr-only">answered: </span></> : null}{x.header || i + 1}
            </span>
          ) }))} />
      )}
      <Question>{q.question}</Question>
      <Options>
        {q.options.map((o, i) => {
          // the answer it has: a multiSelect's checked one, a single choice's tapped one (unless a typed one stands in for it).
          // One without a label would be no answer: it is off.
          const on = d.picked.includes(o.label) && (q.multiSelect || !typed);
          return (
            <Option key={o.label} num={on ? '✓' : q.multiSelect ? '' : String(i + 1)} label={o.label} description={o.description}
              marked={on} pressed={on} disabled={sending || !o.label}
              onClick={() => {
                if (q.multiSelect) setDrafts(edit({ picked: on ? d.picked.filter((l) => l !== o.label) : [...d.picked, o.label] }));
                else advance(edit({ picked: [o.label], typing: false }));
              }} />
          );
        })}
        <Option ref={ownOpt} id={id('headless-prompt-own')} data-action="question-own" extra num={q.multiSelect ? (d.typing ? '✓' : '') : String(n + 1)} label={q.multiSelect ? 'Type something' : 'Type something.'}
          description="" marked={q.multiSelect && d.typing} pressed={d.typing} disabled={sending}
          onClick={() => { ownFocus.current = !d.typing; setDrafts(edit({ typing: !d.typing })); }} />
        {d.typing && (
          <OwnField key={step} autoFocus={ownFocus.current} id={id('headless-prompt-text')} aria-label={`Your answer to: ${q.question}`} placeholder="Your answer"
            value={d.own} onChange={(e) => setDrafts(edit({ own: e.currentTarget.value }))} enter={next}
            cancel={() => { setDrafts(edit({ typing: false })); ownOpt.current?.focus(); }} />
        )}
      </Options>
      {(step > 0 || nextOn) && (
        <div className="mt-0.5 flex gap-1.5">
          {step > 0 && <Button id={id('headless-prompt-back')} data-action="question-back" variant="default" disabled={sending} onClick={() => go(step - 1)}>&larr; Back</Button>}
          {nextOn && (
            <Button id={id('headless-prompt-next')} data-action="question-next" className="min-w-0 flex-1" disabled={!answers[step] || sending} onClick={next}>
              {last ? 'Send' : 'Next'}
            </Button>
          )}
        </div>
      )}
      {/* not an answer: set apart from them, as the TUI rules it off; its field and Send in one row, as the composer's */}
      <div className="mt-3 flex flex-col gap-1.5">
        {deferred ? (
          <Option extra data-action="question-dismiss" num="✕" label="Dismiss" description="No answer needed any more: the orchestrator is told"
            marked={false} disabled={sending} onClick={() => { void dismiss(); }} />
        ) : (<>
          <Option ref={chatOpt} id="headless-prompt-chat" extra num={String(n + 2)} label="Chat about this" description="Write about it below instead of answering"
            marked={false} pressed={chatting} disabled={sending} onClick={() => setChatting(!chatting)} />
          {chatting && (
            <div className="flex items-end gap-1.5">
              <OwnField id="headless-prompt-chat-text" className="min-w-0 flex-1" aria-label={`About: ${q.question}`} placeholder="Write about the question…"
                disabled={sending} value={about} onChange={(e) => setAbout(e.currentTarget.value)}
                enter={() => { void sendChat(); }} cancel={() => { setChatting(false); chatOpt.current?.focus(); }} />
              <Button id="headless-prompt-chat-send" miw={64} px={12} fz={13} disabled={!about.trim() || sending} onClick={() => { void sendChat(); }}>Send</Button>
            </div>
          )}
        </>)}
      </div>
    </div>
  );
}

/** The field an option opens under it (Type something., Chat about this), focused as it comes. Enter in it is the button
 *  beside or under it (`enter`), as the composer's Enter (composer-keys.ts): on a PC only, never an IME's, once per held
 *  key; Escape closes it (`cancel`), never the one that cancels an IME's conversion. While it is typed in, all of it is
 *  in view in its panel (PANEL scrolls), the panel's padding around it: as it opens (the browser's focus shows only the
 *  caret's line) and as the panel's room changes (a phone's keyboard coming up shrinks it). */
function OwnField({ enter, cancel, ...rest }: { enter: () => void; cancel: () => void } & TextareaProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = field.current!;
    const show = (): void => { if (document.activeElement === t) t.scrollIntoView({ block: 'nearest' }); };
    show();
    const resized = new ResizeObserver(show);
    resized.observe(t.closest('.chat-prompt')!);
    return () => resized.disconnect();
  }, []);
  return (
    <Textarea ref={field} autoFocus rows={3} classNames={{ input: 'scroll-my-2.5' }} {...rest}
      onKeyDown={(e) => {
        const key = e.nativeEvent;
        if (key.key === 'Escape' && !key.isComposing) { e.preventDefault(); cancel(); return; }
        if (!enterSends(key, matchMedia(DESKTOP_QUERY).matches)) return;
        e.preventDefault();
        if (!key.repeat) enter(); // a held Enter: one question, not the next ones too
      }} />
  );
}

// ── The panels' parts ─────────────────────────────────────────────────────────

// A question's steps, when their headers don't fit the row side by side (four of twelve full-width characters on a phone):
// each step keeps its share of the row (none pushed out of it: Mantine's keep their label's width), its header on two
// lines at most, then cut short (line-clamp-2 on the label's text); the labels fill their step, so the one on show is
// marked as tall as a two-line neighbour. The header on show is in full in the line above, a cut one's in its title.
const STEPS = { control: 'min-w-0', label: 'flex h-full items-center justify-center whitespace-normal py-1.5', innerLabel: 'min-w-0' };


// below the chat, an orange rule on top; past 40% of what the screen shows (the keyboard's room left out:
// --app-height) it scrolls on its own, so some of the chat stays in view
const PANEL = 'chat-prompt shrink-0 max-h-[calc(var(--app-height,100dvh)*0.4)] overflow-y-auto bg-(--color-surface) px-3 py-2.5 lg:px-(--wide-gutter)';
const RULE = 'border-t-2 border-(--color-blocked)'; // a question put off has a plain one
// a headless question's head: Answer later, Minimize
const HEAD_BUTTON = { variant: 'default', size: 'compact-xs', radius: 'xl', fz: 12, fw: 600, c: 'dimmed', className: 'shrink-0 bg-transparent hover:bg-(--color-surface-2)' } as const;

const Head = ({ children }: { children: ReactNode }) => <Text className="chat-prompt-head" fz={12} fw={650} c="blocked" mb={8}>{children}</Text>;
// the question (none: no line)
const Question = ({ children }: { children: string }) => (
  <Text className="chat-prompt-q whitespace-pre-wrap wrap-anywhere empty:hidden" fz={14} lh={1.4} mb={8}>{children}</Text>
);
const Options = ({ children }: { children: ReactNode }) => <div className="flex flex-col gap-1.5 not-empty:mb-2">{children}</div>;

/** An answer: its number (or a multiSelect's ✓) on orange, its label, its description under it smaller and dimmer.
 *  `marked`: the one tapped, or a multiSelect's checked one. `extra`: not one of the question's own
 *  (a headless question's Type something. and Chat about this: `ask-extra`). */
function Option({ ref, id, extra, num, label, description, marked, pressed, disabled, onClick, ...hook }:
  { ref?: Ref<HTMLButtonElement>; id?: string; extra?: boolean; num: string; label: string; description: string; marked: boolean; pressed?: boolean; disabled: boolean; onClick: () => void; 'data-action'?: string }) {
  return (
    <UnstyledButton ref={ref} id={id} disabled={disabled} aria-pressed={pressed} onClick={onClick} {...hook}
      className={`ask-opt${extra ? ' ask-extra' : ''}${marked ? ' ask-opt-sent' : ''} flex min-h-11 items-baseline gap-2 rounded-lg border bg-(--color-surface-2) px-3 py-2.5 text-left text-[14px] text-(--color-text) enabled:hover:bg-(--color-border) active:bg-(--color-border) disabled:opacity-55 ${marked ? 'border-(--color-done) opacity-60' : 'border-(--color-border)'}`}>
      <span className="ask-opt-num bg-(--color-blocked) text-white">{num}</span>
      <span className="ask-opt-text flex min-w-0 flex-col gap-0.5 wrap-anywhere">
        <span className="ask-opt-label">{label}</span>
        {description ? <span className="ask-opt-desc text-[12px] leading-[1.4]">{description}</span> : null}
      </span>
    </UnstyledButton>
  );
}
