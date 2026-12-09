// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi, type MockInstance } from 'vitest';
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
const GET = 'GET /api/orchestrators/personal/rules';
const PUT = 'PUT /api/orchestrators/personal/rules';
const puts = () => reqs.filter((q) => q.method === 'PUT').map((q) => q.body);
const draft = () => getDraft(rulesDraftKey('personal'));

let unmount: () => Promise<void>;
let container: HTMLElement;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const input = () => $<HTMLTextAreaElement>('#rules-input');
const save = () => $<HTMLButtonElement>('#rules-save');
const note = () => $('#rules-note').textContent!;
const click = (sel: string) => fire(() => $(sel).click());
const type = (value: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input()), 'value')!.set!.call(input(), value);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
// Edit / Preview, inside Your rules; and the two files' tabs
const tab = (value: string): Promise<void> => click(`#rules-view input[value=${value}]`);
const file = (value: string): Promise<void> => click(`#rules-files-tab-${value}`);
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
async function typeAndSave(text: string): Promise<void> {
  await open();
  await type(text);
  await click('#rules-save');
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

describe('rulesText', () => {
  for (const [text, want] of [['', ''], ['a', 'a\n'], ['a\n', 'a\n'], ['a\r\nb', 'a\nb\n']] as const) {
    it(`stores ${JSON.stringify(text)} as ${JSON.stringify(want)}`, () => assert.equal(rulesText(text), want));
  }
});

describe('importsOutside', () => {
  for (const t of ['@/etc/passwd', 'see @~/notes.md', 'x\n  @../other/rules.md\n']) {
    it(`finds an import from outside the directory in ${JSON.stringify(t)}`, () => assert.ok(importsOutside(t)));
  }
  for (const t of ['@inside.md', 'mail me@example.com', 'a @ b', '@rules.md and @./local.md']) {
    it(`finds none in ${JSON.stringify(t)}`, () => assert.ok(!importsOutside(t)));
  }
});

describe('the Rules sheet', () => {
  it('shows nothing until opened', () => {
    assert.ok(container.querySelector('#rules-input') === null);
  });

  it('holds the editor and Save off until its read lands', async () => {
    await fire(() => openRules('personal'));
    assert.ok(input().disabled && save().disabled);
  });

  it('shows its Desk’s local.md, Save off until it is edited', async () => {
    await open();
    assert.equal(input().value, recorded.local);
    assert.ok(!input().disabled && !input().readOnly && save().disabled);
    assert.match(note(), /^Yours: Yoicks never changes this file/);
  });

  for (const [name, title] of [['personal', 'Rules · Personal'], ['work', 'Rules · work']] as const) {
    it(`is titled ${title}`, async () => {
      await open(name);
      assert.match(container.textContent!, new RegExp(title));
    });
  }

  it('shows a local.md that is a link read only, saying why', async () => {
    await open('personal', { ...recorded, editable: false });
    assert.equal(input().value, recorded.local);
    assert.ok(input().readOnly && save().disabled);
    assert.match(note(), /link to another file/);
  });

  it('warns of an import from outside the directory', async () => {
    await open();
    await type('see @~/notes.md');
    assert.match(note(), /doesn’t load those/);
  });

  it('pads the note under the editor by class for the phone’s safe area, none inline to beat it', async () => {
    await open();
    const n = $('#rules-note');
    assert.ok(n.classList.contains('pb-[calc(var(--safe-bottom)+8px)]') && n.classList.contains('pt-2'));
    assert.ok(!/padding-(block|top|bottom)/.test(n.getAttribute('style') ?? ''), `inline: ${n.getAttribute('style')}`);
  });

  it('gives the focus back to what opened it', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    await open();
    await click('#btn-rules-close');
    assert.ok(document.activeElement === opener, 'the focus is back on the opener');
    opener.remove();
  });
});

