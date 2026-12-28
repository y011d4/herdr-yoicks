/** chat/StoppedDesk.tsx — a Desk whose orchestrator isn't running (StoppedDesk), and the screen for no Desk at all
 *  (NoDesks). */
import { Button, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { addDesk } from '../app/nav.ts';
import type { Topbar } from '../app/shell.ts';
import { orchestratorLabel, SettingsButton } from '../desk/AgentRow.tsx';
import { PageList, useNewPages, usePages } from '../pages/Pages.tsx';
import { orchestratorPost } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import { deskNamed, useAppState } from '../shared/store.ts';
import { DeskStatus } from './DeskBar.tsx';

/** What a Desk is, in a line: for someone who has none yet, or one that has never run. */
const DESK_IS =
  'A Desk is an orchestrator: a Claude Code session you talk to here, which hands the work to coding agents in herdr and reports back.';

/** The screen for a State with no Desk at all: what one is, and Add a Desk (Settings' form for one more;
 *  the bridge takes it up when it restarts, which that sheet offers). Today's bridge always has one (`default`, with
 *  none configured), so this is for a bridge that doesn't: no spinner that never ends. */
export function NoDesks() {
  return (
    <Stack id="screen-no-desks" flex={1} align="center" justify="center" gap={12} px={24} py={24}>
      <Text fz={18} fw={600}>
        No Desks yet
      </Text>
      <Text c="dimmed" ta="center" maw={440}>
        {DESK_IS}
      </Text>
      <Button id="btn-desk-add-first" px={28} mt={4} onClick={addDesk}>
        Add a Desk
      </Button>
    </Stack>
  );
}

/** Its topbar: the app's name, and Settings in reach on a phone (a PC's is in the rail). */
export const noDesksTopbar = (): Topbar => ({ title: 'Yoicks', right: <SettingsButton /> });

/** #/desk/<name> while that orchestrator isn't running: its account's agents, Start and its pages (a headless
 *  one's warnings too, with `clear`; on a PC its column in the sidebar, desk/DeskPanel.tsx). Once the State shows it running, the shell (app/routing.tsx) opens
 *  its running Desk in place of this. One that has never finished a turn (a first open of the app: the bridge's `default`;
 *  or a Desk just added) says what a Desk is, under that. */
export function StoppedDesk({ name, clear }: { name: string; clear?: () => void }) {
  const state = useAppState();
  const [busy, setBusy] = useState(false);
  const pages = usePages(name);
  useNewPages(name, pages, true); // on show here too
  const start = async (): Promise<void> => {
    setBusy(true); // until the State shows it running
    try {
      await orchestratorPost(name, 'start');
    } catch (err) {
      setBusy(false);
      showToast('Could not start the orchestrator', (err as Error).message);
    }
  };
  return (
    <>
      <div
        id="screen-desk-stopped"
        className="screen-desk"
        style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}
      >
        <DeskStatus name={name} state={state} clear={clear} />
        <Stack flex={1} mih={0} align="center" justify="center" gap={12} px={16} py={24}>
          <Text c="dimmed">{`${orchestratorLabel(deskNamed(name, state))} is not running.`}</Text>
          {deskNamed(name, state)?.headless.completionSeq === 0 && (
            <Text id="desk-what" c="dimmed" fz={13} ta="center" maw={440}>
              {DESK_IS}
            </Text>
          )}
          <Button
            id="btn-desk-start"
            px={28}
            disabled={busy}
            onClick={() => {
              void start();
            }}
          >
            {busy ? 'Starting…' : 'Start'}
          </Button>
          {!!pages?.length && (
            // here as it has no chat with a list beside it (topics/Topics.tsx)
            <section
              aria-label="Pages"
              className="mt-3 flex max-h-3/5 w-full max-w-[520px] flex-col overflow-hidden rounded-md border border-(--color-border)"
            >
              <Text fw={700} fz={15} px={16} py={10} className="border-b border-(--color-border)">
                Pages
              </Text>
              <PageList desk={name} pages={pages} />
            </section>
          )}
        </Stack>
      </div>
    </>
  );
}
