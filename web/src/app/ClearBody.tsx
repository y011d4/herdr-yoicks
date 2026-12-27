import { Text } from '@mantine/core';

/** What a Desk's Clear says before it (Modals.tsx's confirmClear), and its checkbox, put in `asked` once drawn. */
export const ClearBody = ({ asked }: { asked: { box?: HTMLInputElement } }) => (
  <>
    <Text fw={600} c="blocked">
      Gone from the app:
    </Text>
    <ul className="mb-3 list-disc pl-5 text-(--color-text)">
      <li>all messages and topics, for search too</li>
      <li>what the orchestrator remembers</li>
      <li>questions you put off</li>
    </ul>
    <Text fw={600}>Stays:</Text>
    <ul className="mb-3 list-disc pl-5">
      <li>to-dos, schedules and running agents</li>
      <li>a record on the PC, not shown in the app; Claude Code deletes it after 30 days by default</li>
    </ul>
    {/* the browser's own checkbox: Mantine's makes 400 bytes more of JS (a chunk shared with Schedules) */}
    <label className="mb-3 flex cursor-pointer items-start gap-2.5">
      <input
        type="checkbox"
        className="mt-0.5 size-5 shrink-0 accent-(--mantine-color-accent-filled)"
        data-field="handover"
        defaultChecked
        ref={(el) => void (el && Object.assign(asked, { box: el }))}
      />
      <span>
        <b className="block text-(--color-text)">Hand over agents and recent topics</b>
        The new conversation starts with a short list of them, no messages, and hears when those agents finish. Untick
        it if replies keep being stopped: it then starts from nothing, and won’t hear of those agents.
      </span>
    </label>
    To keep more: <b>Compact…</b> in ⋮ goes on from a summary.
  </>
);
