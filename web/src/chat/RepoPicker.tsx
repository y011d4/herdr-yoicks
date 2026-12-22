/** chat/RepoPicker.tsx — beside a Desk's +, the repository its next message is about. */
import { ActionIcon, Menu, Text } from '@mantine/core';
import { useState } from 'react';
import { openSettings } from '../app/nav.ts';
import { apiGet } from '../shared/api.ts';
import type { AppState, ConfigResponse } from '../types.ts';
import { useAppState } from './pane-state.ts';

// a folder: the composer's repository picker
const REPO_ICON = (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
);

/** A path's last part: a repository's name. */
export const baseName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path;

/** A directory's path on one line, never wider than its box: from ~ under `home` (the bridge's; '' while unknown), and where it
 *  doesn't fit, cut in the middle (…) before its last part, which always shows (a repository's name). All of it on hover. */
function PathText({ path, home }: { path: string; home: string }) {
  const shown = home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
  const last = shown.lastIndexOf('/') + 1;
  return (
    <span className="flex min-w-0" title={path} data-path={path}>
      <span className="min-w-0 truncate">{shown.slice(0, last)}</span>
      <span className="max-w-full shrink-0 truncate">{shown.slice(last)}</span>
    </span>
  );
}

/** Where Desk `name`'s agents are now, each once: their workspace's repository (a linked worktree's main checkout),
 *  else the directory each was started in. The repository picker offers them beside the Desk's own list. */
export function agentRepos(state: AppState | null, name: string): string[] {
  const agents = new Set(state?.orchestrators?.find((o) => o.name === name)?.agents ?? []);
  const out: string[] = [];
  for (const ws of state?.workspaces ?? []) {
    for (const p of (ws.tabs ?? []).flatMap((t) => t.panes ?? [])) {
      const dir = agents.has(p.paneId) ? (ws.worktree?.repoRoot ?? p.launchCwd ?? p.cwd) : null;
      if (dir && !out.includes(dir)) out.push(dir);
    }
  }
  return out;
}

/** Beside a Desk's +: the repository its next message is about (`repo`; '' = none, its orchestrator chooses), picked
 *  from the Desk's own list (config.json's `repos`, read each time it opens: Settings' Desks edits it) or where its
 *  agents are now. A Mantine Menu, each item a touch's height. Only offered, never checked: a repository of another
 *  account is refused by the orchestrator's tools, as any directory is. */
export function RepoPicker({
  name,
  repo,
  locked,
  pick,
}: {
  name: string;
  repo: string;
  locked: boolean;
  pick: (path: string) => void;
}) {
  const state = useAppState();
  const [own, setOwn] = useState<string[] | null>(null); // null: not read yet
  const [home, setHome] = useState(''); // the bridge's home dir (its paths show from ~), once read
  const [failed, setFailed] = useState(false);
  const read = (): void => {
    setFailed(false);
    apiGet<ConfigResponse>('/api/config').then(
      (c) => {
        setOwn(c.orchestrators.find((o) => o.name === name)?.repos ?? []);
        setHome(c.home);
      },
      () => setFailed(true),
    );
  };
  const agents = agentRepos(state, name).filter((p) => !own?.includes(p));
  const item = (path: string, title: string, sub?: string) => (
    // its label may shrink (min-w-0): a long name or path is cut, never the menu scrolled sideways
    <Menu.Item
      key={path || 'any'}
      className="min-h-11"
      classNames={{ itemLabel: 'min-w-0' }}
      data-repo={path}
      onClick={() => pick(path)}
      rightSection={
        path === repo ? (
          <Text span c="accent" aria-label="picked">
            ✓
          </Text>
        ) : null
      }
    >
      <Text fz={14} truncate title={title}>
        {title}
      </Text>
      {sub && (
        <Text fz={12} c="dimmed" component="div">
          <PathText path={sub} home={home} />
        </Text>
      )}
    </Menu.Item>
  );
  return (
    <Menu id="btn-repo" position="top-start" width={300} onOpen={read} disabled={locked}>
      <Menu.Target>
        <ActionIcon
          variant={repo ? 'light' : 'default'}
          size="xl"
          radius={8}
          disabled={locked}
          aria-label={repo ? `Repository: ${baseName(repo)}` : 'Pick a repository'}
        >
          {REPO_ICON}
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown data-repo-picker className="max-h-[60dvh] overflow-x-hidden overflow-y-auto">
        <Menu.Label>Repository for the next message</Menu.Label>
        {item('', 'Any: the orchestrator chooses')}
        {own ? (
          own.map((p) => item(p, baseName(p), p))
        ) : (
          <Menu.Item disabled>{failed ? 'Could not read its list' : 'Reading its list…'}</Menu.Item>
        )}
        {agents.length > 0 && (
          <>
            <Menu.Label>Where its agents are</Menu.Label>
            {agents.map((p) => item(p, baseName(p), p))}
          </>
        )}
        <Menu.Divider />
        <Menu.Item className="min-h-11" data-action="repos-edit" onClick={() => openSettings(name, 'repos')}>
          Edit this Desk's repositories…
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
