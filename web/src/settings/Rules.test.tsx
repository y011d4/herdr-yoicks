// @vitest-environment happy-dom
// A Desk's Rules sheet (settings/Rules.tsx): its local.md in the editor, the draft kept on the device, a save naming
// the rev it edits, the 409 when the file changed meanwhile, the preview and the bundled rules, and Reload.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { MantineProvider } from '@mantine/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { getDraft, pruneDrafts, rulesDraftKey } from '../shared/drafts.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState } from '../shared/store.ts';
import { theme } from '../theme.ts';
import type { AppState, RulesResponse } from '../types.ts';
import { closeRules, importsOutside, onRulesReload, openRules, RulesSheet, rulesText } from './Rules.tsx';
import { rules as recorded, rulesConflict, rulesSaved, state } from '../../test/contract.gen.ts';
import { fire, render } from '../../test/render.ts';

interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}`.includes(match));
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  r.answered = true;
  await act(async () => { r.answer(status, body); await flush(); });
}
const puts = () => reqs.filter((q) => q.method === 'PUT').map((q) => q.body);

let unmount: () => Promise<void>;
let container: HTMLElement;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const input = () => $<HTMLTextAreaElement>('#rules-input');
const save = () => $<HTMLButtonElement>('#rules-save');
const type = (value: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input()), 'value')!.set!.call(input(), value);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
// Edit / Preview, inside Your rules; and the two files' tabs
const tab = (value: string): Promise<void> => fire(() => $(`#rules-view input[value=${value}]`).click());
const file = (value: string): Promise<void> => fire(() => $(`#rules-files-tab-${value}`).click());
// the recorded State's "personal" (running, idle) and "work" (stopped)
const withStale = (stale: boolean): AppState => {
  const s = structuredClone(state);
  s.orchestrators[0].headless.rulesStale = stale;
  return s;
};
/** Opens `name`'s sheet and answers its read. */
async function open(name = 'personal', r: RulesResponse = recorded): Promise<void> {
  await fire(() => openRules(name));
  await answer(`GET /api/orchestrators/${name}/rules`, r);
}

beforeEach(async () => {
  reqs = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  clearToasts();
  setAppState(withStale(false));
  ({ container, unmount } = await render(<RulesSheet />));
});
afterEach(async () => {
  await fire(() => closeRules());
  await unmount();
  vi.unstubAllGlobals();
});

describe('the text', () => {
  it('is stored with LF line ends and a newline at the end', () => {
    assert.deepEqual(['', 'a', 'a\n', 'a\r\nb'].map(rulesText), ['', 'a\n', 'a\n', 'a\nb\n']);
  });
  it('tells an import from outside the directory', () => {
    for (const t of ['@/etc/passwd', 'see @~/notes.md', 'x\n  @../other/rules.md\n']) assert.ok(importsOutside(t), t);
    for (const t of ['@inside.md', 'mail me@example.com', 'a @ b', '@rules.md and @./local.md']) assert.ok(!importsOutside(t), t);
  });
});

