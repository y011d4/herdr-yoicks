/** A Desk's column and rail, the phone's drawer of Desks, an agent's row. */
import { AgentRow } from '../desk/AgentRow.tsx';
import { DeskDrawer, openDeskDrawer } from '../desk/DeskDrawer.tsx';
import { DeskPanel } from '../desk/DeskPanel.tsx';
import { DeskTabs } from '../desk/DeskTabs.tsx';
import { Rail } from '../desk/Sidebar.tsx';
import type { AppState } from '../types.ts';
import { $, blur, card, noop, permission, press, type Shot, shown, size, tap, until, withDesk } from './kit.tsx';

/** a Desk with nothing in it (side, its to-do item gone), and no agents anywhere: a frame around it shows itself alone */
const emptyDesk = (s: AppState): AppState => ({ ...withDesk(s, 'side', (o) => ({ ...o, todos: [] })), workspaces: [] });
/** the work Desk's question put off (its Answer later): nothing open */
const putOff = (s: AppState): AppState =>
  withDesk(s, 'work', (o) => ({
    ...o,
    headless: { ...o.headless, status: 'idle', pending: null, deferred: [o.headless.pending!] },
  }));
/** a blocked agent's row once its screen is read: the fixture's p1 (review), on a question */
const ASKED = '[data-row-prompt="p1"]';

/** a PC's column of a Desk, as high as its shot: its two parts share that */
const column = (desk: string) => (
  <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
    <DeskPanel name={desk} />
  </div>
);

export const deskShots: Shot[] = [
  // a phone's drawer of Desks: the rail (side on show), then side's column, as a PC's sidebar; side empty, so this is the
  // drawer itself (its column's rows and to-do items are home-panel's and todo-list's)
  {
    name: 'desk-drawer',
    sizes: ['phone', 'narrow-phone'],
    state: emptyDesk,
    before: () => openDeskDrawer(),
    draw: () => <DeskDrawer desk="side" dot={<div className="conn-dot connected" />} />,
    act: () => shown('[data-desk-drawer] #desk-panel [role=tab]'),
    clip: () => $('.desk-drawer-content'),
  },
  // its column on each of its tabs: how what is there sits over them, and the count of the agents waiting on the user
  ...['To-do', 'Agents'].map(
    (tab): Shot => ({
      name: `desk-drawer-${tab === 'Agents' ? 'agents' : 'todo'}`,
      sizes: tab === 'Agents' ? ['phone', 'narrow-phone'] : ['phone'],
      layout: ['phone', 'narrow-phone'],
      before: () => openDeskDrawer(tab),
      draw: () => <DeskDrawer desk="personal" dot={null} />,
      act: () => shown(`[data-desk-drawer] ${tab === 'Agents' ? '.agent-row' : '.desk-todo'}`),
      clip: () => $('.desk-drawer-content #desk-panel'),
    }),
  ),
  // a phone's row of Desks, personal on show
  { name: 'desk-tabs', sizes: ['phone', 'narrow-phone'], draw: () => <DeskTabs desk="personal" /> },
  // an agent row's menu, a PC's (a phone's row opens the agent: its actions are agent-longpress's), the row as it is while
  // open: its color, its actions in place of its status
  {
    name: 'agent-menu',
    place: true,
    sizes: ['pc'],
    pc: 320,
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: () => tap('[data-agent-menu="p2"]', '[data-agent-more="p2"]'),
  },
  // on a PC (a mouse) a row hovered shows its actions in its time's and status's place, at its right end: Ask (a running
  // Desk's), Open in herdr, ⋯ (here focused from the keyboard, which shows them too: a shot has no pointer); a waiting
  // agent's, its question and answers as they were; one under Other, no Ask. On a touch screen a long press opens its
  // menu's actions in a sheet
  {
    name: 'agent-hover',
    sizes: ['pc'],
    pc: 320,
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => {
      (await shown('[data-agent-menu="p2"]')).focus();
    },
  },
  {
    name: 'agent-hover-blocked',
    sizes: ['pc'],
    pc: 320,
    draw: () => <AgentRow card={card('p1')} ask={noop} />,
    act: async () => {
      await shown(ASKED);
      (await shown('[data-agent-menu="p1"]')).focus();
    },
  },
  {
    name: 'agent-hover-other',
    sizes: ['pc'],
    pc: 320,
    draw: () => <AgentRow card={card('p6')} />,
    act: async () => {
      (await shown('[data-agent-menu="p6"]')).focus();
    },
  },
  {
    name: 'agent-longpress',
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => {
      await press('[data-agent-menu="p2"]');
      await shown('[data-agent-sheet] [data-action=show]');
    },
    clip: () => $('.row-sheet-content'),
  },
  // the button after a phone's row that opens the same sheet, out of sight until the keyboard is on it
  {
    name: 'agent-actions',
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => {
      (await shown('[data-agent-menu="p2"]')).parentElement
        ?.querySelector<HTMLElement>('[data-action=agent-actions]')
        ?.focus();
      await until(() => document.activeElement!.getBoundingClientRect().height > 30, 'the button in sight');
    },
  },
  // Stop agent…, from its menu or sheet: the row asks first, saying a working agent's turn is cut off
  {
    name: 'agent-stop-confirm',
    sizes: ['phone', 'pc'],
    pc: 320,
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: async () => {
      if (size() === 'pc') await tap('[data-agent-menu="p2"]', '[data-agent-more="p2"]');
      else await press('[data-agent-menu="p2"]');
      await tap(
        '[data-agent-more] [data-action=stop], [data-agent-sheet] [data-action=stop]',
        '[data-agent-stop="p2"]',
      );
      blur();
    },
  },
  // a blocked agent's row, the way to its card in the Desk's chat: the fixture's p1 (its transcript's questions: how many,
  // their headers, the first one, Answer…), and flaky-test (p2) on a permission its screen shows
  {
    name: 'agent-ask',
    sizes: ['phone', 'pc'],
    pc: 320,
    draw: () => <AgentRow card={card('p1')} ask={noop} />,
    act: () => shown(ASKED),
  },
  {
    name: 'agent-ask-command',
    state: permission,
    draw: () => <AgentRow card={card('p2')} ask={noop} />,
    act: () => shown('[data-row-prompt="p2"]'),
  },

  // a PC's: a Desk's panel (what waits there, its agents), one with a question put off, and the rail of Desks
  { name: 'home-panel', sizes: ['pc'], pc: 300, height: 800, draw: () => column('personal'), act: () => shown(ASKED) },
  // the same too low for both parts: half each, scrolling apart, the headings in sight
  {
    name: 'home-panel-low',
    layout: ['pc'],
    sizes: ['pc'],
    pc: 300,
    height: 340,
    draw: () => column('personal'),
    act: () => shown(ASKED),
  },
  {
    name: 'home-panel-later',
    sizes: ['pc'],
    pc: 300,
    height: 440,
    state: putOff,
    draw: () => column('work'),
    clip: () => $('#desk-needs'),
  },
  {
    name: 'rail',
    sizes: ['pc'],
    pc: 68,
    height: 720, // personal on show: marked
    draw: () => (
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <Rail dot={<div className="conn-dot connected" />} desk="personal" />
      </div>
    ),
  },
];
