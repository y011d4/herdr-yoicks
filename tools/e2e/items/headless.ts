import fs from 'node:fs';
import path from 'node:path';
import { mobile, type Req } from '../cdp.ts';
import { api, type Ctx, result } from '../fixtures.ts';
import { cjkDrawn } from '../fonts.ts';
import { save } from '../herdr.ts';
import { deskDir, previewCtl } from '../preview.ts';
import { BASE, DESKS_BTN, DRAWER_LIST, loadApp } from '../probes.ts';
import { enc, env, js, ms, sleep, waitFn } from '../util.ts';

export const hlView = async (c: Ctx, name: string): Promise<any> =>
  (await api(c, 'GET', '/api/state')).orchestrators.find((o: any) => o.name === name);
export const hlStatus = async (c: Ctx, name: string): Promise<string | undefined> =>
  (await hlView(c, name))?.headless?.status;
export const hlTranscript = (c: Ctx, name: string): Promise<any> =>
  api(c, 'GET', `/api/panes/${enc(`hl:${name}`)}/transcript`);
export const CHAT = `(document.getElementById('chat-log')?.textContent ?? '')`;

/** Where its transcript ends now, for hlItemsSince: the bridge serves only the tail (300 items) whole. */
export async function hlMark(c: Ctx, name: string): Promise<{ session?: string; cursor: number }> {
  const t = await hlTranscript(c, name);
  return { session: t.available ? t.sessionId : undefined, cursor: t.cursor ?? 0 };
}

/** Its transcript's items past `mark` (all of the tail when its session changed or had none yet). */
export async function hlItemsSince(c: Ctx, name: string, mark: { session?: string; cursor: number }): Promise<any[]> {
  const q = mark.session ? `?session=${enc(mark.session)}&after=${mark.cursor}` : '';
  return (await api(c, 'GET', `/api/panes/${enc(`hl:${name}`)}/transcript${q}`)).items ?? [];
}

export const H_HINT =
  'preview start --fake-claude DIR/claude (go build -o DIR/claude ./tools/fakeclaude), with $E2E_ROOT/.envrc for wc-h2';

/** `name` runs (started when it isn't), recorded so that the run's teardown stops it. */
export async function hlUp(c: Ctx, name: string): Promise<void> {
  const o = await hlView(c, name);
  if (!o) throw env(`no ${name} on this preview: ${H_HINT}`);
  c.rec.names[name] = `hl:${name}`;
  save(c.rec);
  if (!o.paneId) await api(c, 'POST', `/api/orchestrators/${name}/start`);
  if ((await waitFn(async () => ['idle', 'done'].includes((await hlStatus(c, name)) ?? ''), 30_000, 200)).timeout)
    throw env(`${name} not running`);
}

/** Its running Desk on screen, its chat loaded (a baseline taken now is the transcript's). */
export async function hlDesk(c: Ctx, name: string): Promise<void> {
  await hlUp(c, name);
  await c.pg.goto(`#/desk/${name}`);
  if (
    (
      await c.pg.until(
        `document.getElementById('chat-log')?.children.length > 0 && !!document.getElementById('pane-input')`,
        5000,
      )
    ).timeout
  )
    throw env(`${name}'s running Desk not shown`);
}

