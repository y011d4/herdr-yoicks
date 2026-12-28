// @vitest-environment happy-dom
// shared/rows.tsx's icons, in every menu of the app: each action has one, hidden from assistive tech, the same wherever
// it means the same, in the color of its words. What is picked from a list (a repository, a version) has none.

import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { holdBridge } from '../../test/bridge.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { edited, item } from '../../test/rows.ts';
import { AddTodo, ReplyTo } from '../chat/chat-context.ts';
import { deskTopbar } from '../chat/DeskBar.tsx';
import { Repliable } from '../chat/Message.tsx';
import { AgentMenu } from '../chat/PaneHeader.tsx';
import { RepoPicker } from '../chat/RepoPicker.tsx';
import { AgentRow, agentCards } from '../desk/AgentRow.tsx';
import { PageList } from '../pages/PageList.tsx';
import { Todos } from '../todos/Todos.tsx';
import type { AppState, CritReview } from '../types.ts';
import { setAppState } from './store.ts';

const PR = 'https://github.com/o/r/pull/12';
const noop = (): void => {};
/** the recorded State where the PC has crit, with a to-do item with a PR, the Desk's rules changed; `reviewed`: p7 and the PR in review */
const state = (reviewed: boolean): AppState =>
  edited((s) => {
    s.crit = true;
    const review: CritReview = { id: 'a', paneId: null, url: null, desk: 'personal', undelivered: null };
    s.critReviews = reviewed
      ? [
          { ...review, paneId: 'p7' },
          { ...review, id: 'b', url: PR },
        ]
      : [];
    s.orchestrators[0].todos = [{ ...item('t1', 'Review the PR'), url: PR }];
    s.orchestrators[0].headless.rulesStale = true;
  });
const version = (n: number) => ({ n, at: n });

/** each menu: what it is drawn by, what opens it, its actions, what else it lists */
const MENUS: Record<string, [draw: (s: AppState) => ReactNode, open: string, actions: string[], rest?: string[]]> = {
  "a to-do item's": [
    (s) => <Todos o={s.orchestrators[0]} now={10} ask={noop} />,
    '[data-todo="t1"]',
    ['Mark done', 'Dismiss', 'Snooze…', 'Review diff', 'Ask the orchestrator'],
  ],
  "an agent's row's": [
    (s) => <AgentRow card={agentCards(s).find((c) => c.pane.paneId === 'p7')!} ask={noop} />,
    '.agent-row',
    ['Open in herdr', 'Show here', 'Review diff', 'Ask the orchestrator', 'Stop agent…'],
  ],
  "an agent's ⋮": [
    () => <AgentMenu paneId="p7" wide actions={{ rename: noop, clear: noop, stop: noop, openInHerdr: noop }} />,
    '#btn-agent-menu',
    ['Open in herdr', 'Review diff', 'Rename…', 'Clear (fresh session)…', 'Stop agent…'],
  ],
  "a Desk's ⋮": [
    () => deskTopbar('hl:personal', 'personal', { clear: noop, stop: noop, reload: noop }).right,
    '#btn-desk-menu',
    ['Compact…', 'Reload rules', 'Clear (fresh session)…', 'Stop…'],
  ],
  "a page's": [
    () => (
      <PageList desk="personal" pages={[{ id: 'b2', title: 'T', at: 2, until: 3, versions: [2, 1].map(version) }]} />
    ),
    '[data-action="page-more"]',
    ['Ask the orchestrator', 'Delete…'],
    ['v1'],
  ],
  "a message's": [
    () => (
      <ReplyTo.Provider value={noop}>
        <AddTodo.Provider value={noop}>
          <Repliable className="" of="you" text="Hi">
            <p className="chat-md">Hi</p>
          </Repliable>
        </AddTodo.Provider>
      </ReplyTo.Provider>
    ),
    '.chat-more',
    ['Reply', 'Add to to-do', 'Copy', 'Show raw text'],
  ],
  "a Desk's repositories'": [
    () => <RepoPicker name="personal" repo="" locked={false} pick={noop} />,
    '#btn-repo',
    ["Edit this Desk's repositories…"],
    ['Any: the orchestrator chooses', 'Reading its list…', 'repo'],
  ],
};