describe('the Rules sheet', () => {
  it('shows nothing until opened; opened, its Desk\'s local.md in the editor, Save off until it is edited', async () => {
    assert.equal(container.querySelector('#rules-input'), null);
    await fire(() => openRules('personal'));
    assert.ok(input().disabled && save().disabled, 'until it has loaded');
    await answer('GET /api/orchestrators/personal/rules', recorded);
    assert.equal(input().value, recorded.local);
    assert.ok(!input().disabled && !input().readOnly && save().disabled);
    assert.match(container.textContent!, /Rules · Personal/);
    assert.equal(container.querySelector('#rules-stale'), null, 'its child read these');
    assert.match($('#rules-note').textContent!, /^Yours: Yoicks never changes this file/);
  });

  it('saves what is typed, naming the rev it read; the draft is kept until then', async () => {
    await open();
    await type('Answer in French.');
    assert.ok(!save().disabled);
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\nAnswer in French.`);
    assert.match($('#rules-note').textContent!, /^Unsaved draft, kept on this device/);
    await fire(() => save().click());
    assert.deepEqual(puts(), [{ text: 'Answer in French.\n', baseRev: recorded.rev }]);
    assert.ok(save().disabled, 'while it saves');
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
    assert.equal(input().value, 'Answer in French.\n');
    assert.equal(getDraft(rulesDraftKey('personal')), '', 'saved: no draft');
    assert.ok(save().disabled);
    assert.match($('#rules-note').textContent!, /^Saved\. /);
    assert.deepEqual(getToasts(), [], 'no toast: it would lie over Save');
    // the next save names the rev the first one made
    await type('Answer in German.\n');
    await fire(() => save().click());
    assert.deepEqual(puts()[1], { text: 'Answer in German.\n', baseRev: rulesSaved.rev });
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
  });

  it('typing the file\'s own text again leaves no draft', async () => {
    await open();
    await type('x');
    await type(recorded.local);
    assert.equal(getDraft(rulesDraftKey('personal')), '');
    assert.ok(save().disabled);
  });

  it('a draft comes back on the next open, on the rev it began at, and a State with its Desk keeps it', async () => {
    await open();
    await type('a draft');
    await fire(() => closeRules());
    assert.equal(container.querySelector('#rules-input'), null);
    pruneDrafts(withStale(false));
    // the file moved on meanwhile (edited on the PC): the save still names the draft's rev, so the bridge can tell
    await open('personal', { ...recorded, local: 'edited on the PC\n', rev: 'ffff000011112222' });
    assert.equal(input().value, 'a draft');
    assert.ok(!save().disabled);
    await fire(() => save().click());
    assert.deepEqual(puts(), [{ text: 'a draft\n', baseRev: recorded.rev }]);
    await answer('PUT /api/orchestrators/personal/rules', rulesConflict, 409);
  });

  it('a 409 asks which to keep: the PC\'s loads it; mine saves over that rev', async () => {
    await open();
    await type('mine');
    await fire(() => save().click());
    await answer('PUT /api/orchestrators/personal/rules', rulesConflict, 409);
    assert.match($('#rules-conflict').textContent!, /changed on the PC/);
    assert.ok(save().disabled, 'no plain Save while it asks');
    assert.equal(input().value, 'mine', 'what was typed stays');
    await fire(() => $('#rules-mine').click());
    assert.deepEqual(puts()[1], { text: 'mine\n', baseRev: rulesConflict.rev });
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
    assert.equal(container.querySelector('#rules-conflict'), null);
    assert.equal(getDraft(rulesDraftKey('personal')), '');

    await type('mine again');
    await fire(() => save().click());
    await answer('PUT /api/orchestrators/personal/rules', rulesConflict, 409);
    // the PC's, once what was typed is on the clipboard
    const copied: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: async (t: string) => { copied.push(t); } } });
    await fire(() => $('#rules-theirs').click());
    assert.deepEqual(copied, ['mine again']);
    assert.equal(input().value, rulesConflict.local);
    assert.equal(container.querySelector('#rules-conflict'), null);
    assert.ok(save().disabled, 'the file\'s own text: nothing to save');
    assert.equal(getDraft(rulesDraftKey('personal')), '');
    await type('on top of theirs');
    await fire(() => save().click());
    assert.deepEqual(puts()[3], { text: 'on top of theirs\n', baseRev: rulesConflict.rev });
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
  });

  it('without a clipboard (plain HTTP) the PC\'s is loaded only once mine is given up by name', async () => {
    await open();
    await type('mine');
    await fire(() => save().click());
    await answer('PUT /api/orchestrators/personal/rules', rulesConflict, 409);
    vi.stubGlobal('navigator', {}); // no navigator.clipboard, as over plain HTTP
    await fire(() => $('#rules-theirs').click());
    assert.equal(input().value, 'mine', 'nothing is thrown away unasked');
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\nmine`);
    assert.match($('#rules-conflict').textContent!, /could not be copied to the clipboard/);
    assert.equal(container.querySelector('#rules-theirs'), null);
    await fire(() => $('#rules-discard').click());
    assert.equal(input().value, rulesConflict.local);
    assert.equal(getDraft(rulesDraftKey('personal')), '');
    assert.equal(container.querySelector('#rules-conflict'), null);
  });

  it('what is typed while a save is on its way stays, as a draft on the new rev', async () => {
    await open();
    await type('first');
    await fire(() => save().click());
    await type('first, and more');
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
    assert.equal(input().value, 'first, and more');
    assert.equal(getDraft(rulesDraftKey('personal')), `${rulesSaved.rev}\nfirst, and more`);
    assert.ok(!save().disabled);
    assert.match($('#rules-note').textContent!, /^Unsaved draft/);
    await fire(() => save().click());
    assert.deepEqual(puts()[1], { text: 'first, and more\n', baseRev: rulesSaved.rev });
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
  });

  it('a save answered after the sheet closed settles its own draft only', async () => {
    await open();
    await type('sent');
    await fire(() => save().click());
    await fire(() => closeRules());
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
    assert.equal(getDraft(rulesDraftKey('personal')), '', 'what it saved is no draft any more');
    // …but not one typed since, in a sheet opened again
    await open();
    await type('sent');
    await fire(() => save().click());
    await fire(() => closeRules());
    await open('personal', recorded);
    await type('typed since');
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\ntyped since`);
  });

  it('undone to the file\'s text while a save is on its way, and closed: the undo is still a draft', async () => {
    await open();
    await type('changed');
    await fire(() => save().click());
    await type(recorded.local); // back to what the file had
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\n${recorded.local}`);
    await fire(() => closeRules());
    await answer('PUT /api/orchestrators/personal/rules', rulesSaved);
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\n${recorded.local}`, 'not the draft that save sent: kept');
    // opened again, the file is what was saved and the draft what was undone to
    await open('personal', { ...recorded, local: 'changed\n', rev: rulesSaved.rev });
    assert.equal(input().value, recorded.local);
    assert.ok(!save().disabled);
  });

  it('a draft that is the file but for its final newline is no draft on the next open', async () => {
    localStorage.setItem('herdr_drafts', JSON.stringify({ [rulesDraftKey('personal')]: 'old-rev\nAnswer in Japanese.' }));
    await open(); // the recorded file: 'Answer in Japanese.\n'
    assert.equal(input().value, recorded.local);
    assert.equal(getDraft(rulesDraftKey('personal')), '');
    assert.ok(save().disabled);
  });

  it('typed on while Load the PC\'s copies: nothing is replaced', async () => {
    await open();
    await type('mine');
    await fire(() => save().click());
    await answer('PUT /api/orchestrators/personal/rules', rulesConflict, 409);
    let copied!: () => void;
    vi.stubGlobal('navigator', { clipboard: { writeText: () => new Promise<void>((r) => { copied = r; }) } });
    await fire(() => $('#rules-theirs').click());
    await type('mine, and more');
    await act(async () => { copied(); await flush(); });
    assert.equal(input().value, 'mine, and more');
    assert.ok($('#rules-conflict'), 'the choice is still there');
  });

  it('a 200 whose answer was cut off is no save to go on from', async () => {
    await open();
    await type('x');
    await fire(() => save().click());
    await answer('PUT /api/orchestrators/personal/rules', {});
    assert.match($('#rules-error').textContent!, /answer was cut off/);
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\nx`, 'the draft stays');
  });

  it('another failure shows its message and keeps the text', async () => {
    await open();
    await type('x');
    await fire(() => save().click());
    await answer('PUT /api/orchestrators/personal/rules', { error: { code: 'invalid_params', message: 'text is over 64 KB' } }, 400);
    assert.equal($('#rules-error').textContent, 'text is over 64 KB');
    assert.equal(input().value, 'x');
    assert.ok(!save().disabled);
  });

  it('a local.md that is a link is read only, and a draft from before is left stored', async () => {
    await open();
    await type('a draft');
    await fire(() => closeRules());
    await open('personal', { ...recorded, editable: false });
    assert.equal(input().value, recorded.local);
    assert.ok(input().readOnly && save().disabled);
    assert.match($('#rules-note').textContent!, /link to another file/);
    assert.equal(getDraft(rulesDraftKey('personal')), `${recorded.rev}\na draft`);
  });

  it('warns of an import from outside the directory', async () => {
    await open();
    await type('see @~/notes.md');
    assert.match($('#rules-note').textContent!, /doesn’t load those/);
  });

  it('previews what is typed, and shows the bundled rules; the text stays in the editor', async () => {
    await open();
    await type('# Mine\n\n- **bold** <b>not html</b>');
    await tab('preview');
    const preview = $('#rules-preview');
    assert.equal(preview.querySelector('h1')!.textContent, 'Mine');
    assert.equal(preview.querySelector('strong')!.textContent, 'bold');
    assert.equal(preview.querySelector('b'), null, 'the text is escaped');
    // a heading with a line separator in it once never ended (transcript.ts's blocks)
    await tab('edit');
    await type('# a\u2028b\n\nnext');
    await tab('preview');
    assert.match($('#rules-preview').textContent!, /next/);
    await file('builtin');
    assert.equal($('#rules-builtin h1').textContent, 'Orchestrator rules');
    assert.match($('#rules-builtin').textContent!, /From Yoicks, not yours to edit/);
    await file('local');
    await tab('edit');
    assert.equal(input().value, '# a\u2028b\n\nnext');
  });

  it('the two files are two tabs: Edit, Preview and Save are your rules’ alone, and a line says how the two combine', async () => {
    await open();
    assert.deepEqual([...container.querySelectorAll('[role=tab]')].map((t) => t.textContent), ['Your ruleslocal.md', 'Built-in rulesrules.md · read only']);
    assert.match($('#rules-both').textContent!, /CLAUDE\.md loads both: built-in rules first, then yours/);
    const mine = $('#rules-files-panel-local'), theirs = $('#rules-files-panel-builtin');
    assert.ok(mine.contains($('#rules-view')) && mine.contains(save()) && mine.contains(input()), 'the editor’s controls sit in its own tab');
    assert.deepEqual([...container.querySelectorAll<HTMLInputElement>('#rules-view input')].map((i) => i.value), ['edit', 'preview']);
    await type('typed');
    await file('builtin');
    assert.equal(mine.style.display, 'none');
    assert.ok(theirs.style.display !== 'none' && !theirs.querySelector('textarea, button'), 'nothing to edit or save there');
    assert.ok($('#rules-both'), 'the line stays over either file');
    await file('local');
    assert.ok(mine.style.display !== 'none' && input().value === 'typed', 'what was typed is still there');
  });

  it('a text read while the built-in rules are on show still reaches the editor', async () => {
    await fire(() => openRules('personal'));
    await file('builtin');
    await answer('GET /api/orchestrators/personal/rules', { ...recorded, local: '# Loaded\n' });
    assert.equal($('#rules-builtin h1').textContent, 'Orchestrator rules');
    await file('local');
    assert.equal(input().value, '# Loaded\n');
  });

  // The tests' provider (render.ts: env "test") never uses React's Activity, so the case above passes whatever the
  // Tabs' keepMountedMode is. Under the provider as the app has it, Mantine's default would hide the panel in an
  // Activity, which takes the editor's ref away while the other tab shows.
  it('…under Mantine as the app runs it too: the hidden tab keeps the editor’s ref (no Activity)', async () => {
    await unmount();
    const portal = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'modal-root' }));
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(<MantineProvider theme={theme} forceColorScheme="dark" withCssVariables={false} withGlobalClasses={false}><RulesSheet /></MantineProvider>));
    unmount = () => act(async () => { root.unmount(); host.remove(); portal.remove(); });
    const q = <T extends HTMLElement = HTMLElement>(sel: string): T => portal.querySelector<T>(sel)!;
    await fire(() => openRules('personal'));
    await fire(() => q('#rules-files-tab-builtin').click());
    assert.equal(q('#rules-files-panel-local').style.display, 'none');
    await answer('GET /api/orchestrators/personal/rules', { ...recorded, local: '# Loaded\n' });
    await fire(() => q('#rules-files-tab-local').click());
    assert.equal(q<HTMLTextAreaElement>('#rules-input').value, '# Loaded\n');
  });

  it('a read that failed says so over either file, not on Your rules alone', async () => {
    await fire(() => openRules('personal'));
    await file('builtin');
    await answer('GET /api/orchestrators/personal/rules', { error: { code: 'error', message: 'bridge restarting' } }, 502);
    const error = $('#rules-error');
    assert.equal(error.textContent, 'bridge restarting');
    assert.ok(!$('#rules-files-panel-local').contains(error) && !$('#rules-files-panel-builtin').contains(error), 'outside the panels: on show whichever tab is');
    await file('local');
    assert.equal($('#rules-error').textContent, 'bridge restarting');
  });

  it('the note under the editor takes the phone’s safe area: its padding is in classes, none inline to beat them', async () => {
    await open();
    const note = $('#rules-note');
    assert.ok(note.classList.contains('pb-[calc(var(--safe-bottom)+8px)]') && note.classList.contains('pt-2'));
    assert.ok(!/padding-(block|top|bottom)/.test(note.getAttribute('style') ?? ''), `inline: ${note.getAttribute('style')}`);
  });

  it('the preview follows a text put in the editor while it is on show', async () => {
    await fire(() => openRules('personal'));
    await tab('preview'); // before it has loaded
    await answer('GET /api/orchestrators/personal/rules', { ...recorded, local: '# Loaded\n' });
    assert.equal($('#rules-preview h1').textContent, 'Loaded');
  });

  it('while its child runs on older rules, offers Reload: the sheet closes and the Desk reloads', async () => {
    setAppState(withStale(true));
    const reloaded: string[] = [];
    onRulesReload((name) => { reloaded.push(name); });
    await open();
    assert.match($('#rules-stale').textContent!, /hasn’t read this version yet/);
    await type('x');
    assert.equal(container.querySelector('#rules-stale'), null, 'not over an unsaved edit');
    await type(recorded.local);
    // mid-turn the bridge would refuse: not offered until the turn has ended
    const s = withStale(true);
    s.orchestrators[0].headless.status = 'working';
    await act(async () => setAppState(s));
    assert.ok($<HTMLButtonElement>('#rules-reload').disabled);
    assert.match($('#rules-stale').textContent!, /once its turn has ended/);
    await act(async () => setAppState(withStale(true)));
    await fire(() => $('#rules-reload').click());
    assert.deepEqual(reloaded, ['personal']);
    assert.equal(container.querySelector('#rules-input'), null);
    onRulesReload(() => {});
  });

  it('opened while its Desk was stopped, it offers Reload once that Desk runs on older rules', async () => {
    const s = withStale(false);
    s.orchestrators[1].paneId = null;
    setAppState(s);
    await open('work');
    assert.equal(container.querySelector('#rules-stale'), null);
    s.orchestrators[1] = { ...s.orchestrators[1], paneId: 'hl:work', headless: { ...s.orchestrators[1].headless, status: 'idle', rulesStale: true } };
    await act(async () => setAppState({ ...s }));
    assert.ok(!$<HTMLButtonElement>('#rules-reload').disabled);
  });

  it('a stopped Desk has no Reload (it reads them at its Start)', async () => {
    const s = withStale(true);
    s.orchestrators[1].headless.rulesStale = true; // never, while stopped; nothing shows even so
    setAppState(s);
    await open('work');
    assert.equal(container.querySelector('#rules-stale'), null);
    assert.match(container.textContent!, /Rules · work/);
  });

  it('opens on a history entry of its own: Back closes it, and a close takes the entry back off', async () => {
    await open();
    assert.ok(typeof history.state?.rulesSheet === 'number');
    const back = vi.spyOn(history, 'back');
    await fire(() => $('#btn-rules-close').click());
    assert.equal(container.querySelector('#rules-input'), null);
    assert.equal(back.mock.calls.length, 1, 'its entry is taken off');
    // the phone's Back, off its entry: closed, and no second Back
    history.replaceState(null, '');
    await open();
    const mark = history.state.rulesSheet;
    history.replaceState(null, ''); // as after Back: its entry is no longer the one on show
    await fire(() => dispatchEvent(new PopStateEvent('popstate')));
    assert.equal(container.querySelector('#rules-input'), null);
    assert.equal(back.mock.calls.length, 1);
    // Forward onto its entry (or Back to it from a screen opened over it): it shows again
    history.replaceState({ rulesSheet: mark }, '');
    await fire(() => dispatchEvent(new PopStateEvent('popstate')));
    await answer('GET /api/orchestrators/personal/rules', recorded);
    assert.equal(input().value, recorded.local);
    // closed, it has no opener to give the focus back to: ⚙, where it is reached from
    const menu = document.body.appendChild(Object.assign(document.createElement('button'), { id: 'btn-settings' }));
    await fire(() => $('#btn-rules-close').click());
    assert.ok(document.activeElement === menu, 'the focus is on ⚙');
    menu.remove();
    back.mockRestore();
  });

  it('gives the focus back to what opened it', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    await open();
    await fire(() => $('#btn-rules-close').click());
    assert.ok(document.activeElement === opener, 'the focus is back on the opener');
    opener.remove();
  });
});