/** Types `text` into the Desk's composer and taps Send. */
export async function compose(c: Ctx, text: string): Promise<number> {
  await c.pg.ev(
    `(() => { const t = document.getElementById('pane-input'); t.value = ${js(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  return c.pg.tapEl(`document.getElementById('btn-send-enter')`);
}

/** H1: its stopped Desk's Start runs it. A fresh session first (Clear, then Stop): each run's alerts go out again. */
export async function h1(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  await api(c, 'POST', '/api/orchestrators/wc-h1/clear');
  await api(c, 'POST', '/api/orchestrators/wc-h1/stop');
  await pg.goto('#/desk/wc-h1');
  const stopped = await pg.until(`!!document.querySelector('#screen-desk-stopped #btn-desk-start')`, 3000);
  const t0 = await pg.tapEl(`document.getElementById('btn-desk-start')`);
  const idle = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'idle', 5000, 100);
  const desk = await pg.until(`!!document.getElementById('chat-log') && ${CHAT} === 'No messages yet.'`, 3000);
  result(
    c,
    !stopped.timeout && !idle.timeout && !desk.timeout,
    'H1',
    `stopped=${ms(stopped)},idle=${idle.timeout ? 'timeout' : `${Date.now() - t0}ms`},desk=${ms(desk)}`,
    "wc-h1's stopped Desk: Start -> idle within 5s (/api/state), then its running Desk with an empty chat (a fresh session)",
  );
}

/** H6: the version it runs isn't a supported one (internal/app/claude-versions.txt): a warning line, which offers nothing to do. */
export async function h6(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const row = `document.querySelector('.desk-warning[data-kind="version"]')`;
  const r = await pg.until(`${row}?.textContent.includes('0.0.0-e2e') && !${row}.querySelector('button')`, 3000);
  result(
    c,
    !r.timeout,
    'H6',
    `warning=${ms(r)}`,
    "Claude Code 0.0.0-e2e: a version warning line on wc-h1's Desk within 3s, with no button",
  );
}

/** H2: a message from the Desk: working, then done (finishing on another screen), its reply in the chat; seen there, idle. */
export async function h2(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const n0 = await pg.ev(`document.querySelectorAll('#chat-log .chat-assistant').length`);
  await compose(c, 'slow 3');
  const working = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'working', 3000, 100);
  await pg.goto(BASE); // finishing while another screen is shown
  const done = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'done', 10_000, 200);
  await pg.goto('#/desk/wc-h1');
  const reply = await pg.until(
    `document.querySelectorAll('#chat-log .chat-assistant').length > ${n0} && ${CHAT}.includes('echo: slow 3')`,
    5000,
  );
  // its dot on the rail of its drawer of Desks, opened once the reply is in
  if (!reply.timeout && !(await pg.until(`!!${DESKS_BTN}`, 3000)).timeout) await pg.tapEl(DESKS_BTN);
  const dot = `document.querySelector('[data-desk-drawer] #desk-rail a[data-desk="wc-h1"] .status-dot')?.dataset.status`;
  const seen = await pg.until(`${dot} === 'idle'`, 3000);
  const api0 = await hlStatus(c, 'wc-h1');
  result(
    c,
    !working.timeout && !done.timeout && !reply.timeout && !seen.timeout && api0 === 'done',
    'H2',
    `working=${ms(working)},done=${ms(done)},reply=${ms(reply)},dot=${seen.v ? 'idle' : await pg.ev(dot)},api=${api0}`,
    "Send 'slow 3' on wc-h1's Desk: working within 3s, done within 10s (on #/desk/wc-o2); back on its Desk the reply, and its dot on the rail of its drawer of Desks idle (seen) while /api/state still says done",
  );
  await pg.goto(BASE);
}

/** H3: its question in the answer panel: a tap answers it (the fake's tool_result has the answer); the old id is 409. */
export async function h3(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const mark = await hlMark(c, 'wc-h1'); // a resumed session may hold an earlier answer: one past here
  await compose(c, 'ask');
  const panel = await pg.until(
    `[...document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')].map((b) => b.textContent).join('|') === '1applered|2cherry'`,
    5000,
  );
  const id = (await hlView(c, 'wc-h1'))?.headless?.pending?.id;
  await pg.tapEl(`document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')[1]`);
  const answered = await waitFn(
    async () =>
      (await hlItemsSince(c, 'wc-h1', mark)).some(
        (i: any) => i.kind === 'tool_result' && i.text.includes('"Which fruit?":"cherry"'),
      ),
    5000,
    200,
  );
  const gone = await pg.until(`!document.getElementById('headless-prompt')`, 3000);
  let stale = 0;
  await api(c, 'POST', '/api/orchestrators/wc-h1/answer', {
    id: id ?? 'none',
    answers: { 'Which fruit?': 'apple' },
  }).catch((e) => {
    stale = /: 409 /.test(e.message) ? 409 : -1;
  });
  result(
    c,
    !panel.timeout && !answered.timeout && !gone.timeout && stale === 409,
    'H3',
    `panel=${ms(panel)},answer=${ms(answered)},gone=${ms(gone)},oldId=${stale}`,
    '\'ask\': the panel shows apple/cherry within 5s; tapping cherry puts {"Which fruit?":"cherry"} in the fake\'s tool_result within 5s and the panel goes; the old id answers 409',
  );
}

/** H10: Chat about this has a field of its own in the question's panel. A draft typed in the composer before the
 *  question came stays in it, locked, while the message about the question is written and sent from that field (its
 *  Send in view with it), and is there to go on with once the question is gone. */
export async function h10(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const INPUT = `document.getElementById('pane-input')`,
    FIELD = `document.getElementById('headless-prompt-chat-text')`;
  const SEND = `document.getElementById('headless-prompt-chat-send')`;
  // as typing does (the panel's field is React's: the native setter, so it sees the change)
  const type = (el: string, text: string) =>
    pg.ev(`(() => { const t = ${el}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${js(text)});
    t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const draft = `wc-h10 draft ${Date.now() % 100000}`,
    about = `why cherry ${Date.now() % 100000}`;
  await type(INPUT, draft); // typed, not sent
  await api(c, 'POST', '/api/orchestrators/wc-h1/send', { text: 'ask' }); // its question comes meanwhile (sent from elsewhere)
  const panel = await pg.until(`!!document.getElementById('headless-prompt-chat') && ${INPUT}.disabled`, 5000);
  await pg.tapEl(`document.getElementById('headless-prompt-chat')`);
  const field = await pg.until(`document.activeElement === ${FIELD} && !!${FIELD}?.closest('#headless-prompt')`, 3000);
  await type(FIELD, about);
  // the field and its Send, wholly inside the panel's box (it scrolls)
  const IN_VIEW = `(() => { const p = document.getElementById('headless-prompt').getBoundingClientRect(), f = ${FIELD}.getBoundingClientRect(), s = ${SEND}.getBoundingClientRect();
    return f.top >= p.top - 1 && f.bottom <= p.bottom + 1 && s.top >= p.top - 1 && s.bottom <= p.bottom + 1; })()`;
  const inView = await pg.ev(IN_VIEW);
  // the keyboard up: less room, the panel shrinks with it
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 390, height: 400, deviceScaleFactor: 3, mobile: true });
  const small = await pg.until(`document.getElementById('headless-prompt').clientHeight <= 161 && ${IN_VIEW}`, 3000);
  await mobile(pg, true);
  const during = await pg.ev(`${INPUT}.value`);
  await pg.tapEl(SEND);
  const read = await pg.until(`${CHAT}.includes(${js(`echo: ${about}`)})`, 8000);
  const gone = await pg.until(`!document.getElementById('headless-prompt') && !${INPUT}.disabled`, 5000);
  const after = await pg.ev(`${INPUT}.value`);
  await type(INPUT, ''); // no draft left behind
  result(
    c,
    !panel.timeout &&
      !field.timeout &&
      inView &&
      !small.timeout &&
      during === draft &&
      !read.timeout &&
      !gone.timeout &&
      after === draft,
    'H10',
    `panel=${ms(panel)},field=${ms(field)},inView=${inView},at400=${ms(small)},during=${during === draft ? 'kept' : js(during)},read=${ms(read)},gone=${ms(gone)},after=${after === draft ? 'kept' : js(after)}`,
    "a draft in wc-h1's composer, then 'ask' (sent by the API): Chat about this opens a focused field in the panel within 3s, it and its Send in view, also at 390x400 (the keyboard up) within 3s; the composer keeps the draft, locked; the message sent from the field is echoed within 8s, the panel goes, and the composer has the draft, unlocked",
  );
}

/** H13: several questions ('ask 3': Fruit, Size, and Toppings, a multiSelect): an earlier one is gone back to and
 *  changed before anything is sent. Back shows the first as it was answered, and another option replaces it; the
 *  steps mark the answered ones and take a keyboard's ←; the last one's Send has the changed answer.
 *  H13.long: the steps' row with the most it gets, four questions with headers of twelve full-width characters. */
export async function h13(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const mark = await hlMark(c, 'wc-h1');
  await compose(c, 'ask 3');
  const OPT = (i: number) => `document.querySelectorAll('#headless-prompt .ask-opt:not(.ask-extra)')[${i}]`;
  const ON = (i: number) => `${OPT(i)}?.getAttribute('aria-pressed') === 'true'`;
  const Q = `document.querySelector('#headless-prompt .chat-prompt-q')?.textContent`;
  const STEP = `document.querySelector('#headless-prompt-steps input:checked')`;
  // per step: > the one shown, + answered, x not to be gone to
  const STEPS = `[...document.querySelectorAll('#headless-prompt-steps input')].map((s) => (s.checked ? '>' : '') + (s.labels[0].querySelector('[data-answered]') ? '+' : '') + (s.disabled ? 'x' : '')).join(' ')`;
  const BTN = (id: string) => `document.getElementById('headless-prompt-${id}')`;
  const first = await pg.until(
    `${Q} === 'Which fruit?' && ${STEPS} === '> x x' && !${BTN('back')} && !${BTN('next')}`,
    5000,
  );
  await pg.tapEl(OPT(1)); // cherry
  const second = await pg.until(`${Q} === 'Size?' && ${STEPS} === '+ > x' && !${BTN('next')}`, 3000);
  await pg.tapEl(BTN('back'));
  const back = await pg.until(
    `${Q} === 'Which fruit?' && ${ON(1)} && !${BTN('back')} && ${BTN('next')}?.disabled === false`,
    3000,
  );
  await pg.tapEl(OPT(0)); // apple instead
  await pg.until(`${Q} === 'Size?'`, 3000);
  await pg.tapEl(OPT(1)); // L
  const third = await pg.until(`${Q} === 'Toppings?' && ${STEPS} === '+ + >'`, 3000);
  await pg.ev(`${STEP}.focus()`);
  for (const type of ['keyDown', 'keyUp'])
    await pg.S('Input.dispatchKeyEvent', { type, key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  const keyed = await pg.until(`${Q} === 'Size?' && ${ON(1)} && document.activeElement === ${STEP}`, 3000);
  await pg.tapEl(BTN('next'));
  await pg.until(`${Q} === 'Toppings?'`, 3000);
  await pg.tapEl(OPT(1)); // nuts
  const unsent = !(await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.kind === 'tool_result');
  await pg.tapEl(BTN('next')); // Send
  const want = ['"Which fruit?":"apple"', '"Size?":"L"', '"Toppings?":"nuts"'];
  const answered = await waitFn(
    async () =>
      (await hlItemsSince(c, 'wc-h1', mark)).some(
        (i: any) => i.kind === 'tool_result' && want.every((w) => i.text.includes(w)),
      ),
    5000,
    200,
  );
  const gone = await pg.until(`!document.getElementById('headless-prompt')`, 3000);
  result(
    c,
    !first.timeout &&
      !second.timeout &&
      !back.timeout &&
      !third.timeout &&
      !keyed.timeout &&
      unsent &&
      !answered.timeout &&
      !gone.timeout,
    'H13',
    `first=${ms(first)},second=${ms(second)},back=${ms(back)},third=${ms(third)},key=${ms(keyed)},unsent=${unsent},answer=${ms(answered)},gone=${ms(gone)}`,
    "'ask 3': the first question within 5s, the later steps off, no Back or Next yet; cherry goes on to Size (step 1 answered, Back there, no Next); Back shows cherry pressed, with Next and no Back; apple, then L, reach Toppings (both steps answered); ← on the focused step shows Size with L pressed, the focus on its step; Next, nuts, and nothing is sent until Send, whose tool_result has apple, L and nuts within 5s, and the panel goes (3s each otherwise)",
  );
  // H13.long: the most its steps get ('asklong': four questions, each header twelve full-width characters), on a PC, at
  // 390px and at 320px: every step in the row and wide enough for a finger, its header on two lines at most (then cut
  // short), the one on show in full in the line above, nothing wider than the panel. Then, at 320px, the fourth step
  // takes a tap once the three before it have their answers.
  await compose(c, 'asklong');
  const INPUTS = `[...document.querySelectorAll('#headless-prompt-steps input')]`;
  const four = await pg.until(`${INPUTS}.length === 4 && ${Q} === 'Which fruit?'`, 5000);
  // the headers as characters, not as boxes of about their width
  const drawn = await pg.ev(
    cjkDrawn(await pg.ev(`${INPUTS}.map((s) => s.labels[0].querySelector('[title]').title).join('')`)),
  );
  const ROW = (
    min: number,
  ) => `(() => { const p = document.getElementById('headless-prompt'), head = p.querySelector('.chat-prompt-head'), bad = [];
    const row = document.getElementById('headless-prompt-steps').getBoundingClientRect();
    ${INPUTS}.forEach((s, i) => { const b = s.labels[0].getBoundingClientRect(), t = s.labels[0].querySelector('[title]');
      const lines = t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight);
      if ([...t.title].length !== 12) bad.push('header ' + (i + 1) + ' is not 12 characters');
      if (b.left < row.left - 1 || b.right > row.right + 1) bad.push('step ' + (i + 1) + ' is out of the row');
      if (b.width < 60) bad.push('step ' + (i + 1) + ' is ' + Math.round(b.width) + 'px wide');
      if (!(lines <= 2.1 && lines >= ${min})) bad.push('step ' + (i + 1) + ' has ' + lines.toFixed(1) + ' lines');
      if (s.checked && !(head.textContent.includes(t.title) && head.scrollWidth <= head.clientWidth + 1)) bad.push('the header on show is cut in the line above'); });
    if (p.scrollWidth > p.clientWidth) bad.push('the panel is ' + (p.scrollWidth - p.clientWidth) + 'px too wide');
    return bad.join('; ') || 'ok'; })()`;
  // `min`: the lines each header takes at least (at 320px two: cut after one, three or four characters of each would be left)
  const rowAt = async (min = 0): Promise<string> =>
    (await pg.until(`${ROW(min)} === 'ok'`, 2000)).timeout ? `not within 2s (now: ${await pg.ev(ROW(min))})` : 'ok';
  await mobile(pg, false);
  const pc = await rowAt();
  await mobile(pg, true);
  const phone = await rowAt();
  await pg.S('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 3, mobile: true });
  const narrow = await rowAt(1.5);
  const STEP4 = `${INPUTS}[3]`;
  await pg.tapEl(OPT(0)); // apple
  await pg.until(`${Q} === 'Size?'`, 3000);
  await pg.tapEl(OPT(0)); // S
  const off = await pg.until(`${Q} === 'Toppings?' && ${STEP4}.disabled`, 3000);
  await pg.tapEl(OPT(0)); // cream: the third has its answer
  await pg.until(`!${STEP4}.disabled`, 3000);
  await pg.tapEl(`${STEP4}.labels[0]`);
  const fourth = await pg.until(`${Q} === 'When?' && ${STEPS} === '+ + + >'`, 3000);
  const ticked = await rowAt(1.5); // three of them ticked now
  await pg.tapEl(OPT(0)); // now: sent
  const sent = await pg.until(`!document.getElementById('headless-prompt')`, 5000);
  await mobile(pg, true);
  result(
    c,
    !four.timeout &&
      drawn === 'ok' &&
      [pc, phone, narrow, ticked].every((r) => r === 'ok') &&
      !off.timeout &&
      !fourth.timeout &&
      !sent.timeout,
    'H13.long',
    `four=${ms(four)},glyphs=${drawn},pc=${pc},390=${phone},320=${narrow},off=${ms(off)},fourth=${ms(fourth)},ticked=${ticked},sent=${ms(sent)}`,
    "'asklong' (four questions, each header 12 full-width characters, which this Chrome draws as characters): at 1280px, 390px and 320px every step is in the row and at least 60px wide, its header on two lines at most, the one on show in full in the line above, the panel no wider than its box (2s each); at 320px each header is on two lines, and the fourth step is off until the third has its answer, then a tap on it shows the fourth question, the three before it ticked (3s), the row as required and on two lines still; its answer sends them all and the panel goes within 5s",
  );
}

/** H12: Answer later puts its question off: its turn ends (the fake's tool_result says it is deferred), the question waits as a
 *  line above the composer, which is free again, so a message sent from it is taken. A tap on the line opens the same panel,
 *  and a tap on an option there sends the answer as a message quoting the question; then the line goes. */
export async function h12(c: Ctx) {
  const { pg } = c;
  await hlUp(c, 'wc-h1');
  if ((await hlView(c, 'wc-h1'))?.headless?.deferred?.length) await api(c, 'POST', '/api/orchestrators/wc-h1/clear'); // an earlier run's: a fresh session has none
  await hlDesk(c, 'wc-h1');
  const INPUT = `document.getElementById('pane-input')`,
    LATER = `document.querySelector('[data-deferred]')`;
  const mark = await hlMark(c, 'wc-h1');
  // this run's words in the chat, which no earlier run's (a resumed session's) are a prefix of
  const run = crypto.randomUUID();
  const ask = `ask wc-h12-${run}`; // (the fake asks one question for any "ask …") what follows it is this turn's
  await compose(c, ask);
  const panel = await pg.until(`!!document.getElementById('headless-prompt-later') && ${INPUT}.disabled`, 5000);
  await pg.tapEl(`document.getElementById('headless-prompt-later')`);
  const line = await pg.until(
    `!document.getElementById('headless-prompt') && !!${LATER}?.hasAttribute('data-minimized') && ${LATER}.textContent.includes('Later: Which fruit?') && !${INPUT}.disabled`,
    5000,
  );
  const told = await waitFn(
    async () =>
      (await hlItemsSince(c, 'wc-h1', mark)).some(
        (i: any) => i.kind === 'tool_result' && i.isError && i.text.startsWith('This question is deferred: '),
      ),
    5000,
    200,
  );
  // after this turn's message and question (a resumed session's chat may hold an earlier notice); the chat's own pace, as the echo below
  const notice = await pg.until(
    `(() => { const t = ${CHAT}, a = t.indexOf(${js(ask)}), q = a < 0 ? -1 : t.indexOf('Which fruit?', a); return q > 0 && t.indexOf('[yoicks] Answer later', q) > q; })()`,
    8000,
  );
  const word = `meanwhile ${run}`;
  await compose(c, word);
  const went = await pg.until(`${CHAT}.includes(${js(`echo: ${word}`)})`, 8000);
  await pg.tapEl(`${LATER}.querySelector('[data-action=question-expand]')`);
  const open = await pg.until(
    `[...(${LATER}?.querySelectorAll('.ask-opt') ?? [])].map((b) => b.textContent).join('|').startsWith('1applered|2cherry|')`,
    3000,
  );
  await pg.tapEl(`${LATER}.querySelectorAll('.ask-opt')[1]`);
  const answered = await waitFn(
    async () =>
      (await hlItemsSince(c, 'wc-h1', mark)).some(
        (i: any) => i.kind === 'user' && i.text === '> Question: Which fruit?\n\ncherry',
      ),
    5000,
    200,
  );
  const gone = await pg.until(`!${LATER}`, 3000);
  const left = (await hlView(c, 'wc-h1'))?.headless?.deferred?.length;
  result(
    c,
    !panel.timeout &&
      !line.timeout &&
      !told.timeout &&
      !notice.timeout &&
      !went.timeout &&
      !open.timeout &&
      !answered.timeout &&
      !gone.timeout &&
      left === 0,
    'H12',
    `panel=${ms(panel)},line=${ms(line)},told=${ms(told)},notice=${ms(notice)},message=${ms(went)},open=${ms(open)},answer=${ms(answered)},gone=${ms(gone)},deferred=${left}`,
    "'ask …', then Answer later: within 5s the panel is a 'Later: Which fruit?' line, the composer unlocked and the fake's tool_result says deferred; the chat says '[yoicks] Answer later' after the question within 8s; a message from the composer is echoed within 8s; the line's tap opens apple/cherry within 3s, and cherry reaches the transcript as '> Question: Which fruit?' with cherry under it within 5s; the line goes",
  );
}

/** H4: ■ while it works ends the turn within 2s; the message that began it is back in the composer, and says interrupted after its time in the chat
 *  (what is drawn under it: its time and the mark are CSS content). */
export async function h4(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const marks = `document.querySelectorAll('#chat-log .chat-user[data-cut="sent"]').length`;
  const n0 = await pg.ev(marks);
  await compose(c, 'slow 30');
  const btn = await pg.until(`!!document.getElementById('btn-desk-interrupt')`, 5000);
  const sent = await pg.until(`document.getElementById('pane-input').value === ''`, 3000); // the send answered: its field emptied
  // ■ stays where the thumb found it whatever the bubble says: its label (■'s sibling before it) set by hand to a short
  // one, a long one and back, and ■'s place measured as drawn each time
  const places: string[] = btn.timeout
    ? []
    : await pg.ev(`(() => { const b = document.getElementById('btn-desk-interrupt'), l = b.previousElementSibling, was = l.textContent;
    const at = (t) => { l.textContent = t; const r = b.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(); };
    const p = [at('ls'), at('agent_read a label far longer than any phone has room for in one line'), at('thinking…')];
    l.textContent = was; return p; })()`);
  result(
    c,
    places.length === 3 && new Set(places).size === 1,
    'H4.place',
    places.join('|'),
    "■'s left, top and width (px, as drawn) are the same with its typing bubble saying 'ls', a 70-character label and 'thinking…'",
  );
  const t0 = await pg.tapEl(`document.getElementById('btn-desk-interrupt')`);
  const out = await waitFn(async () => (await hlStatus(c, 'wc-h1')) !== 'working', 2000, 50);
  const left = Date.now() - t0;
  const back = await pg.until(`document.getElementById('pane-input').value === 'slow 30'`, 2000);
  const last = `document.querySelector('#chat-log').lastElementChild`; // its bubble: the interrupt's own line isn't drawn under a message that says so
  const mark = await pg.until(
    `${marks} === ${n0 + 1} && ${last}.matches('.chat-user[data-cut="sent"]') && ${last}.textContent === 'slow 30' && /\\d\\d:\\d\\d\\s+· interrupted$/.test(getComputedStyle(${last}, '::after').content.replaceAll('"', ''))`,
    8000,
    200,
  ); // as drawn: the mark is CSS content
  await pg.ev(
    `(() => { const t = document.getElementById('pane-input'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  result(
    c,
    !btn.timeout && !sent.timeout && !out.timeout && !back.timeout && !mark.timeout,
    'H4',
    `button=${ms(btn)},sent=${ms(sent)},left=${out.timeout ? 'timeout' : `${left}ms`},back=${ms(back)},mark=${ms(mark)}`,
    "'slow 30': ■ on the chat's typing bubble; its tap leaves working within 2s (/api/state); then 'slow 30' is back in the composer within 2s more, and then the chat ends with that message, its words alone, 'hh:mm · interrupted' under it, within 8s more (a fresh session's first lines wait for a transcript probe)",
  );
}

/** H5: messages sent while it works all arrive, in order, each its own user bubble and reply. */
export async function h5(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const tag = `wc-h5-${Date.now() % 100000}`;
  const mark = await hlMark(c, 'wc-h1');
  await compose(c, 'slow 2');
  if ((await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'working', 3000, 100)).timeout)
    throw env('wc-h1 not working');
  await compose(c, `${tag}-a`);
  await compose(c, `${tag}-b`);
  const replies = await waitFn(
    async () => {
      const items = await hlItemsSince(c, 'wc-h1', mark);
      const said = items.filter((i: any) => i.kind === 'user' && i.text.startsWith(tag)).map((i: any) => i.text);
      const echoed = items
        .filter((i: any) => i.kind === 'assistant' && i.text.startsWith(`echo: ${tag}`))
        .map((i: any) => i.text);
      return said.join() === `${tag}-a,${tag}-b` && echoed.join() === `echo: ${tag}-a,echo: ${tag}-b`;
    },
    10_000,
    300,
  );
  const bubbles = await pg.until(
    `[...document.querySelectorAll('#chat-log .chat-user')].map((e) => e.textContent.trim()).filter((t) => t.startsWith(${js(tag)})).join() === ${js(`${tag}-a,${tag}-b`)}`,
    3000,
  );
  result(
    c,
    !replies.timeout && !bubbles.timeout,
    'H5',
    `transcript=${ms(replies)},bubbles=${ms(bubbles)}`,
    "two messages sent during 'slow 2': both user items and both replies, in order, within 10s; two user bubbles in that order on the Desk",
  );
}

/** H8: lines it can't read: a stream_broken warning, which offers Clear (a fresh session) and nothing else. */
export async function h8(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  await compose(c, 'garbage 3');
  const row = `document.querySelector('.desk-warning[data-kind="stream_broken"]')`;
  const warn = await pg.until(`!!${row}?.querySelector('[data-action="clear"]')`, 5000);
  const actions: string[] = warn.timeout
    ? []
    : await pg.ev(`[...${row}.querySelectorAll('button')].map((b) => b.dataset.action)`);
  result(
    c,
    !warn.timeout && js(actions) === js(['clear']),
    'H8',
    `warning=${ms(warn)},actions=${actions.join('+')}`,
    "'garbage 3': a stream_broken warning line within 5s, offering Clear alone",
  );
}

/** H9: the to-do list, each action held on its row with Undo for 5 s (todos.ts's UNDO_WINDOW) before its request. On a PC
 *  (a mouse) an item has no ○: hovered, it shows ✓ Done and ⋯; ✓ Done there, then Undo, sends nothing. Then on a phone, in
 *  its drawer of Desks: Snooze… (its menu, its choices opening right under it) on one item and its first preset (in 1
 *  hour): a PATCH with a due an hour ahead, sent once the window is over, the item out of the Needs you count, and wc-h1
 *  not woken. A swipe left on another uncovers its actions, whose Dismiss sends DELETE ?dismiss=1; ○ on a third and a swipe
 *  right on a fourth each send a plain DELETE; each after the window, each item leaves the list, and wc-h1 is woken with a
 *  line of its own for each: dismissed (no next step) or done (H9.swipe: the swipes). On the fifth, a vertical drag is the
 *  list's scroll and does nothing to it, and a long press opens its sheet, whose first tap (Snooze…) is taken, its choices
 *  then right under it in the sheet (H9.press). The items are written into its list while the
 *  preview is stopped: its orchestrator has no todo tool here. */
export async function h9(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: H9 restarts the preview to give wc-h1 five to-do items');
  const tag = `wc-h9-${Date.now() % 100000}`;
  const ids = ['e2e901', 'e2e902', 'e2e903', 'e2e904', 'e2e905'];
  const todo = (id: string, text: string) => ({
    id,
    text: `${tag} ${text}`,
    agent: null,
    url: null,
    due: null,
    createdAt: Date.now(),
  });
  await previewCtl(c.preview, 'stop');
  const file = path.join(deskDir(c.preview.port, 'wc-h1'), 'state', 'todos.json');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    file,
    js([
      todo(ids[0], 'not needed'),
      todo(ids[1], 'did it'),
      todo(ids[2], 'later'),
      todo(ids[3], 'swiped'),
      todo(ids[4], 'pressed'),
    ]),
    { mode: 0o600 },
  );
  await previewCtl(c.preview, 'start');
  try {
    await hlDesk(c, 'wc-h1');
    const mark = await hlMark(c, 'wc-h1');
    const needs = `document.querySelector('#topbar [data-action="needs"]')`; // it opens the drawer of Desks, its column the list
    const count = (n: number) => `${needs}?.textContent.startsWith('Needs you · ${n}')`;
    const listed = await pg.until(
      `${count(5)} && document.getElementById('conn-dot').classList.contains('connected')`,
      20_000,
      300,
    );
    // On a PC (a new document: a mouse, app.css's `mouse`) in its column: no ○, and the second item under the pointer shows
    // ✓ Done and ⋯; ✓ Done, then Undo (both clicked), sends nothing. Then back to the phone, the same document.
    const pc = { check: '', bare: false, hover: false, undo: false, back: false };
    const tu = Date.now();
    await mobile(pg, false);
    try {
      await loadApp(c, '#/desk/wc-h1');
      const row = `document.querySelector('#desk-panel [data-todo="${ids[1]}"]')`;
      // its buttons are an agent row's (RowIcons): hidden at rest by visibility, as W2's
      const shown = (sel: string) => `!!${row}?.querySelector('${sel}')?.checkVisibility({ visibilityProperty: true })`;
      const click = async (el: string): Promise<void> => {
        const p = await pg.at(el);
        for (const type of ['mousePressed', 'mouseReleased'])
          await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
      };
      if (!(await pg.until(`!!${row}`, 5000)).timeout) {
        pc.check = await pg.ev(`getComputedStyle(${row}.querySelector('[data-action="todo-check"]')).display`);
        pc.bare = !(await pg.ev(shown('[data-action="todo-row-done"]')));
        const p = await pg.at(row);
        await pg.S('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
        pc.hover = !(
          await pg.until(`${shown('[data-action="todo-row-done"]')} && ${shown('[data-action="todo-more"]')}`, 2000)
        ).timeout;
        if (pc.hover) {
          await click(`${row}.querySelector('[data-action="todo-row-done"]')`);
          const undo = `document.querySelector('#desk-panel [data-todo-undo="${ids[1]}"] [data-action="todo-undo"]')`;
          pc.undo = !(await pg.until(`!!${undo}`, 2000)).timeout;
          if (pc.undo) await click(undo);
          pc.back = !(await pg.until(`!!${row}`, 2000)).timeout;
        }
      }
    } finally {
      await mobile(pg, true);
    }
    // a tap where it lands on `el`: a menu just closed fades out over what is under it for a moment
    const tapClear = async (el: string): Promise<number> => {
      if ((await pg.until(`!!${el}`, 3000)).timeout) throw env(`not there: ${el}`);
      const p = await pg.at(el);
      if ((await pg.uncovered(el, p)).timeout) throw env(`covered: ${el}`);
      await pg.tap(p.x, p.y);
      return Date.now();
    };
    const drawer = async (): Promise<void> => {
      if (!(await pg.ev(`!!document.querySelector('[data-desk-drawer]')`))) await pg.tapEl(needs);
    };
    const item = (id: string, then = '') => `document.querySelector('[data-desk-drawer] [data-todo="${id}"]${then}')`;
    const pick = async (id: string, action: string): Promise<number> => {
      await drawer();
      await tapClear(item(id));
      return tapClear(`document.querySelector('[data-todo-menu="${id}"] [data-action="${action}"]')`);
    };
    // where a finger goes down on item `id`: its middle, nothing over it
    const on = async (id: string): Promise<{ x: number; y: number }> => {
      await drawer();
      const p = await pg.at(item(id));
      if ((await pg.uncovered(item(id), p)).timeout) throw env(`covered: ${item(id)}`);
      return p;
    };
    const reqs = (method: string, id: string, t: number) =>
      pg.reqs.filter((q) => q.t >= t - 1000 && q.method === method && new URL(q.url).pathname.endsWith(`/todos/${id}`));
    // how long after `t` the first request of these went (none: -1)
    const after = (qs: Req[], t: number): number => (qs.length ? qs[0].t - t : -1);
    const ts = await pick(ids[2], 'todo-snooze');
    const tp = await tapClear(`document.querySelector('[data-snooze="${ids[2]}"] [data-snooze-at]')`);
    const held = await pg.until(
      `!!document.querySelector('[data-desk-drawer] [data-todo-undo="${ids[2]}"] [data-action="todo-undo"]')`,
      2000,
    );
    const snoozed = await waitFn(
      async () => {
        const due = (await hlView(c, 'wc-h1'))?.todos?.find((t: any) => t.id === ids[2])?.due ?? 0;
        return due > tp + 59 * 60_000 && due <= tp + 61 * 60_000;
      },
      9000,
      100,
    );
    const left = await pg.until(count(4), 3000);
    const patches = reqs('PATCH', ids[2], ts);
    const patch = patches.map((q) => typeof q.body?.due);
    // a swipe left on the first (140px, stamped): its actions out, Snooze, Dismiss and More, and its Dismiss tapped at once
    // (as soon as it stands still: a tap Chrome took to stop the swipe's fling, one 300ms after the lift, did nothing before the fix)
    const p0 = await on(ids[0]);
    await pg.drag(p0.x + 60, p0.y, 0, 8, 16, 0, true, -140);
    const acts = `document.querySelector('[data-desk-drawer] [data-todo-acts="${ids[0]}"]')`;
    const out = await pg.until(
      `${acts}?.checkVisibility() && [...${acts}.querySelectorAll('button')].map((b) => b.textContent).join() === 'Snooze,Dismiss,More'`,
      2000,
    );
    const t0 = await tapClear(`${acts}.querySelector('[data-action="swipe-dismiss"]')`);
    const gone0 = await waitFn(
      async () => !(await hlView(c, 'wc-h1'))?.todos?.some((t: any) => t.id === ids[0]),
      9000,
      100,
    );
    // ○ on a phone: one DELETE, the one undone on the PC none; a swipe right on the fourth (160px, past 35% of its row) another
    await drawer();
    const t1 = await tapClear(item(ids[1], ' [data-action="todo-check"]'));
    const p3 = await on(ids[3]);
    const t3 = await pg.drag(p3.x - 60, p3.y, 0, 10, 16, 0, true, 160);
    const lined3 = await pg.until(
      `!!document.querySelector('[data-desk-drawer] [data-todo-undo="${ids[3]}"] [data-action="todo-undo"]')`,
      2000,
    );
    const gone1 = await waitFn(
      async () => !(await hlView(c, 'wc-h1'))?.todos?.some((t: any) => t.id === ids[1]),
      9000,
      100,
    );
    const gone3 = await waitFn(
      async () => !(await hlView(c, 'wc-h1'))?.todos?.some((t: any) => t.id === ids[3]),
      9000,
      100,
    );
    const said = (line: string) => async () =>
      (await hlItemsSince(c, 'wc-h1', mark)).some((i: any) => i.text?.includes(line));
    const dismissed = await waitFn(said(`[yoicks] to-do dismissed by the user: ${tag} not needed`), 10_000, 300);
    const done = await waitFn(said(`[yoicks] to-do done by the user: ${tag} did it`), 10_000, 300);
    const done3 = await waitFn(said(`[yoicks] to-do done by the user: ${tag} swiped`), 10_000, 300);
    const wrong = await said(`[yoicks] to-do done by the user: ${tag} not needed`)();
    const woken = await said(`${tag} later`)(); // the done and dismissed lines are in: a wake-up for the snooze would be too
    const d0 = reqs('DELETE', ids[0], t0),
      d1 = reqs('DELETE', ids[1], tu),
      d3 = reqs('DELETE', ids[3], t3 - 2000);
    const q0 = d0.map((q) => new URL(q.url).search),
      q1 = d1.map((q) => new URL(q.url).search),
      q3 = d3.map((q) => new URL(q.url).search);
    const waited = [after(patches, tp), after(d0, t0), after(d1, t1)]; // the fourth's is H9.swipe's
    const pcOk = pc.check === 'none' && pc.bare && pc.hover && pc.undo && pc.back;
    result(
      c,
      !listed.timeout &&
        pcOk &&
        !held.timeout &&
        patch.join() === 'number' &&
        !snoozed.timeout &&
        !left.timeout &&
        !woken &&
        q0.join('|') === '?dismiss=1' &&
        q1.length === 1 &&
        q1[0] === '' &&
        waited.every((d) => d >= 4500) &&
        !gone0.timeout &&
        !gone1.timeout &&
        !dismissed.timeout &&
        !done.timeout &&
        !wrong,
      'H9',
      `listed=${ms(listed)},pc=○:${pc.check || '?'}+bare:${pc.bare}+hover:${pc.hover}+undo:${pc.undo}+back:${pc.back},undo=${ms(held)},snooze=${patch.join() || 'none'}:${ms(snoozed)},count4=${ms(left)},snoozeWoke=${woken},dismiss=${q0.join('|') || 'none'},` +
        `done=${q1.length ? q1.map((s) => s || 'plain').join('|') : 'none'},sentAfter=${waited.join('/')}ms,gone=${ms(gone0)}/${ms(gone1)},` +
        `woken=${ms(dismissed)}/${ms(done)},doneForDismissed=${wrong}`,
      'wc-h1 with five to-do items (written while the preview was stopped): Needs you · 5 within 20s; on a PC its column draws no ○ (display: ' +
        'none) and no ✓ Done until the second item is under the pointer, then ✓ Done and ⋯ within 2s; a click on ✓ Done gives its line with Undo, a ' +
        'click on Undo the item back, within 2s each, and nothing sent; on the phone again, Snooze… on the third, In 1 hour: its ' +
        "row says so with Undo within 2s, one PATCH {due: a number}, /api/state's due an hour ahead within 9s and Needs you · 4 3s on, no " +
        "wake-up naming it; Dismiss on the first (from its swipe) sends DELETE …/todos/<it>?dismiss=1, ○ on the second one plain DELETE (none for the PC's undone one), " +
        'each request ≥4.5s after its tap (the undo window), each item off /api/state within 9s; its transcript gets ' +
        '"[yoicks] to-do dismissed by the user: <first>" and "[yoicks] to-do done by the user: <second>" within 10s, and never a done line for the first',
    );
    result(
      c,
      !out.timeout &&
        q0.join('|') === '?dismiss=1' &&
        !lined3.timeout &&
        q3.join('|') === '' &&
        after(d3, t3) >= 4500 &&
        !gone3.timeout &&
        !done3.timeout,
      'H9.swipe',
      `left=${ms(out)}+dismiss:${q0.join('|') || 'none'},right=line:${ms(lined3)}+delete:${q3.length ? q3.map((s) => s || 'plain').join('|') : 'none'}+after:${after(d3, t3)}ms+gone:${ms(gone3)}+woken:${ms(done3)}`,
      'in the drawer, a swipe left (140px) on the first item shows its Snooze, Dismiss and More within 2s, and its Dismiss, tapped ' +
        'as soon as it stands still, is taken (DELETE ?dismiss=1, as H9 times it); a swipe right ' +
        '(160px) on the fourth gives its line with Undo within 2s, then one plain DELETE ≥4.5s after the lift, the item off /api/state within 9s ' +
        'and "[yoicks] to-do done by the user: <fourth>" in the transcript within 10s',
    );
    // the fifth: a vertical drag on it (scrollable, as P18's: 1500px more at the column's end) scrolls the column and does
    // nothing to it; then a long press (700ms still) opens its sheet, whose first tap, Snooze…, shows its choices under it, in the sheet
    await pg.ev(`(() => { const st = document.createElement('style'); st.id = 'wc-pad';
      st.textContent = '[data-desk-drawer] #desk-panel::after { content: ""; display: block; height: 1500px; }'; document.head.append(st); })()`);
    const tf = Date.now();
    const p4 = await on(ids[4]);
    const top0 = await pg.ev(`${DRAWER_LIST}.scrollTop`);
    await pg.drag(p4.x, p4.y, -120, 10, 16, 0, true, 20);
    await sleep(500);
    const top1 = await pg.ev(`${DRAWER_LIST}.scrollTop`);
    const calm =
      await pg.ev(`(() => { const r = ${item(ids[4])}; return !!r && !r.style.transform && !document.querySelector('[data-todo-sheet], [data-todo-menu], [data-todo-undo="${ids[4]}"]') &&
      !document.querySelector('[data-todo-acts="${ids[4]}"]')?.checkVisibility(); })()`);
    const p5 = await on(ids[4]);
    await pg.touch('touchStart', [[p5.x, p5.y]]);
    await sleep(700);
    await pg.touch('touchEnd', []);
    const sheet = `document.querySelector('[data-todo-sheet="${ids[4]}"]')`;
    const up = await pg.until(`!!${sheet}?.querySelector('[data-action="todo-snooze"]')`, 2000);
    const noMenu = await pg.ev(`!document.querySelector('[data-todo-menu="${ids[4]}"]')`);
    let first: { ms: number; timeout: boolean } = { timeout: true, ms: 0 };
    if (!up.timeout) {
      await tapClear(`${sheet}.querySelector('[data-action="todo-snooze"]')`);
      first = await pg.until(
        `!!${sheet}?.querySelector('[data-snooze="${ids[4]}"] [data-snooze-at]')?.checkVisibility()`,
        2000,
      );
      if (!first.timeout) await tapClear(`${sheet}.querySelector('[data-action="sheet-cancel"]')`);
    }
    await sleep(500);
    const sent4 = [...reqs('DELETE', ids[4], tf), ...reqs('PATCH', ids[4], tf)].length;
    result(
      c,
      top1 > top0 && calm && !up.timeout && noMenu && !first.timeout && sent4 === 0,
      'H9.press',
      `drag=scrollTop:${top0}->${top1}+calm:${calm},press=sheet:${ms(up)}+noMenu:${noMenu},firstTap=${ms(first)},sent=${sent4}`,
      'on the fifth item, a vertical drag (120px up, 20px across, stamped) scrolls the column and leaves the item as it was (no swipe, sheet, menu ' +
        "or line); a long press (700ms) opens its sheet within 2s and no menu; the first tap after the lift, on the sheet's Snooze…, shows its " +
        'presets under it, in the sheet, within 2s (then Cancel); nothing is sent for it',
    );
  } finally {
    await pg.ev(`document.getElementById('wc-pad')?.remove(), 1`).catch(() => {});
    for (const id of ids) await api(c, 'DELETE', `/api/orchestrators/wc-h1/todos/${id}?dismiss=1`).catch(() => {}); // the snoozed one, a failed run's leftovers
  }
}

/** H11: its Rules sheet, from its ⋮: local.md saved; a save over a change made meanwhile asks first; Reload starts it again on
 *  the same session, the Desk staying, with nothing left unread. Its local.md is put back as it was. */
export async function h11(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const rules = '/api/orchestrators/wc-h1/rules';
  const local = async (): Promise<string> => (await api(c, 'GET', rules)).local;
  const first = await api(c, 'GET', rules);
  const tag = `wc-h10-${Date.now() % 100000}`;
  await compose(c, tag); // a message, so its session has a transcript to name it by
  if ((await pg.until(`${CHAT}.includes(${js(`echo: ${tag}`)})`, 5000)).timeout) throw env(`no reply to ${tag}`);
  const before = (await hlTranscript(c, 'wc-h1')).sessionId;
  const input = `document.getElementById('rules-input')`;
  const type = (text: string) =>
    pg.ev(
      `(() => { const t = ${input}; t.value = ${js(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
  const tap = async (id: string): Promise<number> => {
    if ((await pg.until(`document.getElementById(${js(id)})?.disabled === false`, 3000)).timeout) {
      throw new Error(
        `no #${id} to tap; the sheet: ${await pg.ev(`document.querySelector('.rules-sheet')?.innerText.slice(0, 300) ?? '(none)'`)}`,
      );
    }
    return pg.tapEl(`document.getElementById(${js(id)})`);
  };
  try {
    // ⚙ in its drawer of Desks (its topbar's square): Settings on the Desk on screen, then its Rules (a menu the item before
    // left open takes the first tap, to close)
    const row = `document.querySelector('#screen-settings [data-action=rules]')`;
    const gear = `document.querySelector('[data-desk-drawer] #btn-settings')`;
    for (let i = 0; i < 3; i++) {
      if (!(await pg.ev(`!!${gear}`))) {
        await pg.tapEl(DESKS_BTN);
        if ((await pg.until(`!!${gear}`, 1500)).timeout) continue; // that tap went to a menu left open
        await sleep(400); // its slide-in
      }
      await pg.tapEl(gear);
      if (!(await pg.until(`!!${row}`, 1500)).timeout) break;
    }
    await pg.tapEl(row);
    const opened = await pg.until(`${input}?.value === ${js(first.local)} && !${input}.disabled`, 3000);
    await type(`${tag} one`);
    await tap('rules-save');
    const saved = await waitFn(async () => (await local()) === `${tag} one\n`, 3000, 100);
    const unread = await pg.until(`!!document.getElementById('rules-reload')`, 3000); // the State's rulesStale
    // changed elsewhere since the sheet read it (the PC's editor, another phone)
    await api(c, 'PUT', rules, { text: `${tag} elsewhere\n`, baseRev: (await api(c, 'GET', rules)).rev });
    await type(`${tag} two`);
    await tap('rules-save');
    const asked = await pg.until(`!!document.getElementById('rules-conflict')`, 3000);
    const kept = (await local()) === `${tag} elsewhere\n`;
    await tap('rules-mine');
    const over = await waitFn(async () => (await local()) === `${tag} two\n`, 3000, 100);
    const t = Date.now(); // before the tap: its POST may be seen before the tap returns
    await tap('rules-reload');
    const closed = await pg.until(`!${input}`, 3000);
    const back = await waitFn(
      async () => {
        const o = await hlView(c, 'wc-h1');
        return (
          !!o?.paneId &&
          ['idle', 'done'].includes(o.headless.status) &&
          o.headless.rulesStale === false &&
          pg.posts(t, '/api/orchestrators/wc-h1/reload').length === 1
        );
      },
      10_000,
      200,
    );
    const after = (await hlTranscript(c, 'wc-h1')).sessionId;
    const desk = await pg.until(
      `!document.getElementById('screen-desk-stopped') && ${CHAT}.includes(${js(`echo: ${tag}`)})`,
      3000,
    );
    result(
      c,
      !opened.timeout &&
        !saved.timeout &&
        !unread.timeout &&
        !asked.timeout &&
        kept &&
        !over.timeout &&
        !closed.timeout &&
        !back.timeout &&
        !!before &&
        before === after &&
        !desk.timeout,
      'H11',
      `opened=${ms(opened)},saved=${ms(saved)},unread=${ms(unread)},asked=${ms(asked)},kept=${kept},over=${ms(over)},closed=${ms(closed)},back=${ms(back)},` +
        `session=${before === after ? 'same' : `${before}->${after}`},desk=${ms(desk)}`,
      '⚙ > (wc-h1) Rules: its local.md in the editor within 3s; Save writes it (GET …/rules) and offers Reload within 3s; saved over a change made elsewhere it asks first ' +
        '(the file untouched), Overwrite writes it; Reload closes the sheet and one POST …/reload brings it back within 10s on the same session, rulesStale false, its Desk and chat as they were',
    );
  } finally {
    await pg.ev(`document.getElementById('btn-rules-close')?.click()`);
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    const now = await api(c, 'GET', rules).catch(() => null);
    if (now && now.local !== first.local)
      await api(c, 'PUT', rules, { text: first.local, baseRev: now.rev }).catch(() => {});
  }
}

/** H14: the repository a message is about. The composer's picker offers wc-h1's own list (its desk.json's repos, written
 *  here by hand: the picker reads it as it opens, no restart); the one picked shows above the composer, goes with the
 *  message as its `> Repository:` line (the fake's transcript has it), shows in the chat over the words, and is gone from
 *  the composer once sent. A long path in the list fits the menu (nothing to scroll sideways), and its Edit… opens Settings
 *  on wc-h1 with its Repositories focused and in view. The file is put back. */
export async function h14(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env("no preview record: H14 writes wc-h1's repositories into its desk.json");
  const file = path.join(deskDir(c.preview.port, 'wc-h1'), 'desk.json');
  const before = fs.readFileSync(file, 'utf8');
  const repo = '/srv/wc-h14';
  try {
    const desk = JSON.parse(before);
    desk.repos = [repo, '/srv/wc-h14/' + 'a-directory-deep-enough/'.repeat(6) + 'a-repository-with-a-rather-long-name'];
    fs.writeFileSync(file, `${JSON.stringify(desk, null, 2)}\n`);
    await hlDesk(c, 'wc-h1');
    const mark = await hlMark(c, 'wc-h1');
    await pg.tapEl(`document.getElementById('btn-repo')`);
    const item = `document.querySelector('[data-repo-picker] [data-repo=${js(repo)}]')`;
    const listed = await pg.until(`!!${item}`, 3000);
    await pg.tapEl(item);
    const chip = await pg.until(`document.getElementById('composer-repo')?.dataset.repo === ${js(repo)}`, 3000);
    await compose(c, 'h14');
    const sent = await waitFn(
      async () =>
        (await hlItemsSince(c, 'wc-h1', mark)).some(
          (i: any) => i.kind === 'user' && i.text === `> Repository: ${repo}\n\nh14`,
        ),
      5000,
      200,
    );
    const shown = await pg.until(
      `[...document.querySelectorAll('#chat-log .chat-repo')].some((e) => e.dataset.repo === ${js(repo)}) && !document.getElementById('composer-repo')`,
      5000,
    );
    // the long one fits the menu; Edit… lands on the Repositories field
    await pg.tapEl(`document.getElementById('btn-repo')`);
    const dd = `document.querySelector('[data-repo-picker]')`;
    const fits = await pg.until(
      `${dd}?.querySelectorAll('[data-path]').length === 2 && ${dd}.scrollWidth <= ${dd}.clientWidth`,
      3000,
    );
    await pg.tapEl(`${dd}.querySelector('[data-action=repos-edit]')`);
    const repos = `document.querySelector('#screen-settings [data-desk-editor="wc-h1"] [data-field=repos]')`;
    const landed = await pg.until(
      `!!${repos} && document.activeElement === ${repos} && (() => { const r = ${repos}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`,
      5000,
    );
    await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    // the same on a PC (a new document: its pointer), where Settings is a dialog whose Desk pane scrolls on its own
    const click = async (el: string) => {
      const p = await pg.at(el);
      for (const type of ['mousePressed', 'mouseReleased'])
        await pg.S('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    };
    let landedPc: Awaited<ReturnType<typeof pg.until>>;
    try {
      await mobile(pg, false);
      await loadApp(c, '#/desk/wc-h1');
      await pg.until(`!!document.getElementById('btn-repo')`, 5000);
      await click(`document.getElementById('btn-repo')`);
      await pg.until(`!!${dd}?.querySelector('[data-action=repos-edit]')`, 3000);
      await click(`${dd}.querySelector('[data-action=repos-edit]')`);
      landedPc = await pg.until(
        `!!${repos} && document.activeElement === ${repos} && (() => { const r = ${repos}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`,
        5000,
      );
      await pg.ev(`document.getElementById('btn-settings-close')?.click()`);
    } finally {
      await mobile(pg, true);
      await loadApp(c);
    }
    result(
      c,
      !listed.timeout &&
        !chip.timeout &&
        !sent.timeout &&
        !shown.timeout &&
        !fits.timeout &&
        !landed.timeout &&
        !landedPc.timeout,
      'H14',
      `listed=${ms(listed)},chip=${ms(chip)},sent=${sent.timeout ? 'timeout' : 'ok'},shown=${ms(shown)},fits=${ms(fits)},landed=${ms(landed)},landedPc=${ms(landedPc)}`,
      "wc-h1's repos in its desk.json: the composer's picker lists it within 3s, a tap shows it above the composer within 3s; 'h14' sent reaches the transcript as " +
        "'> Repository: <path>' then the words within 5s, and the chat shows it over them with the composer's line gone within 5s; with a long path listed too the menu " +
        "has nothing to scroll sideways within 3s, and Edit this Desk's repositories… opens Settings on wc-h1 with Repositories focused and in view within 5s, on a phone and on a PC",
    );
  } finally {
    fs.writeFileSync(file, before);
  }
}

/** H15: what a Desk's posts suggest answering them with. 'suggest' (the fake's reply: two posts of two topics, a hidden
 *  block of two at the end of each) shows each post's under it, never a block in the chat; a click as a new post moves the
 *  chat sends nothing; a pencil puts the reply into the composer; a tap sends one as the reply to its post, a chat scrolled
 *  up staying where it is, and the post then says what it was answered with, after a reload too. */
export async function h15(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  const offered = `[...document.querySelectorAll('#chat-log [data-suggestion]')].map((e) => e.dataset.suggestion).join('|')`;
  const chip = (s: string, action = 'send') =>
    `document.querySelector('#chat-log [data-suggestion=${js(s)}] [data-action=suggestion-${action}]')`;
  const composed = `document.getElementById('pane-input').value === 'not yet' && document.getElementById('composer-quote')?.textContent.includes('PR #1 waits')`;
  const REPLY =
    '> Replying to your message: PR #1 waits for its merge.\n\n> Reading: wc-pr — PR #1 is open\n\nmerge it';
  const mark = await hlMark(c, 'wc-h1');
  const sent = async (): Promise<string[]> =>
    (await hlItemsSince(c, 'wc-h1', mark)).flatMap((i: any) =>
      i.kind === 'user' && i.text.startsWith('> Replying') ? i.text : [],
    );
  try {
    await compose(c, 'tall\n\n'.repeat(30)); // more than a screen over the posts
    await pg.until(`${CHAT}.includes('echo: tall')`, 5000);
    // clicks a suggestion as soon as the posts are drawn, the chat just moved to its end
    await pg.ev(`(() => { const o = new MutationObserver(() => { const b = ${chip('merge it')}; if (b) { o.disconnect(); window.h15 = 1; b.click(); } });
      delete window.h15; o.observe(document.getElementById('chat-log'), { childList: true, subtree: true }); })()`);
    await compose(c, 'suggest');
    const all = `${offered} === 'merge it|not yet|80|90'`;
    const shown = await pg.until(`window.h15 === 1 && ${all} && !${CHAT}.includes('<!--')`, 5000);
    await waitFn(async () => (await hlStatus(c, 'wc-h1')) !== 'working', 5000, 100);
    await sleep(500);
    const early = (await sent()).length;
    await pg.tapEl(chip('not yet', 'edit'));
    const edit = await pg.until(`${composed} && ${all}`, 3000);
    await sleep(500); // the composer's quote moved the chat too
    await pg.ev(`document.getElementById('chat-log').scrollTop -= 90`);
    await sleep(100);
    // where it is, as a finger: tapEl would scroll it to the middle first
    const at = await pg.ev(
      `(() => { const r = ${chip('merge it')}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: document.getElementById('chat-log').scrollTop }; })()`,
    );
    await pg.tap(at.x, at.y);
    const went = await waitFn(async () => (await sent()).join() === REPLY, 5000, 200);
    const answered = `document.querySelector('#chat-log [data-picked]')?.textContent === '✓ merge it' && ${offered} === '80|90'`;
    const gone = await pg.until(`${answered} && ${composed} && ${CHAT}.includes('echo: > Replying')`, 5000);
    const still = (await pg.ev(`document.getElementById('chat-log').scrollTop`)) - at.top;
    await loadApp(c, '#/desk/wc-h1');
    const again = await pg.until(answered, 8000);
    result(
      c,
      !shown.timeout && early === 0 && !edit.timeout && !went.timeout && !gone.timeout && still === 0 && !again.timeout,
      'H15',
      `shown=${ms(shown)},early=${early},edit=${ms(edit)},sent=${went.timeout ? 'timeout' : 'ok'},gone=${ms(gone)},still=${still}px,again=${ms(again)}`,
      "'suggest' on wc-h1: each of its two posts' suggestions under it within 5s, no block in the chat; a click as they come sends nothing; not yet's pencil puts it " +
        "and its post's quote into the composer within 3s; with the chat scrolled up, a tap on merge it sends it as the reply to its post (the transcript) within 5s, ✓ merge it in " +
        "their place, the other post's still offered, the composer's text kept and the chat where it was; the same after a reload within 8s",
    );
  } finally {
    // no draft nor quote left for the next check
    await pg.ev(
      `(() => { document.querySelector('#composer-quote button')?.click(); const t = document.getElementById('pane-input'); if (t) { t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); } })()`,
    );
  }
}

/** H16: a worker's topic in the Desk's chat, on a PC. 'thread <name>' (the fake: <name> started, then two posts tagged
 *  for it, one with a summary) shows the summary on top of its post, no tag; a tap on the worker's name there filters the
 *  chat to its topic (the bar over it, both posts in view); Escape shows the whole chat again. */
export async function h16(c: Ctx) {
  const { pg } = c;
  const name = `wc-t${Date.now().toString(36)}`; // its own topic, whatever this session had before
  const first = `PR #1 by ${name} waits for the event now.`,
    second = `CI is running for ${name}.`;
  // this run's two posts as the chat shows them, by their words
  const post = (words: string) =>
    `[...document.querySelectorAll('#chat-log .chat-assistant')].find((e) => e.textContent.includes(${js(words)}))`;
  const bar = `document.querySelector('[data-topic-bar=${js(name)}]')`;
  await mobile(pg, false);
  try {
    await hlDesk(c, 'wc-h1');
    await compose(c, `thread ${name}`);
    const head = await pg.until(
      `!!${post(first)}?.querySelector('.chat-thread')?.textContent.includes('opened PR #1, CI green')
      && !!${post(first)}.querySelector('.chat-thread [data-agent=${js(name)}]') && !!${post(second)} && ![${post(first)}, ${post(second)}].some((e) => e.textContent.includes('<!--'))`,
      5000,
    );
    // its turn over and the typing bubble gone first: that moves the posts 46px, from under a tap on its way
    await waitFn(async () => (await hlStatus(c, 'wc-h1')) !== 'working', 5000, 100);
    await pg.until(`!document.querySelector('#chat-log .chat-typing')`, 3000);
    if (!head.timeout) await pg.tapEl(`${post(first)}.querySelector('.chat-thread [data-agent=${js(name)}]')`);
    const filtered = await pg.until(`!!${bar} && !!${post(first)} && !!${post(second)}`, 3000);
    for (const type of ['keyDown', 'keyUp'])
      await pg.S('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    const all = await pg.until(
      `!document.querySelector('[data-topic-bar]') && !document.querySelector('#chat-log .chat-gap')`,
      2000,
    );
    result(
      c,
      !head.timeout && !filtered.timeout && !all.timeout,
      'H16',
      `head=${ms(head)},filtered=${ms(filtered)},all=${ms(all)}`,
      `1280px, 'thread <name>' on wc-h1: its summary on top of its post within 5s, neither post showing its tag; a tap on its name there filters ` +
        'the chat to its topic within 3s (the bar over it, both posts in view); Escape shows the whole chat again within 2s',
    );
  } finally {
    if (await pg.ev(`!!document.querySelector('[data-action="topic-clear"]')`))
      await pg.tapEl(`document.querySelector('[data-action="topic-clear"]')`);
    await mobile(pg, true);
  }
}

/** H17: a phone's list of topics longer than the screen: its Cancel in sight however far it is scrolled; Back closes the
 *  list alone; closed by Cancel or by a pick, the next Back leaves the Desk. */
export async function h17(c: Ctx) {
  const { pg } = c;
  await pg.goto(BASE); // where the last Back lands
  await hlDesk(c, 'wc-h1');
  const name = `wc-l${Date.now().toString(36)}`;
  await compose(c, `thread ${name}`);
  const sheet = `document.querySelector('[data-topic-sheet]')`;
  const cancel = `${sheet}?.querySelector('[data-action="sheet-cancel"]')`;
  const row = `${sheet}?.querySelector('[data-action="topic-${name}"]')`;
  const open = async (): Promise<void> => {
    for (const el of [`document.querySelector('[data-action="topics-sheet"]')`, row]) {
      if ((await pg.until(`!!${el}`, 5000)).timeout) throw env(`not there: ${el}`);
      if (el !== row) await pg.tapEl(el);
    }
    await sleep(400); // its slide up
  };
  const closed = () => pg.until(`!${sheet} && history.state?.topicSheet === undefined`, 2000);
  // whole, and what is on the screen at its middle
  const inSight = (): Promise<boolean> =>
    pg.ev(`(() => { const e = ${cancel}, r = e.getBoundingClientRect();
      return r.bottom <= innerHeight && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`);
  await open();
  await pg.ev(`${row}.style.setProperty('min-height', '3000px')`); // as long as many topics
  const top = await inSight();
  await pg.drag(195, 600, -300, 10, 16, 0, true);
  await sleep(500);
  const y = await pg.ev(`${sheet}.scrollTop`);
  const scrolled = await inSight();
  await pg.ev('history.back()'); // the phone's Back
  const back = await closed();
  const stays = !back.timeout && (await pg.hash()) === '#/desk/wc-h1';
  const taps: { ms: number; timeout: boolean }[] = [];
  for (const el of stays ? [cancel, row] : []) {
    await open();
    await pg.tapEl(el);
    taps.push(await closed());
  }
  await pg.ev(`document.querySelector('[data-action="topic-clear"]')?.click(), 1`); // no pick left for the next check
  await pg.ev('history.back()');
  const left = await pg.until(`location.hash === ${js(BASE)}`, 2000);
  result(
    c,
    top && y > 0 && scrolled && stays && taps.length === 2 && ![...taps, left].some((t) => t.timeout),
    'H17',
    `cancel=${top}/${scrolled}@${y},back=${ms(back)}:${stays},closed=${taps.map(ms).join('/')},left=${ms(left)}`,
    "a phone's list of wc-h1's topics, longer than the screen: Cancel in sight at its top and scrolled; Back closes the list within 2s, the " +
      'Desk staying; closed by Cancel, then by a pick, within 2s each, one Back leaves the Desk within 2s',
  );
}

/** H18: how far a Desk's chat is read. A reply of 4 posts came while another screen was shown: the Desk opens at the line
 *  over the first, and those in sight are read; the rest, which a send's jump to the end shows, are not. The next look, and
 *  a PC's of its own memory (a reload), has the line over the first of those. */
export async function h18(c: Ctx) {
  const { pg } = c;
  await hlDesk(c, 'wc-h1');
  await pg.goto(BASE);
  const name = `wc-r${Date.now().toString(36)}`;
  const posts = Array.from({ length: 4 }, (_, i) => `${name}-${i + 1}.${'\n\nA line of it.'.repeat(4)}`);
  const sentAt = Date.now();
  await api(c, 'POST', '/api/orchestrators/wc-h1/activity/seen', { read: { at: sentAt, n: 1 } }); // the checks' before it
  await api(c, 'POST', '/api/orchestrators/wc-h1/send', { text: posts.join('\n\n---\n\n') });
  const came = await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'done', 10_000, 200);
  // how many of them are read
  const mark = async (): Promise<number> => {
    const read = (await hlView(c, 'wc-h1')).activity.read;
    return read?.at > sentAt ? read.n : 0;
  };
  // the number of the post under the line, 0 where the line isn't on the screen
  const line = `(() => { const l = document.querySelector('[data-read-line]'), y = l?.getBoundingClientRect().top;
    const p = l && [...document.querySelectorAll('[data-post]')].find((e) => l.compareDocumentPosition(e) & 4);
    return y > 0 && y < innerHeight ? +(p?.textContent.split('${name}-')[1]?.split('.')[0] ?? 0) : 0; })()`;
  await hlDesk(c, 'wc-h1');
  const opened = await pg.until(`${line} === 1`, 5000);
  await sleep(2500); // two of the reader's ticks
  const read = await mark();
  await compose(c, 'slow 1');
  const end = `(() => { const e = document.getElementById('chat-log'); return e.scrollHeight - e.scrollTop - e.clientHeight < 60 })()`;
  const jumped = await pg.until(`${end} && ${CHAT}.includes('echo: slow 1')`, 6000);
  await sleep(2500);
  const sent = await mark();
  await pg.goto(BASE);
  await hlDesk(c, 'wc-h1');
  const phone = await pg.until(`${line} === ${read + 1}`, 3000);
  await pg.goto(BASE); // at once: none of those is read
  await mobile(pg, false);
  try {
    await loadApp(c, '#/desk/wc-h1');
    const pc = await pg.until(`${line} === ${read + 1}`, 5000);
    result(
      c,
      ![came, opened, jumped, phone, pc].some((r) => r.timeout) && read > 0 && read < 4 && sent === read,
      'H18',
      `opened=${ms(opened)},read=${read},sent=${sent},phone=${ms(phone)},pc=${ms(pc)}`,
      'a reply of 4 posts on wc-h1 while another screen is shown: the Desk opens at the line over the first within 5s; those in sight are read, ' +
        'those a send that jumps to the end shows are not; opened again, the line is over the first unread within 3s, at 1280px after a reload within 5s',
    );
  } finally {
    await mobile(pg, true);
  }
}

/** A key pressed as the browser types it, held down for `repeats` more. */
export async function key({ pg }: Ctx, k: string, code: string, vk: number, repeats = 0): Promise<void> {
  const text = k === 'Enter' ? '\r' : k.length === 1 ? k : undefined; // with none a key presses no button
  const e = { key: k, code, windowsVirtualKeyCode: vk, text };
  for (let i = 0; i <= repeats; i++) await pg.S('Input.dispatchKeyEvent', { type: 'keyDown', autoRepeat: i > 0, ...e });
  await pg.S('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
}

/** H19: a PC's i, as the browser types: into the Desk's composer, held down a moment, the caret after the draft and no i
 *  typed; Escape out of it; i again. Then the composer of an agent's drawer (wc-shell's terminal) over it. */
export async function h19(c: Ctx) {
  const { pg, rec } = c;
  const at = (box: string): Promise<string | null> =>
    pg.ev(
      `document.activeElement === document.querySelector('${box} #pane-input') ? document.activeElement.value : null`,
    );
  await hlDesk(c, 'wc-h1');
  await mobile(pg, false);
  try {
    await loadApp(c, '#/desk/wc-h1');
    if ((await pg.until(`!!document.querySelector('#screen #pane-input')`, 5000)).timeout) throw env('no composer');
    await key(c, 'i', 'KeyI', 73, 3);
    await pg.S('Input.insertText', { text: 'wc-h19' });
    await pg.ev(`document.activeElement.setSelectionRange?.(0, 0)`);
    await key(c, 'Escape', 'Escape', 27);
    const left = await at('#screen');
    await key(c, 'i', 'KeyI', 73);
    await pg.S('Input.insertText', { text: '!' });
    const desk = await at('#screen');
    await key(c, 'Escape', 'Escape', 27);
    await pg.goto(`#/pane/${enc(rec.names.shell)}`);
    if ((await pg.until(`!!document.querySelector('.agent-drawer #pane-input')`, 5000)).timeout) throw env('no drawer');
    const draft: string = await pg.ev(`document.querySelector('.agent-drawer #pane-input').value`); // P6 leaves one
    await key(c, 'i', 'KeyI', 73);
    const agent = await at('.agent-drawer');
    result(
      c,
      left === null && desk === 'wc-h19!' && agent === draft,
      'H19',
      `left=${js(left)},desk=${js(desk)},agent=${js(agent)},draft=${js(draft)}`,
      "1280px, on wc-h1: i, held, goes to the composer and types no i; Escape leaves it (null); i again goes to the draft's end; " +
        "in wc-shell's drawer over it i goes to the drawer's, its draft as it was",
    );
  } finally {
    await pg.ev(`localStorage.removeItem('herdr_drafts'), 1`);
    await mobile(pg, true);
  }
}

/** H20: a PC's Escape over a reply on the Desk, one thing a press. Held, it only leaves the composer; then it closes what is
 *  open, a post's menu, the keys' dialog, a topic's view, the reply staying (what it closes may be gone from the page before
 *  the last listener hears it, in a browser alone); then it drops the reply, the draft staying. A message just sent it takes
 *  back as before, a reply begun since dropped first. */
export async function h20(c: Ctx) {
  const { pg } = c;
  const esc = (repeats = 0): Promise<void> => key(c, 'Escape', 'Escape', 27, repeats);
  // the draft, whether the composer has the focus, whether a reply is over it, what is open
  const now = `(() => { const t = document.querySelector('#screen #pane-input'), on = (sel, says) => document.querySelector(sel) && says;
    return [t.value, t === document.activeElement && 'in', on('#composer-quote', 'reply'), on('[role=menu]', 'menu'),
      on('[role=dialog]', 'dialog'), on('[data-topic-bar]', 'topic')].filter(Boolean).join() })()`;
  const name = `wc-e${Date.now().toString(36)}`; // its own topic, whatever this session had before
  const open: [string, () => Promise<unknown>][] = [
    ['menu', () => pg.ev(`[...document.querySelectorAll('#chat-log .chat-more')].at(-1).click()`)],
    ['dialog', () => key(c, '?', 'Slash', 191)],
    ['topic', () => pg.ev(`document.querySelector('#chat-log .chat-thread [data-agent=${js(name)}]').click()`)],
  ];
  await hlDesk(c, 'wc-h1');
  await compose(c, `thread ${name}`);
  const posts = `${CHAT}.includes(${js(`CI is running for ${name}.`)})`;
  await pg.until(posts, 5000);
  await waitFn(async () => (await hlStatus(c, 'wc-h1')) !== 'working', 5000, 100);
  await mobile(pg, false);
  try {
    await loadApp(c, '#/desk/wc-h1');
    if ((await pg.until(`!!document.querySelector('#screen #pane-input') && ${posts}`, 5000)).timeout)
      throw env('no chat');
    await key(c, 'k', 'KeyK', 75);
    await key(c, 'r', 'KeyR', 82);
    await pg.S('Input.insertText', { text: 'draft' });
    const seen: string[] = [await pg.ev(now)];
    await esc(3);
    seen.push(await pg.ev(now));
    for (const [what, act] of open) {
      await act();
      await pg.until(`${now}.endsWith(',${what}')`, 2000);
      await sleep(100); // the focus moved into it
      seen.push(await pg.ev(now));
      await esc();
      await pg.until(`!${now}.endsWith(',${what}')`, 2000);
      seen.push(await pg.ev(now));
    }
    await esc();
    seen.push(await pg.ev(now));
    await pg.ev(
      `(() => { const t = document.getElementById('pane-input'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
    await key(c, 'i', 'KeyI', 73);
    await pg.S('Input.insertText', { text: 'think' });
    await key(c, 'Enter', 'Enter', 13);
    await waitFn(async () => (await hlStatus(c, 'wc-h1')) === 'working', 3000, 50);
    await pg.until(`!document.getElementById('pane-input').value`, 3000);
    await pg.ev(`document.querySelector('#chat-log .chat-assistant .chat-reply').click()`);
    seen.push(await pg.ev(now));
    await esc();
    seen.push(await pg.ev(now));
    await esc();
    seen.push(await pg.ev(now));
    await key(c, 'i', 'KeyI', 73);
    await esc();
    await pg.until(`!!document.getElementById('pane-input').value`, 5000);
    seen.push(await pg.ev(now));
    const want = [
      ...['draft,in,reply', 'draft,reply'],
      ...open.flatMap(([what]) => [`draft,reply,${what}`, 'draft,reply']),
      ...['draft', 'in,reply', 'reply', '', 'think,in'],
    ];
    result(
      c,
      seen.join(' | ') === want.join(' | '),
      'H20',
      seen.join(' | '),
      "1280px, on wc-h1, a reply with a draft: Escape held leaves the composer; the next ones close a post's menu, the ? dialog and a topic's " +
        'view, the reply staying; the next drops the reply, the draft kept. A message just sent, then a reply begun: Escape leaves the ' +
        'composer, drops the reply, and back in the composer takes the message back',
    );
  } finally {
    // not taken back: it would think on
    if ((await hlStatus(c, 'wc-h1')) === 'working') await api(c, 'POST', '/api/orchestrators/wc-h1/interrupt');
    await pg.ev(`['herdr_drafts', 'herdr_draft_quotes'].map((k) => localStorage.removeItem(k)), 1`);
    await mobile(pg, true);
  }
}

/** H7: the preview restarts: wc-h1 comes back on the same session, its chat still there. */
export async function h7(c: Ctx) {
  const { pg } = c;
  if (!c.preview) throw env('no preview record: H7 restarts the preview');
  await hlDesk(c, 'wc-h1');
  const tag = `wc-h7-${Date.now() % 100000}`;
  await compose(c, tag);
  if ((await pg.until(`${CHAT}.includes(${js(`echo: ${tag}`)})`, 5000)).timeout) throw env(`no reply to ${tag}`);
  const before = (await hlTranscript(c, 'wc-h1')).sessionId;
  await previewCtl(c.preview, 'stop');
  await previewCtl(c.preview, 'start');
  const back = await waitFn(async () => ['idle', 'done'].includes((await hlStatus(c, 'wc-h1')) ?? ''), 10_000, 300);
  const after = (await hlTranscript(c, 'wc-h1')).sessionId;
  const chat = await pg.until(
    `${CHAT}.includes(${js(`echo: ${tag}`)}) && document.getElementById('conn-dot').classList.contains('connected')`,
    20_000,
    300,
  );
  result(
    c,
    !back.timeout && !!before && before === after && !chat.timeout,
    'H7',
    `back=${ms(back)},session=${before === after ? 'same' : `${before}->${after}`},chat=${ms(chat)}`,
    'preview stop + start: wc-h1 running again within 10s on the same session id; the page reconnects and its chat still has the earlier reply within 20s',
  );
}
