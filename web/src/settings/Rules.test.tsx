// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { MantineProvider } from '@mantine/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, it, type MockInstance, onTestFinished, vi } from 'vitest';
import { rules as recorded, rulesConflict, rulesSaved } from '../../test/contract.gen.ts';
import { fire } from '../../test/render.ts';
import {
  $,
  answer,
  container,
  draw,
  erase,
  fail,
  reqs,
  settingsTests,
  shown,
  stateWith,
  tap,
  text,
  type as typeInto,
} from '../../test/settings.ts';
import { prefetchScreens } from '../app/lazy.tsx';
import { getDraft, pruneDrafts, rulesDraftKey } from '../shared/drafts.ts';
import { getToasts } from '../shared/notify.ts';
import { setAppState } from '../shared/store.ts';
import { theme } from '../theme.ts';
import type { AppState, RulesResponse } from '../types.ts';
import { importsOutside, rulesText } from './Rules.tsx';
import { closeRules, onRulesReload, openRules, RulesSheet } from './RulesSheet.tsx';

settingsTests();

const GET = 'GET /api/orchestrators/personal/rules';
const PUT = 'PUT /api/orchestrators/personal/rules';
const puts = () => reqs.filter((q) => q.method === 'PUT').map((q) => q.body);
const draft = () => getDraft(rulesDraftKey('personal'));
const input = () => $<HTMLTextAreaElement>('#rules-input');
const save = () => $<HTMLButtonElement>('#rules-save');
const note = () => text('#rules-note')!;
const type = (value: string) => typeInto(input(), value);
const close = () => fire(() => closeRules());
// Edit / Preview, inside Your rules; and the two files' tabs
const tab = (value: string) => tap(`#rules-view input[value=${value}]`);
const file = (value: string) => tap(`#rules-files-tab-${value}`);
// the recorded State's "personal" (running, idle) and "work" (stopped)
const withStale = (stale: boolean): AppState =>
  stateWith((s) => {
    s.orchestrators[0].headless.rulesStale = stale;
  });
/** Opens `name`'s sheet and answers its read. */
async function open(name = 'personal', r: RulesResponse = recorded): Promise<void> {
  await fire(() => openRules(name));
  await answer(`GET /api/orchestrators/${name}/rules`, r);
}

beforeEach(async () => {
  setAppState(withStale(false));
  await draw(<RulesSheet />);
});
afterEach(close);

it.each([
  ['', ''],
  ['a', 'a\n'],
  ['a\n', 'a\n'],
  ['a\r\nb', 'a\nb\n'],
])('rulesText stores %j as %j', (text, want) => assert.equal(rulesText(text), want));

// the lazy screens (app/lazy.tsx) loaded, as the app has them a moment after it starts: drawn at once
beforeAll(() => prefetchScreens());

describe('importsOutside', () => {
  const outside = ['@/etc/passwd', 'see @~/notes.md', 'x\n  @../other/rules.md\n'];
  it.each(outside)('finds an import from outside the directory in %j', (t) => assert.ok(importsOutside(t)));
  it.each(['@inside.md', 'mail me@example.com', 'a @ b', '@rules.md and @./local.md'])('finds none in %j', (t) =>
    assert.ok(!importsOutside(t)),
  );
});

describe('the Rules sheet', () => {
  it('shows nothing until opened', () => assert.ok(!shown('#rules-input')));

  it.each([
    ['personal', 'Rules · Personal'],
    ['work', 'Rules · work'],
  ])('is titled $1', async (name, title) => {
    await open(name);
    assert.match(container.textContent!, new RegExp(title));
  });

  it('shows a local.md that is a link read only, saying why', async () => {
    await open('personal', { ...recorded, editable: false });
    assert.deepEqual([input().value, input().readOnly, save().disabled], [recorded.local, true, true]);
    assert.match(note(), /link to another file/);
  });

  it('gives the focus back to what opened it', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    await open();
    await tap('#btn-rules-close');
    assert.ok(document.activeElement === opener, 'the focus is back on the opener');
    opener.remove();
  });

  it('takes no draft on the next open where it is the file but for its final newline', async () => {
    localStorage.setItem(
      'herdr_drafts',
      JSON.stringify({ [rulesDraftKey('personal')]: 'old-rev\nAnswer in Japanese.' }),
    );
    await open(); // the recorded file: 'Answer in Japanese.\n'
    assert.deepEqual([input().value, draft(), save().disabled], [recorded.local, '', true]);
  });
});

