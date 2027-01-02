/** A review in crit: an agent's row and a to-do item while one runs, one no one took. */
import { DeskStatus } from '../chat/DeskBar.tsx';
import { AgentRow } from '../desk/AgentRow.tsx';
import { ReviewMark } from '../review/Review.tsx';
import { store } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import { $, card, deskActions, noop, press, type Shot, shown, tap, todoShot } from './kit.tsx';

/** a review in crit running on p2 and on personal's PR to-do item, and one of personal's finished that no one could take */
const reviewing = (s: AppState): AppState => ({
  ...s,
  critReviews: [
    { id: '0a1b2c3d4e5f6071', paneId: 'p2', url: null, desk: 'personal', undelivered: null },
    {
      id: '1b2c3d4e5f607182',
      paneId: null,
      url: 'https://github.com/o/herdr-yoicks/pull/119',
      desk: 'personal',
      undelivered: null,
    },
    {
      id: '2c3d4e5f60718293',
      paneId: 'p9',
      url: null,
      desk: 'personal',
      undelivered:
        'My review of the changes in /home/u/src/app-wt-fix in crit (yoicks sent it at Finish Review): 2 comments.\n- (overall): Looks good once the test covers the empty case.\n- src/parse.ts:42-45: This returns early before the cache is set.',
    },
  ],
});

export const reviewShots: Shot[] = [
  // a review in crit running: what an agent's row and a to-do item say of it, and Open review and Stop review in the row's sheet
  // (a phone's long press) and the item's menu
  { name: 'review-open', draw: () => <ReviewMark />, clip: () => $('[data-review-open]') },
  {
    name: 'agent-menu-review',
    state: reviewing,
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => {
      await press('[data-agent-menu="p2"]');
      await shown('[data-agent-sheet] [data-action=review-stop]');
    },
    clip: () => $('.row-sheet-content'),
  },
  {
    name: 'todo-menu-review',
    state: reviewing,
    draw: todoShot('a1b2c3'),
    act: () => tap('.desk-todo', '[data-todo-menu]'),
  },
  // a finished review no one could take (its agent gone): on its Desk, to copy, show or dismiss
  {
    name: 'review-undelivered',
    state: reviewing,
    draw: () => <DeskStatus name="personal" state={store.appState} actions={deskActions} />,
    act: () => tap('[data-kind=review] [data-action=review-show]', '[data-review-text]'),
    clip: () => $('#desk-warnings'),
  },
];
