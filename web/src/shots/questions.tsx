/** A worker's questions in the Desk's chat (its card), the Desk's own question panel, a pane's answer panel. */

import { HeadlessQuestions, PromptPanel } from '../questions/PromptPanel.tsx';
import { parsePrompt, promptIdentity, stripAnsi } from '../questions/prompt.ts';
import { ansiToHtml } from '../shared/ansi.ts';
import { apiGet } from '../shared/api.ts';
import type { TimelineItem } from '../transcript.ts';
import type { AppState, ReadResponse } from '../types.ts';
import { $, blur, Chat, desk, deskChat, noop, permission, type Shot, shown, tap, until, withDesk } from './kit.tsx';

/** the most a question's steps get: AskUserQuestion's four questions, each header at its twelve characters, full-width */
const LONG = [
  'マージする順番を決めたい',
  'マージの前に通すチェック',
  'デプロイを行うタイミング',
  'リリースノートに書く内容',
];
const choice = (question: string, header: string, a: string, b: string, multiSelect = false) => ({
  question,
  header,
  multiSelect,
  options: [
    { label: a, description: '' },
    { label: b, description: '' },
  ],
});
const long = (s: AppState): AppState =>
  withDesk(s, 'work', (o) => ({
    ...o,
    headless: {
      ...o.headless,
      pending: {
        id: 'q2',
        questions: [
          choice('どの PR を先にマージしますか?', LONG[0], '#112', 'PR3'),
          choice('マージの前に何を通しますか?', LONG[1], 'CI', 'スクリーンショット', true),
          choice('いつデプロイしますか?', LONG[2], 'すぐに', 'あとで'),
          choice('リリースノートに何を書きますか?', LONG[3], '変更点のみ', '背景も'),
        ],
      },
    },
  }));
/** a use of a tool as the bridge asks about it (internal/app's permissionQuestion) */
const RUN = {
  id: 'q3',
  permission: true,
  questions: [
    choice(
      'cd fits↵\npython3 fit.py --data samples.csv\n\n↳ {\n  "timeout": 600\n}',
      'mcp__lab__run',
      'Run it',
      "Don't run it",
    ),
  ],
};
/** the fixture's p1 (review) on a question, its card under review's notice in personal's chat; and that notice */
const CHAT_ASKED = '[data-chat-prompt="review"]';
const blockedNotice = (items: TimelineItem[]): TimelineItem[] =>
  items.filter((it) => it.kind === 'user' && it.text === '[yoicks] review: working → blocked');
/** `text` typed into the field `sel`, as a keyboard does (React's onChange hears it) */
function typeIn(sel: string, text: string): void {
  const t = $<HTMLTextAreaElement>(sel)!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, text);
  t.dispatchEvent(new Event('input', { bubbles: true }));
}
const frame = (): Promise<unknown> => new Promise((r) => requestAnimationFrame(r));
/** review's card (CHAT_ASKED) opened, and taken on to its question `step` (3: its review), each on the way answered: Tests
 *  Yes; Checks Types and Screens ticked, something typed; Comment's Inline picked, its preview shown, notes on it */
async function answer(step: number): Promise<void> {
  const at = (n: number) =>
    until(() => $(`${CHAT_ASKED} [data-card-steps] input[value="${n}"]:checked`), `its step ${n}`);
  const opt = async (i: number) => {
    (await shown(`${CHAT_ASKED} .ask-opt`)).parentElement!.querySelectorAll<HTMLElement>('.ask-opt')[i].click();
    await frame();
  };
  await tap(`${CHAT_ASKED} [data-action=question-open]`, `${CHAT_ASKED} [data-card-steps]`);
  blur();
  if (step < 1) return;
  await opt(0);
  await at(1);
  await opt(0);
  await opt(1);
  await tap(`${CHAT_ASKED} [data-action=question-own]`, `${CHAT_ASKED} textarea`);
  typeIn(`${CHAT_ASKED} textarea`, 'And the empty list');
  blur();
  if (step < 2) return;
  $(`${CHAT_ASKED} [data-action=question-next]`)!.click();
  await at(2);
  await opt(1);
  await shown(`${CHAT_ASKED} [data-preview]`);
  typeIn(`${CHAT_ASKED} textarea`, 'Only the findings');
  blur();
  if (step < 3) return;
  $(`${CHAT_ASKED} [data-action=question-next]`)!.click();
  await shown(`${CHAT_ASKED} [data-review]`);
}
/** a Desk's question panel shows the question with this header */
const asks = (header: string): boolean => !!$('#headless-prompt .chat-prompt-head')?.textContent?.includes(header);

