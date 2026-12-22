/** chat/SuggestionBar.tsx — over a Desk's composer, what its latest reply suggests sending next. */
import { Button } from '@mantine/core';

// a pencil: a suggestion's Edit first
const EDIT_ICON = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
  </svg>
);

/** Over a Desk's composer: what its latest reply suggests the user send next (rules.md's hidden block, transcript/posts.ts's
 *  splitSuggestions), each a pill of two buttons: its words send it as written (`send`), the pencil puts it into the
 *  composer to change first, after any draft (`edit`). A row that scrolls sideways; off while one is being sent (`busy`). */
export function SuggestionBar({
  list,
  busy,
  send,
  edit,
}: {
  list: string[];
  busy: boolean;
  send: (s: string) => void;
  edit: (s: string) => void;
}) {
  return (
    <div
      id="composer-suggestions"
      className="flex gap-2 overflow-x-auto px-3 pt-2 [scrollbar-width:none] lg:px-(--wide-gutter)"
    >
      {list.map((s) => (
        <Button.Group key={s} className="shrink-0" data-suggestion={s}>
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
            onClick={() => send(s)}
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
