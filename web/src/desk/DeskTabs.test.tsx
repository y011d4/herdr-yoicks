// @vitest-environment happy-dom
// desk/DeskTabs.tsx, a phone's row of Desks: what each shows and says, and when there is none. On test/rows.ts's recorded
// State. A tap on one, and none on a PC: app/App.test.tsx; where it sits and the keyboard over it: e2e's P20.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { fire } from '../../test/render.ts';
import { cleanup, edited, fresh, item, mount, setup } from '../../test/rows.ts';
import { setAppState } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import { DeskTabs } from './DeskTabs.tsx';

let c: HTMLElement;
const show = async (desk: string | null, state: AppState | null): Promise<void> => {
  c = await mount(<DeskTabs desk={desk} />, state);
};
const tabs = (): HTMLAnchorElement[] => [...c.querySelectorAll<HTMLAnchorElement>('#desk-tabs a')];
/** personal with an item due, work with one blocked agent and one working */
const waiting = (): AppState =>
  edited((s) => {
    s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
    s.orchestrators[1].agents = ['p6', 'p7'];
  });

beforeEach(() => void setup(false));
afterEach(cleanup);

describe('DeskTabs', () => {
  it('is a link per Desk in config order: its dot, its name, what waits there, the one on show marked', async () => {
    await show('personal', waiting());
    assert.deepEqual(
      tabs().map((a) => [
        a.getAttribute('href'),
        a.querySelector<HTMLElement>('.status-dot')!.dataset.status,
        a.children[1].textContent,
        a.querySelector('.desk-needs')?.textContent,
        a.getAttribute('aria-current'),
      ]),
      [
        ['#/desk/personal', 'idle', 'Personal', '1', 'page'],
        ['#/desk/work', 'stopped', 'work', '1', null],
      ],
    );
  });

  it('says its name, its status and what waits there, no count while nothing does', async () => {
    const said = (): Array<string | null> => tabs().map((a) => a.getAttribute('aria-label'));
    await show('personal', waiting());
    assert.deepEqual(said(), ['Personal, idle, 1 waiting on you', 'work, stopped, 1 waiting on you']);
    await fire(() => setAppState(fresh()));
    assert.deepEqual(said(), ['Personal, idle', 'work, stopped']);
  });

  it('has none with one Desk, nor before the State', async () => {
    await show('personal', null);
    assert.equal(c.childElementCount, 0);
    await fire(() =>
      setAppState(
        edited((s) => {
          s.orchestrators.length = 1;
        }),
      ),
    );
    assert.equal(c.childElementCount, 0);
  });

  it("brings the Desk on show into view as it becomes that one and as the row's size changes, not at a State's push (the user may have scrolled on)", async () => {
    const seen: Array<string | undefined> = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      seen.push((this as HTMLElement).dataset.tab);
    });
    let sized = (): void => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        disconnect = (): void => {};
        observe = (): void => sized();
        constructor(fn: () => void) {
          sized = fn;
        }
      },
    );
    await show('work', fresh());
    await fire(() => setAppState(waiting()));
    assert.deepEqual(seen, ['work']);
    sized();
    assert.deepEqual(seen, ['work', 'work']);
  });
});