describe('what is typed', () => {
  it('is kept as a draft on the rev it read', async () => {
    await open();
    await type('Answer in French.');
    assert.ok(!save().disabled);
    assert.equal(draft(), `${recorded.rev}\nAnswer in French.`);
    assert.match(note(), /^Unsaved draft, kept on this device/);
  });

  it('leaves no draft when it is the file’s own text again', async () => {
    await open();
    await type('x');
    await type(recorded.local);
    assert.equal(draft(), '');
    assert.ok(save().disabled);
  });

  it('comes back on the next open through a State with its Desk, to save over the rev it began at', async () => {
    await open();
    await type('a draft');
    await fire(() => closeRules());
    assert.ok(container.querySelector('#rules-input') === null);
    pruneDrafts(withStale(false));
    // the file moved on meanwhile (edited on the PC): the save still names the draft's rev, so the bridge can tell
    await open('personal', { ...recorded, local: 'edited on the PC\n', rev: 'ffff000011112222' });
    assert.equal(input().value, 'a draft');
    assert.ok(!save().disabled);
    await click('#rules-save');
    assert.deepEqual(puts(), [{ text: 'a draft\n', baseRev: recorded.rev }]);
  });

  it('is no draft on the next open where it is the file but for its final newline', async () => {
    localStorage.setItem('herdr_drafts', JSON.stringify({ [rulesDraftKey('personal')]: 'old-rev\nAnswer in Japanese.' }));
    await open(); // the recorded file: 'Answer in Japanese.\n'
    assert.equal(input().value, recorded.local);
    assert.equal(draft(), '');
    assert.ok(save().disabled);
  });

  it('stays a stored draft while local.md is a link', async () => {
    await open();
    await type('a draft');
    await fire(() => closeRules());
    await open('personal', { ...recorded, editable: false });
    assert.equal(draft(), `${recorded.rev}\na draft`);
  });
});

describe('a save', () => {
  it('sends the text as stored, naming the rev it read', async () => {
    await typeAndSave('Answer in French.');
    assert.deepEqual(puts(), [{ text: 'Answer in French.\n', baseRev: recorded.rev }]);
  });

  it('holds Save while it is on its way', async () => {
    await typeAndSave('Answer in French.');
    assert.ok(save().disabled);
  });

  it('is said in the sheet, no draft left, no toast', async () => {
    await typeAndSave('Answer in French.');
    await answer(PUT, rulesSaved);
    assert.equal(input().value, 'Answer in French.\n');
    assert.equal(draft(), '');
    assert.ok(save().disabled);
    assert.match(note(), /^Saved\. /);
    assert.deepEqual(getToasts(), [], 'a toast would lie over Save');
  });

  it('names the rev the last save made', async () => {
    await typeAndSave('Answer in French.');
    await answer(PUT, rulesSaved);
    await type('Answer in German.\n');
    await click('#rules-save');
    assert.deepEqual(puts()[1], { text: 'Answer in German.\n', baseRev: rulesSaved.rev });
  });

  it('keeps what is typed while it is on its way, a draft on the new rev', async () => {
    await typeAndSave('first');
    await type('first, and more');
    await answer(PUT, rulesSaved);
    assert.equal(input().value, 'first, and more');
    assert.equal(draft(), `${rulesSaved.rev}\nfirst, and more`);
    assert.ok(!save().disabled);
    assert.match(note(), /^Unsaved draft/);
    await click('#rules-save');
    assert.deepEqual(puts()[1], { text: 'first, and more\n', baseRev: rulesSaved.rev });
  });

  it('answered after the sheet closed settles the draft it sent', async () => {
    await typeAndSave('sent');
    await fire(() => closeRules());
    await answer(PUT, rulesSaved);
    assert.equal(draft(), '');
  });

  it('answered after the sheet closed leaves a draft typed since in a sheet opened again', async () => {
    await typeAndSave('sent');
    await fire(() => closeRules());
    await open('personal', recorded);
    await type('typed since');
    await answer(PUT, rulesSaved);
    assert.equal(draft(), `${recorded.rev}\ntyped since`);
  });

  it('answered after the sheet closed leaves an undo to the file’s text, typed meanwhile, a draft', async () => {
    await typeAndSave('changed');
    await type(recorded.local); // back to what the file had
    assert.equal(draft(), `${recorded.rev}\n${recorded.local}`);
    await fire(() => closeRules());
    await answer(PUT, rulesSaved);
    assert.equal(draft(), `${recorded.rev}\n${recorded.local}`, 'not the draft that save sent: kept');
    // opened again, the file is what was saved and the draft what was undone to
    await open('personal', { ...recorded, local: 'changed\n', rev: rulesSaved.rev });
    assert.equal(input().value, recorded.local);
    assert.ok(!save().disabled);
  });

  it('whose 200 was cut off is no save to go on from, the draft kept', async () => {
    await typeAndSave('x');
    await answer(PUT, {});
    assert.match($('#rules-error').textContent!, /answer was cut off/);
    assert.equal(draft(), `${recorded.rev}\nx`);
  });

  it('that failed says why, the text kept', async () => {
    await typeAndSave('x');
    await answer(PUT, { error: { code: 'invalid_params', message: 'text is over 64 KB' } }, 400);
    assert.equal($('#rules-error').textContent, 'text is over 64 KB');
    assert.equal(input().value, 'x');
    assert.ok(!save().disabled);
  });
});

