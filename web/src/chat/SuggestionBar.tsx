/** chat/SuggestionBar.tsx — under a Desk's post, what it suggests answering it with. */
import { Button } from '@mantine/core';
import { useState } from 'react';
import { EDIT_ICON } from '../shared/rows.tsx';

/** Under a Desk's post: what it suggests the user answer it with (rules.md's hidden block, transcript/posts.ts's
 *  splitSuggestions), each a pill of two buttons: its words send it (`send`; false: it didn't go), the pencil puts it into
 *  the composer to change first (`edit`). Off once one is sent: the reply, on show, takes their place (ChatLog.tsx). */
export function SuggestionBar({
  list,
  send,
  edit,
}: {
  list: string[];
  send: (s: string) => Promise<boolean>;
  edit: (s: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex max-w-full flex-wrap gap-2 self-start">
      {list.map((s) => (
        <Button.Group key={s} className="max-w-full" data-suggestion={s}>
          <Button
            variant="outline"
            radius="xl"
            h={36}
            px={14}
            maw={280}
            fz={13}
            fw={500}
            disabled={busy}
            data-action="suggestion-send"
            onClick={() => {
              setBusy(true);
              void send(s).then((went) => setBusy(went));
            }}
          >
            {s}
          </Button>
          <Button
            variant="outline"
            radius="xl"
            h={36}
            w={36}
            px={0}
            disabled={busy}
            data-action="suggestion-edit"
            aria-label={`Edit before sending: ${s}`}
            onClick={() => edit(s)}
          >
            {EDIT_ICON}
          </Button>
        </Button.Group>
      ))}
    </div>
  );
}