interface Item {
  name: string;
  size: string;
  icon: string | undefined;
  color: string;
}
async function menu(name: string, reviewed = false): Promise<Item[]> {
  const s = state(reviewed);
  setAppState(s);
  const [draw, open] = MENUS[name];
  const { container, unmount } = await render(draw(s));
  onTestFinished(unmount);
  await fire(() => container.querySelector<HTMLElement>(open)!.click());
  const items = [...container.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map((e) => {
    const icon = e.querySelector('[data-position="left"]');
    const label = e.querySelector('.mantine-Menu-itemLabel')!;
    const words = [...label.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent); // not the line under them
    const read = words.join('') || label.firstChild!.textContent!;
    if (icon) assert.ok(icon.firstElementChild!.getAttribute('aria-hidden') === 'true', `${read}: its icon is hidden`);
    const size = `${e.style.fontSize} ${e.className.match(/\S*min-h-\S+/g)}`;
    return { name: read, size, icon: icon?.innerHTML, color: e.style.getPropertyValue('--menu-item-color') };
  });
  await unmount();
  return items;
}

beforeEach(() => {
  holdBridge();
  fakeMedia('(min-width: 1024px)', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the icons of a menu', () => {
  it.each(Object.entries(MENUS))(
    '%s: one on each action, none on what it lists',
    async (name, [, , actions, rest = []]) => {
      for (const reviewed of [false, true]) {
        const items = await menu(name, reviewed);
        const want = reviewed
          ? actions.flatMap((a) => (a === 'Review diff' ? ['Open review', 'Stop review'] : a))
          : actions;
        assert.deepEqual(
          [items.filter((i) => i.icon), items.filter((i) => !i.icon)].map((l) => l.map((i) => i.name)),
          [want, rest],
        );
      }
    },
  );

  it('are the same for the same action in all of them, and another for another', async () => {
    const all: Item[] = [];
    for (const name of Object.keys(MENUS)) all.push(...(await menu(name)), ...(await menu(name, true)));
    const byIcon = new Map<string, Set<string>>();
    for (const { name, icon } of all) if (icon) byIcon.set(icon, (byIcon.get(icon) ?? new Set()).add(name));
    assert.deepEqual([...byIcon.values()].map((names) => [...names].sort().join(', ')).sort(), [
      'Add to to-do',
      'Ask the orchestrator',
      'Clear (fresh session)…',
      'Compact…',
      'Copy',
      'Delete…',
      'Dismiss',
      "Edit this Desk's repositories…, Rename…",
      'Mark done',
      'Open in herdr',
      'Open review, Review diff',
      'Reload rules',
      'Reply',
      'Show here',
      'Show raw text',
      'Snooze…',
      'Stop agent…, Stop review, Stop…',
    ]);
  });

  it("take the words' color, orange on what ends an agent or a Desk, or deletes", async () => {
    const colored = new Set<string>();
    for (const name of Object.keys(MENUS))
      for (const i of await menu(name, true)) {
        if (i.color) colored.add(`${i.name} ${i.color}`);
        assert.ok(!i.icon || !/(stroke|fill)="(?!currentColor|none)/.test(i.icon), i.name);
      }
    assert.deepEqual(
      [...colored].sort(),
      ['Delete…', 'Stop agent…', 'Stop…'].map((n) => `${n} var(--color-blocked)`),
    );
  });
});

it("these menus' items are one size, what is picked from a list too (but a repository: RepoPicker.tsx)", async () => {
  const sizes = new Set<string>();
  for (const name of Object.keys(MENUS))
    if (name !== "a Desk's repositories'") for (const i of await menu(name)) sizes.add(i.size);
  assert.deepEqual([...sizes], ['var(--mantine-font-size-md) min-h-11']);
});
