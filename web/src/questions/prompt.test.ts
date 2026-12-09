import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parsePrompt, promptIdentity, stripAnsi, answerOutcome } from './prompt.ts';

const HINT = 'Enter to select · ↑/↓ to navigate · Esc to cancel';

describe('parsePrompt — real menus', () => {
  // The Go bridge's prompt_identity_test.go walks this screen's question too: keep it the first test.
  it('parses a highlighted AskUserQuestion menu with its question', () => {
    const screen = [
      '────────────────────────────',
      ' ☐ Fruit',
      'Which fruit would you like to pick?',
      '',
      '❯ 1. apple',
      '     Pick an apple.',
      '  2. banana',
      '     Pick a banana.',
      '  3. cherry',
      HINT,
      '  [OMC] status 0h39m',
    ].join('\n');
    const p = parsePrompt(screen);
    assert.ok(p, 'should parse');
    assert.equal(p!.options.length, 3);
    assert.equal(p!.selected, 1);
    assert.equal(p!.options[2].send, '3');
    assert.ok(p!.question!.includes('Which fruit'));
  });

  it('captures a highlight that is not on the first option', () => {
    assert.equal(parsePrompt(['● Proceed?', '  1. Yes', '❯ 2. No', HINT].join('\n'))!.selected, 2);
  });

  it('takes an indented ✓ line under the last option for its description, not a lower prompt', () => {
    const p = parsePrompt(['● Pick one', '❯ 1. Keep', '  2. Replace', '     ✓ recommended', HINT].join('\n'));
    assert.deepEqual([p!.options.length, p!.selected, p!.options[1].description], [2, 1, '✓ recommended']);
  });

  it('picks the bottom-most of two menus', () => {
    const screen = ['❯ 1. Yes', '  2. No', '', '● Now a different question is active', '❯ 1. Keep', '  2. Discard', HINT];
    assert.equal(parsePrompt(screen.join('\n'))!.options[0].label, 'Keep');
  });

  it('picks a boxed menu below a stale one', () => {
    const screen = ['❯ 1. Approve', '  2. Reject', '', '│ ──────────────────────────── │', '│ ☐ Confirm                    │',
      '│ Are you absolutely sure?     │', '│ ❯ 1. Yes really              │', '│   2. Back                    │', HINT];
    assert.equal(parsePrompt(screen.join('\n'))!.options[0].label, 'Yes really');
  });

  it('parses after stripping ANSI escapes', () => {
    const p = parsePrompt(stripAnsi('\x1b[1m❯ 1. Yes\x1b[0m\n  2. No\n' + HINT));
    assert.deepEqual([p!.options.length, p!.selected], [2, 1]);
  });
});