export const questionsShots: Shot[] = [
  // a worker waiting on the user, under its notice in the Desk's chat (the fixture's review, p1, on its three questions): its
  // card, closed (who, how many, the first one, Answer…); open, on its first question; on its second, a multiSelect, two
  // ticked and something typed; on its third, a preview and notes; its review; Chat about this open
  {
    name: 'chat-worker-ask',
    sizes: ['phone', 'pc'],
    draw: () => deskChat('hl:personal', blockedNotice),
    act: () => shown(`${CHAT_ASKED} [data-action=question-open]`),
  },
  {
    name: 'chat-worker-ask-open',
    sizes: ['phone', 'pc'],
    draw: () => deskChat('hl:personal', blockedNotice),
    act: () => answer(0),
  },
  // its row's Answer… took the user there (nav.ts's answerAgent): opened at the chat's top and marked a moment (its outline)
  {
    name: 'chat-worker-ask-highlight',
    draw: () => deskChat('hl:personal', blockedNotice),
    act: async () => {
      (await shown(CHAT_ASKED)).dispatchEvent(new Event('answer'));
      await shown(`${CHAT_ASKED}[data-highlight] [data-card-head]`);
    },
  },
  { name: 'chat-worker-ask-multi', draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(1) },
  { name: 'chat-worker-ask-preview', draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(2) },
  { name: 'chat-worker-ask-review', draw: () => deskChat('hl:personal', blockedNotice), act: () => answer(3) },
  {
    name: 'chat-worker-ask-chat',
    draw: () => deskChat('hl:personal', blockedNotice),
    act: async () => {
      await answer(0);
      await tap(`${CHAT_ASKED} [data-action=question-chat]`, `${CHAT_ASKED} textarea`);
      typeIn(`${CHAT_ASKED} textarea`, 'The Go tests need the fake herdr built first: run them after #110 merges.');
      blur();
    },
  },
  // the same open in a chat shorter than it, scrolled down past its top: its head stuck to the chat's top, its foot to its bottom
  {
    name: 'chat-worker-ask-scrolled',
    height: 420,
    draw: () => deskChat('hl:personal', blockedNotice),
    act: async () => {
      await answer(1);
      const log = $('[data-chat]')!;
      log.scrollTop += $(CHAT_ASKED)!.getBoundingClientRect().top - log.getBoundingClientRect().top + 40; // its top 40px above the chat's
      await frame();
    },
  },
  // a permission read off its screen (flaky-test, p2, blocked on its command): always open, every answer; its No's field
  {
    name: 'chat-worker-ask-command',
    state: permission,
    draw: () => (
      <Chat
        desk
        items={[{ kind: 'user', text: '[yoicks] flaky-test: working → blocked', sidechain: false, ts: null }]}
      />
    ),
    act: async () => {
      await tap('[data-chat-prompt="flaky-test"] [data-answer="3"]', '[data-chat-prompt="flaky-test"] textarea');
      typeIn(
        '[data-chat-prompt="flaky-test"] textarea',
        'Build only the English pages first: pnpm --dir site build:en',
      );
      blur();
    },
  },

  // a Desk's question (work's: three of them), above its composer
  {
    name: 'question',
    sizes: ['phone', 'pc'],
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: () => shown('.ask-opt'),
  },
  // a use of one of the Desk's own tools (desk.json's tools), to allow or not: no Answer later
  {
    name: 'question-permission',
    draw: () => <HeadlessQuestions name="work" pending={RUN} deferred={[]} keep={noop} />,
    act: () => shown('.ask-opt'),
  },
  // its second, the first answered (its first option tapped)
  {
    name: 'question-step',
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => {
      (await shown('#headless-prompt .ask-opt')).click();
      await until(() => asks('Checks'), 'its second question');
    },
  },
  // and back on the first, its answer as it was given
  {
    name: 'question-back',
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => {
      (await shown('#headless-prompt .ask-opt')).click();
      await until(() => asks('Checks'), 'its second question');
      (await shown('#headless-prompt-back')).click();
      await until(
        () => asks('Order') && $('#headless-prompt .ask-opt[aria-pressed=true]'),
        'its first question, answered',
      );
    },
  },
  // its Chat about this open: the field of its own under it
  {
    name: 'question-chat',
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => {
      await tap('#headless-prompt-chat', '#headless-prompt-chat-text');
      blur();
    },
  },
  // the most its steps get, on the second question, also at 320px: every step in the row, the header on show in full
  {
    name: 'question-long',
    sizes: ['phone', 'narrow-phone'],
    state: long,
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: async () => {
      (await shown('#headless-prompt .ask-opt')).click();
      await until(() => asks(LONG[1]), 'its second question');
    },
  },
  {
    name: 'question-minimized',
    draw: () => <HeadlessQuestions name="work" pending={desk('work').headless.pending} deferred={[]} keep={noop} />,
    act: () => tap('#headless-prompt-minimize', '#headless-prompt[data-minimized]'),
  },
  // put off (Answer later): a line above the composer
  {
    name: 'question-later',
    draw: () => (
      <HeadlessQuestions name="work" pending={null} deferred={[desk('work').headless.pending!]} keep={noop} />
    ),
    act: () => shown('[data-deferred][data-minimized]'),
  },
  // …and tapped: the same panel, its answers going as a message, Dismiss in place of Chat about this and Answer later
  {
    name: 'question-later-open',
    draw: () => (
      <HeadlessQuestions name="work" pending={null} deferred={[desk('work').headless.pending!]} keep={noop} />
    ),
    act: () => tap('[data-deferred] [data-action=question-expand]', '[data-deferred] .ask-opt'),
  },
  // a pane's answer panel: the menu read off its screen (p1's), the screen under it
  {
    name: 'pane-prompt',
    draw: async () => {
      const ansi = (await apiGet<ReadResponse>('/api/panes/p1/read?format=ansi')).ansi ?? '';
      const text = stripAnsi(ansi);
      return (
        <PromptPanel
          paneId="p1"
          prompt={{ parsed: parsePrompt(text), id: promptIdentity(text), screen: ansiToHtml(ansi) }}
          view={{ answered: noop, reread: async () => {}, setMode: noop }}
        />
      );
    },
    act: () => shown('#chat-prompt .ask-opt'),
  },
];