describe('after a 409', () => {
  const conflicted = async (text = 'mine'): Promise<void> => {
    await typeAndSave(text);
    await answer(PUT, rulesConflict, 409);
  };
  const clipboard = (writeText: (t: string) => Promise<void>) => vi.stubGlobal('navigator', { clipboard: { writeText } });
  const noClipboard = async (): Promise<void> => {
    await conflicted();
    vi.stubGlobal('navigator', {}); // no navigator.clipboard, as over plain HTTP
    await click('#rules-theirs');
  };

  it('the sheet asks which to keep, what was typed staying, with no plain Save', async () => {
    await conflicted();
    assert.match($('#rules-conflict').textContent!, /changed on the PC/);
    assert.ok(save().disabled);
    assert.equal(input().value, 'mine');
  });

  it('Overwrite with mine saves over the PC’s rev', async () => {
    await conflicted();
    await click('#rules-mine');
    assert.deepEqual(puts()[1], { text: 'mine\n', baseRev: rulesConflict.rev });
    await answer(PUT, rulesSaved);
    assert.ok(container.querySelector('#rules-conflict') === null);
    assert.equal(draft(), '');
  });

  it('Load the PC’s copies what was typed to the clipboard, then loads it', async () => {
    await conflicted('mine again');
    const copied: string[] = [];
    clipboard(async (t) => { copied.push(t); });
    await click('#rules-theirs');
    assert.deepEqual(copied, ['mine again']);
    assert.equal(input().value, rulesConflict.local);
    assert.ok(container.querySelector('#rules-conflict') === null);
    assert.ok(save().disabled, 'the file\'s own text: nothing to save');
    assert.equal(draft(), '');
  });

  it('a save after Load the PC’s names its rev', async () => {
    await conflicted();
    clipboard(async () => {});
    await click('#rules-theirs');
    await type('on top of theirs');
    await click('#rules-save');
    assert.deepEqual(puts()[1], { text: 'on top of theirs\n', baseRev: rulesConflict.rev });
  });

  it('Load the PC’s replaces nothing typed while it copies', async () => {
    await conflicted();
    let copied!: () => void;
    clipboard(() => new Promise<void>((r) => { copied = r; }));
    await click('#rules-theirs');
    await type('mine, and more');
    await act(async () => { copied(); await flush(); });
    assert.equal(input().value, 'mine, and more');
    assert.ok($('#rules-conflict'), 'the choice is still there');
  });

  it('Load the PC’s without a clipboard (plain HTTP) throws nothing away, asking to discard by name', async () => {
    await noClipboard();
    assert.equal(input().value, 'mine');
    assert.equal(draft(), `${recorded.rev}\nmine`);
    assert.match($('#rules-conflict').textContent!, /could not be copied to the clipboard/);
    assert.ok(container.querySelector('#rules-theirs') === null);
  });

  it('Discard mine loads the PC’s', async () => {
    await noClipboard();
    await click('#rules-discard');
    assert.equal(input().value, rulesConflict.local);
    assert.equal(draft(), '');
    assert.ok(container.querySelector('#rules-conflict') === null);
  });
});