describe('opened', () => {
  beforeEach(() => open());

  it('shows its Desk’s local.md, Save off until it is edited', () => {
    assert.deepEqual(
      [input().value, input().disabled, input().readOnly, save().disabled],
      [recorded.local, false, false, true],
    );
    assert.match(note(), /^Yours: Yoicks never changes this file/);
  });

  it('warns of an import from outside the directory', async () => {
    await type('see @~/notes.md');
    assert.match(note(), /doesn’t load those/);
  });

  it('pads the note under the editor by class for the phone’s safe area, none inline to beat it', () => {
    const n = $('#rules-note');
    assert.ok(n.classList.contains('pb-[calc(var(--safe-bottom)+8px)]') && n.classList.contains('pt-2'));
    assert.ok(!/padding-(block|top|bottom)/.test(n.getAttribute('style') ?? ''), `inline: ${n.getAttribute('style')}`);
  });

  it('offers no Reload while its child has read these rules', () => assert.ok(!shown('#rules-stale')));
  it('has a history entry of its own', () => assert.ok(typeof history.state?.rulesSheet === 'number'));

  describe('what is typed', () => {
    it('is kept as a draft on the rev it read', async () => {
      await type('Answer in French.');
      assert.deepEqual([save().disabled, draft()], [false, `${recorded.rev}\nAnswer in French.`]);
      assert.match(note(), /^Unsaved draft, kept on this device/);
    });

    it('leaves no draft when it is the file’s own text again', async () => {
      await type('x');
      await type(recorded.local);
      assert.deepEqual([draft(), save().disabled], ['', true]);
    });

    it('comes back on the next open through a State with its Desk, to save over the rev it began at', async () => {
      await type('a draft');
      await close();
      assert.ok(!shown('#rules-input'));
      pruneDrafts(withStale(false));
      // the file moved on meanwhile (edited on the PC): the save still names the draft's rev, so the bridge can tell
      await open('personal', { ...recorded, local: 'edited on the PC\n', rev: 'ffff000011112222' });
      assert.deepEqual([input().value, save().disabled], ['a draft', false]);
      await tap('#rules-save');
      assert.deepEqual(puts(), [{ text: 'a draft\n', baseRev: recorded.rev }]);
    });

    it('stays a stored draft while local.md is a link', async () => {
      await type('a draft');
      await close();
      await open('personal', { ...recorded, editable: false });
      assert.equal(draft(), `${recorded.rev}\na draft`);
    });
  });

  describe('the preview', () => {
    it('shows what is typed as markdown, escaped', async () => {
      await type('# Mine\n\n- **bold** <b>not html</b>');
      await tab('preview');
      assert.deepEqual([text('#rules-preview h1'), text('#rules-preview strong')], ['Mine', 'bold']);
      assert.ok(!shown('#rules-preview b'));
    });

    it('ends a heading with a line separator in it', async () => {
      await type('# a b\n\nnext');
      await tab('preview');
      assert.match(text('#rules-preview')!, /next/);
    });

    it('leaves the text in the editor', async () => {
      await type('# a b\n\nnext');
      await tab('preview');
      await tab('edit');
      assert.equal(input().value, '# a b\n\nnext');
    });
  });

  describe('the two files', () => {
    it('are a tab each', () => {
      assert.deepEqual(
        [...container.querySelectorAll('[role=tab]')].map((t) => t.textContent),
        ['Your ruleslocal.md', 'Built-in rulesrules.md · read only'],
      );
    });

    it('are said to combine, over either one', async () => {
      assert.match(text('#rules-both')!, /CLAUDE\.md loads both: built-in rules first, then yours/);
      await file('builtin');
      assert.ok(shown('#rules-both'));
    });

    it('have Edit, Preview and Save in Your rules alone', () => {
      const mine = $('#rules-files-panel-local');
      assert.ok(mine.contains($('#rules-view')) && mine.contains(save()) && mine.contains(input()));
      assert.deepEqual(
        [...container.querySelectorAll<HTMLInputElement>('#rules-view input')].map((i) => i.value),
        ['edit', 'preview'],
      );
    });

    it('show the bundled rules in Built-in rules, nothing there to edit or save', async () => {
      await file('builtin');
      assert.equal($('#rules-files-panel-local').style.display, 'none');
      const theirs = $('#rules-files-panel-builtin');
      assert.ok(theirs.style.display !== 'none' && !theirs.querySelector('textarea, button'));
      assert.equal(text('#rules-builtin h1'), 'Orchestrator rules');
      assert.match(text('#rules-builtin')!, /From Yoicks, not yours to edit/);
    });

    it('keep what was typed in Your rules while Built-in rules shows', async () => {
      await type('typed');
      await file('builtin');
      await file('local');
      assert.ok($('#rules-files-panel-local').style.display !== 'none' && input().value === 'typed');
    });
  });

  describe('saved', () => {
    beforeEach(async () => {
      await type('mine');
      await tap('#rules-save');
    });

    it('sends the text as stored, naming the rev it read', () =>
      assert.deepEqual(puts(), [{ text: 'mine\n', baseRev: recorded.rev }]));
    it('holds Save while it is on its way', () => assert.ok(save().disabled));

    it('is said in the sheet, no draft left, no toast', async () => {
      await answer(PUT, rulesSaved);
      assert.deepEqual([input().value, draft(), save().disabled], ['mine\n', '', true]);
      assert.match(note(), /^Saved\. /);
      assert.deepEqual(getToasts(), [], 'a toast would lie over Save');
    });

    it('names the rev the last save made', async () => {
      await answer(PUT, rulesSaved);
      await type('Answer in German.\n');
      await tap('#rules-save');
      assert.deepEqual(puts()[1], { text: 'Answer in German.\n', baseRev: rulesSaved.rev });
    });

    it('keeps what is typed while it is on its way, a draft on the new rev', async () => {
      await type('mine, and more');
      await answer(PUT, rulesSaved);
      assert.deepEqual(
        [input().value, draft(), save().disabled],
        ['mine, and more', `${rulesSaved.rev}\nmine, and more`, false],
      );
      assert.match(note(), /^Unsaved draft/);
      await tap('#rules-save');
      assert.deepEqual(puts()[1], { text: 'mine, and more\n', baseRev: rulesSaved.rev });
    });

    it('answered after the sheet closed settles the draft it sent', async () => {
      await close();
      await answer(PUT, rulesSaved);
      assert.equal(draft(), '');
    });

    it('answered after the sheet closed leaves a draft typed since in a sheet opened again', async () => {
      await close();
      await open('personal', recorded);
      await type('typed since');
      await answer(PUT, rulesSaved);
      assert.equal(draft(), `${recorded.rev}\ntyped since`);
    });

    it('answered after the sheet closed leaves an undo to the file’s text, typed meanwhile, a draft', async () => {
      await type(recorded.local); // back to what the file had
      assert.equal(draft(), `${recorded.rev}\n${recorded.local}`);
      await close();
      await answer(PUT, rulesSaved);
      assert.equal(draft(), `${recorded.rev}\n${recorded.local}`, 'not the draft that save sent: kept');
      // opened again, the file is what was saved and the draft what was undone to
      await open('personal', { ...recorded, local: 'mine\n', rev: rulesSaved.rev });
      assert.deepEqual([input().value, save().disabled], [recorded.local, false]);
    });

    it('whose 200 was cut off is no save to go on from, the draft kept', async () => {
      await answer(PUT, {});
      assert.match(text('#rules-error')!, /answer was cut off/);
      assert.equal(draft(), `${recorded.rev}\nmine`);
    });

    it('that failed says why, the text kept', async () => {
      await answer(PUT, fail('invalid_params', 'text is over 64 KB'), 400);
      assert.deepEqual([text('#rules-error'), input().value, save().disabled], ['text is over 64 KB', 'mine', false]);
    });

    describe('over a file changed on the PC (a 409)', () => {
      const clipboard = (writeText: (t: string) => Promise<void>) =>
        vi.stubGlobal('navigator', { clipboard: { writeText } });
      /** The PC's file loaded in the editor, the choice gone. */
      const loadedTheirs = () =>
        assert.deepEqual([input().value, draft(), shown('#rules-conflict')], [rulesConflict.local, '', false]);
      beforeEach(() => answer(PUT, rulesConflict, 409));

      it('asks which to keep, what was typed staying, with no plain Save', () => {
        assert.match(text('#rules-conflict')!, /changed on the PC/);
        assert.deepEqual([save().disabled, input().value], [true, 'mine']);
      });

      it('saves over the PC’s rev on Overwrite with mine', async () => {
        await tap('#rules-mine');
        assert.deepEqual(puts()[1], { text: 'mine\n', baseRev: rulesConflict.rev });
        await answer(PUT, rulesSaved);
        assert.deepEqual([shown('#rules-conflict'), draft()], [false, '']);
      });

      it('copies what was typed to the clipboard on Load the PC’s, then loads it', async () => {
        const copied: string[] = [];
        clipboard(async (t) => {
          copied.push(t);
        });
        await tap('#rules-theirs');
        assert.deepEqual(copied, ['mine']);
        loadedTheirs();
        assert.ok(save().disabled, "the file's own text: nothing to save");
      });

      it('names its rev in a save after Load the PC’s', async () => {
        clipboard(async () => {});
        await tap('#rules-theirs');
        await type('on top of theirs');
        await tap('#rules-save');
        assert.deepEqual(puts()[1], { text: 'on top of theirs\n', baseRev: rulesConflict.rev });
      });

      it('replaces nothing typed while Load the PC’s copies', async () => {
        let copied!: () => void;
        clipboard(
          () =>
            new Promise<void>((r) => {
              copied = r;
            }),
        );
        await tap('#rules-theirs');
        await type('mine, and more');
        await act(async () => {
          copied();
          for (let i = 0; i < 20; i++) await Promise.resolve();
        });
        assert.deepEqual(
          [input().value, shown('#rules-conflict')],
          ['mine, and more', true],
          'the choice is still there',
        );
      });

      describe('without a clipboard (plain HTTP), at Load the PC’s', () => {
        beforeEach(async () => {
          vi.stubGlobal('navigator', {});
          await tap('#rules-theirs');
        });

        it('throws nothing away, asking to discard by name', () => {
          assert.deepEqual([input().value, draft(), shown('#rules-theirs')], ['mine', `${recorded.rev}\nmine`, false]);
          assert.match(text('#rules-conflict')!, /could not be copied to the clipboard/);
        });

        it('loads the PC’s on Discard mine', async () => {
          await tap('#rules-discard');
          loadedTheirs();
        });
      });
    });
  });
});