describe('parsePrompt — option descriptions', () => {
  // Claude Code draws a full-width ─ rule above its prompts; that sets the screen width.
  const rule = (cols: number): string => '─'.repeat(cols);

  it('reads each description, rejoining its wrapped lines', () => {
    const p = parsePrompt([
      rule(25),
      ' ☐ Color',
      'Pick a color',
      '',
      '❯ 1. Red',
      '     A warm color that',
      '     draws attention.',
      '  2. Blue',
      '     落ち着いた印象の色で',
      '     す。',
      '  3. Type something.',
      rule(25),
      '  4. Chat about this',
      '',
      'Esc to cancel',
    ].join('\n'));
    assert.equal(p!.question, 'Pick a color');
    assert.deepEqual(p!.options.map((o) => [o.label, o.description]), [
      ['Red', 'A warm color that draws attention.'], // a word wrap dropped a space
      ['Blue', '落ち着いた印象の色です。'], // a break between CJK glyphs dropped none
      ['Type something.', ''],
      ['Chat about this', ''],
    ]);
  });

  it('keeps the menu when a description wraps over many lines', () => {
    const p = parsePrompt(['❯ 1. Red', ...Array(8).fill('     more about red'), '  2. Blue', '  3. Green', HINT].join('\n'));
    assert.deepEqual(p!.options.map((o) => o.label), ['Red', 'Blue', 'Green']);
    assert.equal(p!.options[0].description, Array(8).fill('more about red').join(' '));
  });

  it('joins a wrapped label to the label, not the description', () => {
    const p = parsePrompt([
      rule(40),
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for these', // fills all 40 columns
      '      commands',
      '   3. No',
      '      Tell Claude what to do instead', // under a short label: a description
      '',
      ' Esc to cancel',
    ].join('\n'));
    assert.deepEqual(p!.options.map((o) => [o.label, o.description]), [
      ['Yes', ''],
      ['Yes, and don’t ask again for these commands', ''],
      ['No', 'Tell Claude what to do instead'],
    ]);
  });

  // A permission's option 2, wrapped on a 40-column screen.
  for (const [what, lines, label] of [
    ['rejoins a path split mid-word without a space', ['Yes, allow /home/me/projects/a-ver', 'y-long-repository-name/src'], // fills all 40 columns
      'Yes, allow /home/me/projects/a-very-long-repository-name/src'],
    ['keeps the spaces of a label word-wrapped next to a long path', ['Yes, allow reading from', '/home/me/projects/herdr-plugin/', 'during this session'],
      'Yes, allow reading from /home/me/projects/herdr-plugin/ during this session'],
    ['rejoins a path split before a wide glyph that left one cell', ['Yes, allow /home/me/projects/d/ab', '設計メモ/notes.md'], // 39 columns: 設 is two cells wide
      'Yes, allow /home/me/projects/d/ab設計メモ/notes.md'],
  ] as const) {
    it(what, () => {
      const p = parsePrompt([rule(40), ' ❯ 1. Yes', `   2. ${lines[0]}`, ...lines.slice(1).map((l) => `      ${l}`), '   3. No', '', ' Esc to cancel'].join('\n'));
      assert.equal(p!.options[1].label, label);
    });
  }

  it('keeps the space of a label that filled its line exactly (Claude Code, live)', () => {
    const p = parsePrompt([
      rule(40),
      '❯ 1. abcdefghi abcdefghi abcdefghi abcde', // 40 columns, ends on a whole word
      '     /home/me/projects/repo-name',
      '     exact fit',
      '  2. Short',
      HINT.slice(0, 40),
    ].join('\n'));
    assert.deepEqual([p!.options[0].label, p!.options[0].description],
      ['abcdefghi abcdefghi abcdefghi abcde /home/me/projects/repo-name', 'exact fit']);
  });

  it('keeps a space a CJK description wrapped at', () => {
    const p = parsePrompt([rule(40), '❯ 1. 안정', '     이 옵션은 가장 안정적인 선택이며', '     팀이 이미 잘 알고 있습니다', '  2. 실험', HINT].join('\n'));
    assert.equal(p!.options[0].description, '이 옵션은 가장 안정적인 선택이며 팀이 이미 잘 알고 있습니다');
  });

  it('keeps a description line that reads like an option in the description', () => {
    const p = parsePrompt(['❯ 1. Red', '     2. is not an option', '  2. Green', HINT].join('\n'));
    assert.deepEqual(p!.options.map((o) => [o.send, o.label, o.description]), [
      ['1', 'Red', '2. is not an option'],
      ['2', 'Green', ''],
    ]);
  });

  it('does not take a multi-select menu\'s Submit row for a description', () => {
    const p = parsePrompt([
      '❯ 1. [ ] Cheese',
      '         Melted on top',
      '  2. [✔] Olives',
      '  3. [ ] Type something',
      '     Submit',
      rule(30),
      '  4. Chat about this',
      '',
      HINT,
    ].join('\n'));
    assert.deepEqual(p!.options.map((o) => [o.label, o.description]), [
      ['[ ] Cheese', 'Melted on top'],
      ['[✔] Olives', ''],
      ['[ ] Type something', ''],
      ['Chat about this', ''],
    ]);
  });

  it('leaves the tab bar of several questions out of the question', () => {
    const p = parsePrompt([rule(40), '←  ☐ Color  ☐ Size  ✔ Submit  →', '', 'Which color?', '', '❯ 1. Red', '  2. Blue', HINT].join('\n'));
    assert.equal(p!.question, 'Which color?');
  });
});