describe('the preview', () => {
  it('shows what is typed as markdown, escaped', async () => {
    await open();
    await type('# Mine\n\n- **bold** <b>not html</b>');
    await tab('preview');
    const preview = $('#rules-preview');
    assert.equal(preview.querySelector('h1')!.textContent, 'Mine');
    assert.equal(preview.querySelector('strong')!.textContent, 'bold');
    assert.equal(preview.querySelector('b'), null);
  });

  it('ends a heading with a line separator in it (transcript.ts’s blocks once never did)', async () => {
    await open();
    await type('# a b\n\nnext');
    await tab('preview');
    assert.match($('#rules-preview').textContent!, /next/);
  });

  it('leaves the text in the editor', async () => {
    await open();
    await type('# a b\n\nnext');
    await tab('preview');
    await tab('edit');
    assert.equal(input().value, '# a b\n\nnext');
  });

  it('follows a text put in the editor while it is on show', async () => {
    await fire(() => openRules('personal'));
    await tab('preview'); // before it has loaded
    await answer(GET, { ...recorded, local: '# Loaded\n' });
    assert.equal($('#rules-preview h1').textContent, 'Loaded');
  });
});

describe('the two files', () => {
  it('are a tab each', async () => {
    await open();
    assert.deepEqual([...container.querySelectorAll('[role=tab]')].map((t) => t.textContent), ['Your ruleslocal.md', 'Built-in rulesrules.md · read only']);
  });

  it('are said to combine, over either one', async () => {
    await open();
    assert.match($('#rules-both').textContent!, /CLAUDE\.md loads both: built-in rules first, then yours/);
    await file('builtin');
    assert.ok($('#rules-both'));
  });

  it('have Edit, Preview and Save in Your rules alone', async () => {
    await open();
    const mine = $('#rules-files-panel-local');
    assert.ok(mine.contains($('#rules-view')) && mine.contains(save()) && mine.contains(input()));
    assert.deepEqual([...container.querySelectorAll<HTMLInputElement>('#rules-view input')].map((i) => i.value), ['edit', 'preview']);
  });

  it('show the bundled rules in Built-in rules, nothing there to edit or save', async () => {
    await open();
    await file('builtin');
    assert.equal($('#rules-files-panel-local').style.display, 'none');
    const theirs = $('#rules-files-panel-builtin');
    assert.ok(theirs.style.display !== 'none' && !theirs.querySelector('textarea, button'));
    assert.equal($('#rules-builtin h1').textContent, 'Orchestrator rules');
    assert.match($('#rules-builtin').textContent!, /From Yoicks, not yours to edit/);
  });

  it('keep what was typed in Your rules while Built-in rules shows', async () => {
    await open();
    await type('typed');
    await file('builtin');
    await file('local');
    assert.ok($('#rules-files-panel-local').style.display !== 'none' && input().value === 'typed');
  });

  it('take a read landing while Built-in rules shows into the editor', async () => {
    await fire(() => openRules('personal'));
    await file('builtin');
    await answer(GET, { ...recorded, local: '# Loaded\n' });
    assert.equal($('#rules-builtin h1').textContent, 'Orchestrator rules');
    await file('local');
    assert.equal(input().value, '# Loaded\n');
  });

  // render.ts's provider never uses React's Activity, so the test above passes whatever the Tabs' keepMountedMode is.
  // Under the provider as the app has it, Mantine's default would hide the panel in an Activity, which takes the
  // editor's ref away while the other tab shows.
  it('take a read landing while Built-in rules shows into the editor under Mantine as the app runs it', async () => {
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
    await answer(GET, { ...recorded, local: '# Loaded\n' });
    await fire(() => q('#rules-files-tab-local').click());
    assert.equal(q<HTMLTextAreaElement>('#rules-input').value, '# Loaded\n');
  });

  it('have a failed read said over either one, not on Your rules alone', async () => {
    await fire(() => openRules('personal'));
    await file('builtin');
    await answer(GET, { error: { code: 'error', message: 'bridge restarting' } }, 502);
    const error = $('#rules-error');
    assert.equal(error.textContent, 'bridge restarting');
    assert.ok(!$('#rules-files-panel-local').contains(error) && !$('#rules-files-panel-builtin').contains(error), 'outside the panels: on show whichever tab is');
    await file('local');
    assert.equal($('#rules-error').textContent, 'bridge restarting');
  });
});