describe('before its read lands', () => {
  beforeEach(() => fire(() => openRules('personal')));

  it('holds the editor and Save off', () => assert.ok(input().disabled && save().disabled));

  it('has its preview follow a text put in the editor while it is on show', async () => {
    await tab('preview');
    await answer(GET, { ...recorded, local: '# Loaded\n' });
    assert.equal(text('#rules-preview h1'), 'Loaded');
  });

  describe('with Built-in rules on show', () => {
    beforeEach(() => file('builtin'));

    it('takes the read into the editor', async () => {
      await answer(GET, { ...recorded, local: '# Loaded\n' });
      assert.equal(text('#rules-builtin h1'), 'Orchestrator rules');
      await file('local');
      assert.equal(input().value, '# Loaded\n');
    });

    it('says a failed read over either file, not on Your rules alone', async () => {
      await answer(GET, fail('error', 'bridge restarting'), 502);
      const error = $('#rules-error');
      assert.equal(error.textContent, 'bridge restarting');
      assert.ok(
        !$('#rules-files-panel-local').contains(error) && !$('#rules-files-panel-builtin').contains(error),
        'outside the panels: on show whichever tab is',
      );
      await file('local');
      assert.equal(text('#rules-error'), 'bridge restarting');
    });
  });
});

// render.ts's provider never uses React's Activity, so 'takes the read into the editor' passes whatever the Tabs'
// keepMountedMode is. Under the provider as the app has it, Mantine's default would hide the panel in an Activity, which
// takes the editor's ref away while the other tab shows.
it('takes a read landing while Built-in rules shows into the editor under Mantine as the app runs it', async () => {
  await erase();
  const portal = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'modal-root' }));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider theme={theme} forceColorScheme="dark" withCssVariables={false} withGlobalClasses={false}>
        <RulesSheet />
      </MantineProvider>,
    ),
  );
  onTestFinished(() =>
    act(async () => {
      root.unmount();
      host.remove();
      portal.remove();
    }),
  );
  const q = <T extends HTMLElement = HTMLElement>(sel: string): T => portal.querySelector<T>(sel)!;
  await fire(() => openRules('personal'));
  await fire(() => q('#rules-files-tab-builtin').click());
  assert.equal(q('#rules-files-panel-local').style.display, 'none');
  await answer(GET, { ...recorded, local: '# Loaded\n' });
  await fire(() => q('#rules-files-tab-local').click());
  assert.equal(q<HTMLTextAreaElement>('#rules-input').value, '# Loaded\n');
});

