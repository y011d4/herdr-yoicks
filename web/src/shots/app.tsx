/** The shell's own: a pane's drawer, the token screen. */
import { AgentDrawer } from '../app/AgentDrawer.tsx';
import { Token } from '../app/Token.tsx';
import { $, noop, type Shot, until } from './kit.tsx';

export const appShots: Shot[] = [
  // a pane's drawer's header (its name, where it is, Chat | Term, ⋮), and a pane on its terminal (the screen, the
  // composer, the keys)
  {
    name: 'drawer-head',
    sizes: ['phone', 'pc'],
    draw: () => (
      <AgentDrawer
        sheet={{ paneId: 'p5', key: 1, open: true, opener: null, openedPane: 'p5' }}
        actions={() => ({ rename: noop, clear: noop, stop: noop, openInHerdr: noop })}
      />
    ),
    clip: () => $('.agent-drawer-head'),
    act: () =>
      until(
        () => $('.agent-drawer .chat-item') && getComputedStyle($('#btn-view-toggle')!).display !== 'none',
        'its chat, and Chat | Term',
      ),
  },
  { name: 'token', height: 560, draw: () => <Token onToken={noop} /> },
];