describe('Reload', () => {
  const stale = async (): Promise<void> => {
    setAppState(withStale(true));
    await open();
  };
  afterEach(() => onRulesReload(() => {}));

  it('is not offered while its child has read these rules', async () => {
    await open();
    assert.ok(container.querySelector('#rules-stale') === null);
  });

  it('is offered while its child runs on older rules', async () => {
    await stale();
    assert.match($('#rules-stale').textContent!, /hasn’t read this version yet/);
  });

  it('is not offered over an unsaved edit', async () => {
    await stale();
    await type('x');
    assert.ok(container.querySelector('#rules-stale') === null);
    await type(recorded.local);
    assert.ok($('#rules-stale'));
  });

  it('is off until its turn has ended, which the bridge would refuse', async () => {
    await stale();
    const s = withStale(true);
    s.orchestrators[0].headless.status = 'working';
    await act(async () => setAppState(s));
    assert.ok($<HTMLButtonElement>('#rules-reload').disabled);
    assert.match($('#rules-stale').textContent!, /once its turn has ended/);
    await act(async () => setAppState(withStale(true)));
    assert.ok(!$<HTMLButtonElement>('#rules-reload').disabled);
  });

  it('closes the sheet and reloads the Desk', async () => {
    const reloaded: string[] = [];
    onRulesReload((name) => { reloaded.push(name); });
    await stale();
    await click('#rules-reload');
    assert.deepEqual(reloaded, ['personal']);
    assert.ok(container.querySelector('#rules-input') === null);
  });

  it('is offered once a Desk stopped as it opened runs on older rules', async () => {
    const s = withStale(false);
    s.orchestrators[1].paneId = null;
    setAppState(s);
    await open('work');
    assert.ok(container.querySelector('#rules-stale') === null);
    s.orchestrators[1] = { ...s.orchestrators[1], paneId: 'hl:work', headless: { ...s.orchestrators[1].headless, status: 'idle', rulesStale: true } };
    await act(async () => setAppState({ ...s }));
    assert.ok(!$<HTMLButtonElement>('#rules-reload').disabled);
  });

  it('is not offered for a stopped Desk, which reads its rules at its Start', async () => {
    const s = withStale(true);
    s.orchestrators[1].headless.rulesStale = true; // never, while stopped; nothing shows even so
    setAppState(s);
    await open('work');
    assert.ok(container.querySelector('#rules-stale') === null);
  });
});

describe('the sheet’s history entry', () => {
  let back: MockInstance;
  /** Opens the sheet, leaves it by the phone's Back (the entry no longer the one on show), and returns its mark. */
  const leftByBack = async (): Promise<number> => {
    history.replaceState(null, '');
    await open();
    const mark = history.state.rulesSheet;
    history.replaceState(null, '');
    await fire(() => dispatchEvent(new PopStateEvent('popstate')));
    return mark;
  };
  const forward = async (mark: number): Promise<void> => {
    history.replaceState({ rulesSheet: mark }, '');
    await fire(() => dispatchEvent(new PopStateEvent('popstate')));
    await answer(GET, recorded);
  };
  beforeEach(() => { back = vi.spyOn(history, 'back'); });
  afterEach(() => {
    back.mockRestore();
    history.replaceState(null, '');
  });

  it('is the sheet’s own', async () => {
    await open();
    assert.ok(typeof history.state?.rulesSheet === 'number');
  });

  it('is taken back off by a close', async () => {
    await open();
    await click('#btn-rules-close');
    assert.ok(container.querySelector('#rules-input') === null);
    assert.equal(back.mock.calls.length, 1);
  });

  it('closes the sheet when the phone’s Back leaves it, with no second Back', async () => {
    await leftByBack();
    assert.ok(container.querySelector('#rules-input') === null);
    assert.equal(back.mock.calls.length, 0);
  });

  it('shows the sheet again when Forward lands on it', async () => {
    await forward(await leftByBack());
    assert.equal(input().value, recorded.local);
  });

  it('gives the focus to ⚙ on a close with no opener, as it was reached from there', async () => {
    await forward(await leftByBack());
    const menu = document.body.appendChild(Object.assign(document.createElement('button'), { id: 'btn-settings' }));
    await click('#btn-rules-close');
    assert.ok(document.activeElement === menu, 'the focus is on ⚙');
    menu.remove();
  });
});