describe('parsePrompt — rejects non-menus', () => {
  for (const [what, screen] of [
    ['ordinary numbered prose (no highlight)', ['Plan:', '1. read the config', '2. validate', '3. write output', 'done']],
    ['a single numbered item', ['❯ 1. only one option here', 'some text']],
    // its hint belongs to the text prompt below, not the list
    ['numbered prose above a separate hinted prompt', ['Here is the plan:', '1. do the first thing', '2. do the second thing', '', 'Type your answer below:', HINT]],
    ['an unhighlighted numbered block, even with a hint', ['  1. Alpha', '  2. Bravo', HINT]],
    // a digit would land on the lower, active prompt
    ['a stale menu above a free-text prompt with its own hint', ['❯ 1. Yes', '  2. No', '', '● Type a commit message:', 'Enter to select · Esc to cancel']],
    // boxed: its text is indented once the │ is stripped, so only its ─ rule tells it
    ['a stale menu above an indented boxed prompt', ['❯ 1. Approve', '  2. Reject', '', ' ──────────────────────────── ', ' ☐ Confirm',
      '   Type your reason:', 'Enter to select · Esc to cancel']],
    ['a stale menu above a lower prompt with no hint (EOF)', ['❯ 1. Yes', '  2. No', '', ' ──────────────────────────── ', ' ☐ Provide input',
      '   Enter a value and press return:']],
  ] as const) {
    it(what, () => assert.equal(parsePrompt(screen.join('\n')), null));
  }
});

describe('answerOutcome — going back after a tapped answer', () => {
  for (const [what, sent, sawWorking, status, outcome] of [
    ['waits until the press is confirmed', false, true, 'working', 'wait'],
    ['goes back once the agent has resumed work', true, true, 'working', 'back'],
    ['goes back once it resumed, even if it already finished', true, true, 'done', 'back'], // `working` came before the POST's response
    ['waits while the pane stays blocked (the next question of several)', true, false, 'blocked', 'wait'],
    ['stays when the agent left the prompt done without working (a permission No)', true, false, 'done', 'stay'],
    ['stays when the agent left the prompt idle without working', true, false, 'idle', 'stay'],
  ] as const) {
    it(what, () => assert.equal(answerOutcome(sent, sawWorking, status), outcome));
  }
});

// Claude Code 2.1.332's permission dialogs (testdata/ask-dialog/permission*.txt: the shapes as captured, made-up
// content), as internal/bridge/prompt_identity_test.go's TestPermissionDialogs. Above a dialog's top rule is the
// conversation, which moves on its own while the dialog waits (the ● of a running MCP call or subagent tool blinks).
describe('a permission dialog', () => {
  const dir = new URL('../../../testdata/ask-dialog/', import.meta.url);
  const names = readdirSync(dir).filter((n) => /^permission.*\.txt$/.test(n));
  it('has screens', () => assert.ok(names.length >= 7));
  for (const name of names) {
    describe(name, () => {
      const screen = readFileSync(new URL(name, dir), 'utf8');
      const top = screen.indexOf('────');
      const [above, dialog] = [screen.slice(0, top), screen.slice(top)];
      it('has its question, however tall', () => {
        assert.match(parsePrompt(screen)?.question ?? '', /Do you want/);
      });
      it('keeps its identity while the conversation above it moves', () => {
        assert.equal(promptIdentity(above.replaceAll('●', ' ') + '● Some more output\n\n' + dialog), promptIdentity(screen));
      });
      it('gets another identity when the dialog changes', () => {
        assert.notEqual(promptIdentity(above + dialog.replace(' Do you want', ' Do you still want')), promptIdentity(screen));
      });
    });
  }
});

// As TestPromptIdentityTakesEdgesInTheContentForContent: a line in a box's content that looks like an edge (a rule in a
// diff's line or a command's, a command's line starting with ✓) is no box top, or two prompts that differ above it would
// share an identity.
describe('an edge-like line inside a dialog', () => {
  const tall = 'base-1 /home/me/.cache/made-up/base-2 /home/me/.cache/made-up\n';
  for (const [file, after, line, changed, to] of [
    ['permission-edit.txt', ' 2 -beta\n', ' 3 +// ──────── made-up section ────────\n', ' 1  alpha\n', ' 1  alpha-changed\n'],
    ['permission-tall.txt', tall, ' │ echo "────────────────"\n', 'Remove stale', 'Remove other'],
    ['permission-tall.txt', tall, ' │ ✓ made-up line of a heredoc\n', 'Remove stale', 'Remove other'],
    ['permission-tall.txt', tall, ' │ ──────────────── │\n', 'Remove stale', 'Remove other'],
  ]) {
    describe(line.trim(), () => {
      const one = readFileSync(new URL(`../../../testdata/ask-dialog/${file}`, import.meta.url), 'utf8').replace(after, after + line);
      it('leaves what is above it in the identity', () => {
        assert.ok(one.includes(line));
        assert.notEqual(promptIdentity(one.replace(changed, to)), promptIdentity(one));
      });
      it('leaves what is above it in the question', () => {
        assert.ok(parsePrompt(one)?.question?.includes(changed.trim()));
      });
    });
  }
});