describe('Reload', () => {
  const reload = () => $<HTMLButtonElement>('#rules-reload');
  afterEach(() => onRulesReload(() => {}));

  describe('while its child runs on older rules', () => {
    beforeEach(async () => {
      setAppState(withStale(true));
      await open();
    });

    it('is offered', () => assert.match(text('#rules-stale')!, /hasn’t read this version yet/));

    it('is not offered over an unsaved edit', async () => {
      await type('x');
      assert.ok(!shown('#rules-stale'));
      await type(recorded.local);
      assert.ok(shown('#rules-stale'));
    });

    it('is off until its turn has ended, which the bridge would refuse', async () => {
      await act(async () =>
        setAppState(
          stateWith((s) => {
            s.orchestrators[0].headless.rulesStale = true;
            s.orchestrators[0].headless.status = 'working';
          }),
        ),
      );
      assert.ok(reload().disabled);
      assert.match(text('#rules-stale')!, /once its turn has ended/);
      await act(async () => setAppState(withStale(true)));
      assert.ok(!reload().disabled);
    });

    it('closes the sheet and reloads the Desk', async () => {
      const reloaded: string[] = [];
      onRulesReload((name) => {
        reloaded.push(name);
      });
      await tap('#rules-reload');
      assert.deepEqual([reloaded, shown('#rules-input')], [['personal'], false]);
    });
  });

  it('is offered once a Desk stopped as it opened runs on older rules', async () => {
    const s = withStale(false);
    s.orchestrators[1].paneId = null;
    setAppState(s);
    await open('work');
    assert.ok(!shown('#rules-stale'));
    s.orchestrators[1] = {
      ...s.orchestrators[1],
      paneId: 'hl:work',
      headless: { ...s.orchestrators[1].headless, status: 'idle', rulesStale: true },
    };
    await act(async () => setAppState({ ...s }));
    assert.ok(!reload().disabled);
  });

  it('is not offered for a stopped Desk, which reads its rules at its Start', async () => {
    const s = withStale(true);
    s.orchestrators[1].headless.rulesStale = true; // never, while stopped; nothing shows even so
    setAppState(s);
    await open('work');
    assert.ok(!shown('#rules-stale'));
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
  beforeEach(() => {
    back = vi.spyOn(history, 'back');
  });
  afterEach(() => {
    back.mockRestore();
    history.replaceState(null, '');
  });

  it.each([
    [
      'is taken back off by a close',
      async () => {
        await open();
        await tap('#btn-rules-close');
      },
      1,
    ],
    ['closes the sheet when the phone’s Back leaves it, with no second Back', leftByBack, 0],
  ])('%s', async (_, leave, backs) => {
    await leave();
    assert.deepEqual([shown('#rules-input'), back.mock.calls.length], [false, backs]);
  });

  describe('landed on again by Forward', () => {
    beforeEach(async () => {
      history.replaceState({ rulesSheet: await leftByBack() }, '');
      await fire(() => dispatchEvent(new PopStateEvent('popstate')));
      await answer(GET, recorded);
    });

    it('shows the sheet again', () => assert.equal(input().value, recorded.local));

    it('gives the focus to ⚙ on a close with no opener, as it was reached from there', async () => {
      const menu = document.body.appendChild(Object.assign(document.createElement('button'), { id: 'btn-settings' }));
      await tap('#btn-rules-close');
      assert.ok(document.activeElement === menu, 'the focus is on ⚙');
      menu.remove();
    });
  });
});
