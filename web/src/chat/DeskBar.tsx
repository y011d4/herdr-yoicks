/** chat/DeskBar.tsx — a Desk's topbar (deskTopbar, stoppedDeskTopbar) and its status bar (DeskStatus): its usage, its
 *  model, its ⋮ and its warnings. */
import {
  ActionIcon,
  Button,
  Group,
  Indicator,
  Menu,
  NativeSelect,
  Popover,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import { type ReactNode, useState } from 'react';
import { openCompact } from '../app/Modals.tsx';
import type { Topbar } from '../app/shell.ts';
import { orchestratorLabel, relativeTime } from '../desk/AgentRow.tsx';
import { DesksButton, NeedsOpen } from '../desk/DeskDrawer.tsx';
import { stopReview, undelivered } from '../review/Review.tsx';
import { openSchedules } from '../schedules/SchedulesSheet.tsx';
import { orchestratorPost } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import { deskNamed, useAppState } from '../shared/store.ts';
import { useWide } from '../theme.ts';
import { useMinute } from '../todos/Todos.tsx';
import { dueLabel, linkLabel } from '../todos/todos.ts';
import { TopicsButton, TopicsMenu } from '../topics/Topics.tsx';
import type { AppState, CritReview, HeadlessModel, HeadlessUsage, OrchestratorView, ScheduleView } from '../types.ts';
import { interrupt } from './Composer.tsx';
import { DeskState, PaneTitle } from './PaneHeader.tsx';

/** A running Desk's Clear and Stop (app/routing.tsx's confirm flows) and its Reload, in its status bar's ⋮ (DeskMenu). */
export type DeskActions = { clear: () => void; stop: () => void; reload: () => void; goBack?: (id: string) => void };

// A Desk's topbar title: on a PC the Desk's own state (the sidebar beside it lists the Desks, and its column has the
// Desk's name); on a phone its name, then that state (the Desks are in its drawer: desk/DeskDrawer.tsx)
function DeskTopTitle({ name, own }: { name: string; own: ReactNode }) {
  const o = deskNamed(name, useAppState());
  if (useWide()) return own;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span id="desk-title" className="min-w-0 truncate">
        {o ? orchestratorLabel(o) : name}
      </span>
      <span className="shrink-0">{own}</span>
    </span>
  );
}

// A Desk's topbar's right: on a PC its own tools (a phone has them on its status bar), on a phone its Topics and
// "Needs you · n", which opens its drawer of Desks (desk/DeskDrawer.tsx)
function DeskTopRight({ name, actions }: { name: string; actions?: DeskActions }) {
  return useWide() ? (
    <Group gap={10} wrap="nowrap">
      {actions && <TopicsMenu desk={name} />}
      <DeskTools name={name} actions={actions} />
    </Group>
  ) : (
    <>
      {actions && <TopicsButton desk={name} />}
      <NeedsOpen name={name} />
    </>
  );
}

// A Desk's own tools: its usage, its model and, while it runs, its ⋮ (DeskMenu)
function DeskTools({ name, actions, className }: { name: string; actions?: DeskActions; className?: string }) {
  const now = useMinute();
  const self = deskNamed(name, useAppState());
  const usage = self?.headless.usage ? <Usage usage={self.headless.usage} now={now} /> : null;
  return (
    <Group className={`desk-tools ${className ?? ''}`} gap={10}>
      {usage}
      {self && <ModelPicker o={self} />}
      <DeskMenu name={name} o={self} actions={actions} />
    </Group>
  );
}

// Desk status bar: on a phone the Desk's own tools (DeskTools), none where it has none of them (a stopped Desk never
// run); under them its warnings (`clear`: their Clear, on a stopped Desk too). On a PC (WIDE_QUERY) the tools are in the
// topbar: only the warnings then. No bar without anything in it.
export function DeskStatus({
  name,
  state,
  actions,
  clear = actions?.clear,
}: {
  name: string;
  state: AppState | null;
  actions?: DeskActions;
  clear?: () => void;
}) {
  const wide = useWide(); // as the sidebar's (App.tsx)
  const self = deskNamed(name, state);
  if (!self) return null;
  const tools = !wide && !!(actions || self.headless.usage || self.headless.models.length);
  const warned = self.headless.warnings.length || failingSchedules(self).length || undelivered(state, name).length;
  if (!tools && !warned) return null;
  return (
    <Stack id="desk-status" gap={8} py={8} className={`px-3.5 ${STATUS_BAR}`}>
      {tools && (
        <Group className="desk-row" justify="flex-end" gap="6px 14px">
          <DeskTools name={name} actions={actions} />
        </Group>
      )}
      <HeadlessWarnings o={self} reviews={undelivered(state, name)} clear={clear} />
    </Stack>
  );
}

// Desk's status bar, on the surface below the topbar (padding as classes: Mantine's px, inline, would beat lg:)
const STATUS_BAR = 'shrink-0 border-b border-(--color-border) bg-(--color-surface) lg:px-(--wide-gutter)';
// Desk's small outlined buttons (■, a warning's): dim text unless given a color
const SMALL = {
  variant: 'default',
  size: 'compact-xs',
  radius: 'xl',
  fz: 12,
  fw: 600,
  c: 'dimmed',
  className: 'bg-transparent hover:bg-(--color-surface-2)',
} as const;

const STALE_LIMITS_MS = 10 * 60_000;
const pct = (n: number): string => `${Math.round(n)}%`;

/** A Desk's limits by the name it shows: 5h, 7d, then each per-model one by its model's name in lower case (fable). */
const limits = (u: HeadlessUsage) =>
  [['5h', u.fiveHour], ['7d', u.sevenDay], ...(u.scoped ?? []).map((w) => [w.name.toLowerCase(), w] as const)] as const;

/** The usage parts a headless Desk shows: its limits (stale: read over 10 min ago) and the context,
 *  each only when known. */
export function usageParts(u: HeadlessUsage, now: number): Array<{ text: string; stale: boolean; high?: boolean }> {
  const stale = !u.at || now - u.at > STALE_LIMITS_MS;
  const parts: Array<{ text: string; stale: boolean; high?: boolean }> = [];
  for (const [name, w] of limits(u)) if (w) parts.push({ text: `${name} ${pct(w.utilization * 100)}`, stale });
  if (u.contextPct != null)
    parts.push({
      text: `ctx ${pct(u.contextPct)}`,
      stale: false,
      ...(u.contextPct >= COMPACT_HINT_PCT && { high: true }),
    });
  return parts;
}

/** How long until `at`, as a limit's countdown says it: whole minutes, rounded up (so 1m until the moment itself),
 *  in its two largest units, a zero one left out (45m, 2h13m, 2h, 3d4h); '' once it has come. */
export function untilText(at: number, now: number): string {
  const m = Math.ceil((at - now) / 60_000);
  if (m <= 0) return '';
  const [d, h, min] = [Math.floor(m / 1440), Math.floor(m / 60) % 24, m % 60];
  return d ? `${d}d${h ? `${h}h` : ''}` : h ? `${h}h${min ? `${min}m` : ''}` : `${min}m`;
}

/** The usage popover's rows: each known limit, its use and when it resets (Claude Code's `resetsAt`): the time
 *  left and the clock time, or that it has reset since it was read. */
export function resetRows(u: HeadlessUsage, now: number): Array<{ name: string; used: string; when: string }> {
  const rows: Array<{ name: string; used: string; when: string }> = [];
  for (const [name, w] of limits(u)) {
    if (!w) continue;
    const left = untilText(w.resetsAt, now),
      clock = dueLabel(w.resetsAt, now).text;
    rows.push({
      name,
      used: pct(w.utilization * 100),
      when: !w.resetsAt ? 'reset time unknown' : left ? `resets in ${left} · ${clock}` : `has reset (${clock})`,
    });
  }
  return rows;
}

// The usage figures (`now`: DeskStatus's useMinute, so an open popover's countdowns tick at each minute's start). With a
// limit known, they are a button opening a popover of when each resets (Escape, a tap outside close it; the focus
// goes into it and back, as Needs you's does).
function Usage({ usage, now }: { usage: HeadlessUsage; now: number }) {
  const [opened, setOpened] = useState(false);
  const parts = usageParts(usage, now);
  if (!parts.length) return null;
  const text = (
    <Text id="desk-usage" span fz={12} c="dimmed" className="tabular-nums">
      {parts.map((p, i) => (
        <span
          key={p.text}
          className={p.stale ? 'stale opacity-50' : p.high ? 'high text-(--color-blocked)' : undefined}
        >
          {i ? ` · ${p.text}` : p.text}
        </span>
      ))}
    </Text>
  );
  const rows = resetRows(usage, now);
  if (!rows.length) return text;
  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom-end"
      radius="md"
      shadow="md"
      trapFocus
      returnFocus
      middlewares={{ shift: { padding: 12 } }}
    >
      <Popover.Target>
        <UnstyledButton
          data-action="usage"
          title="When the usage limits reset"
          className="-mx-1 flex rounded-sm px-1 hover:bg-(--color-surface-2)"
          onClick={() => setOpened(!opened)}
        >
          {text}
        </UnstyledButton>
      </Popover.Target>
      <Popover.Dropdown data-usage-resets="" px={14} py={10}>
        <div className="grid grid-cols-[auto_auto_auto] gap-x-3 gap-y-1.5 text-[13px] tabular-nums">
          {rows.map((r) => (
            <div key={r.name} data-limit={r.name} className="contents">
              <span className="font-semibold">{r.name}</span>
              <span className="text-right">{r.used}</span>
              <span className="text-(--color-text-dim)">{r.when}</span>
            </div>
          ))}
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}

/** From this much of its context in use, the Desk suggests a Compact (the ctx and the button in orange); it never runs one. */
const COMPACT_HINT_PCT = 70;

// A running Desk's ⋮ (`actions`; a stopped one has none): the list of every Desk's HTML pages (the bridge's /page/, by
// the cookie GET /api/state gave, as a page's link), then what is done to its conversation, each through its
// confirmation. Compact… and Reload rules between turns only, as the bridge allows. ■ is on the chat's typing bubble
// instead: it only ends the turn. Once the context is COMPACT_HINT_PCT full, a small orange dot on ⋮ and the context on
// Compact… suggest it.
function DeskMenu({ name, o, actions }: { name: string; o?: OrchestratorView; actions?: DeskActions }) {
  const h = o?.headless;
  const ctx = h?.usage?.contextPct;
  const hint = ctx != null && ctx >= COMPACT_HINT_PCT;
  const busy = h?.status === 'working' || h?.status === 'blocked';
  const item = { className: 'min-h-11', fz: 'md' } as const;
  if (!actions) return null;
  return (
    <Indicator color="blocked" size={7} offset={3} disabled={!hint} data-hint={hint ? '' : undefined}>
      <Menu id="btn-desk-menu" position="bottom-end" width={240} radius="md">
        <Menu.Target>
          {/* ⋮, a button of its own (a Desk's bar has no row), in the bar's
              34×22, on the line as a Button sits */}
          <ActionIcon
            variant="subtle"
            color="gray"
            size={22}
            w={34}
            className="align-middle text-(--color-text-dim) hover:text-(--color-text)"
            aria-label={hint ? `Orchestrator actions (ctx ${pct(ctx)}: Compact suggested)` : 'Orchestrator actions'}
          >
            &#8942;
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item id="hm-pages" {...item} component="a" href="/page/" target="_blank">
            HTML pages
          </Menu.Item>
          <Menu.Label>Conversation</Menu.Label>
          <Menu.Item
            id="hm-compact"
            {...item}
            disabled={busy}
            onClick={() => openCompact(name)}
            rightSection={
              busy ? (
                <Text span fz={12} c="dimmed">
                  after this turn
                </Text>
              ) : hint ? (
                <Text span fz={12} c="blocked">
                  ctx {pct(ctx)}
                </Text>
              ) : null
            }
          >
            Compact…
          </Menu.Item>
          {h?.rulesStale && (
            <Menu.Item
              id="hm-reload"
              {...item}
              disabled={busy}
              onClick={actions.reload}
              rightSection={
                <Text span fz={12} c="dimmed">
                  {busy ? 'after this turn' : 'rules changed'}
                </Text>
              }
            >
              Reload rules
            </Menu.Item>
          )}
          <Menu.Item id="hm-clear" {...item} onClick={actions.clear}>
            Clear (fresh session)…
          </Menu.Item>
          <Menu.Divider />
          <Menu.Item id="hm-stop" {...item} color="var(--color-blocked)" onClick={actions.stop}>
            Stop…
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Indicator>
  );
}

// An orchestrator's model, from Claude Code's /model list (none until a child of this bridge gave
// it): it shows the model in effect (a resumed session keeps the one it last ran on), and a pick
// switches to it in place, or for its next start when stopped; not while a turn runs (the bridge
// refuses that too).
function ModelPicker({ o }: { o: OrchestratorView }) {
  const h = o.headless;
  if (!h.models.length) return null;
  // the entry for the model in effect: the choice when it stands for it, else the first that does, else
  // the model itself, unlisted, so any pick is a change; not said yet (just started, or picked while
  // stopped): the choice, or '…' for none
  const base = (id: string): string => id.replace(/\[.*\]$/, ''); // opus[1m] is opus
  const runs = (m?: HeadlessModel): boolean => !!m && base(m.resolvedModel) === base(h.activeModel);
  const chosen = h.models.find((m) => m.value === h.model);
  const current = !h.activeModel || runs(chosen) ? h.model : (h.models.find(runs)?.value ?? h.activeModel);
  const data = [
    ...(h.models.some((m) => m.value === current) ? [] : [{ value: current, label: current || '…', disabled: true }]),
    ...h.models.map((m) => ({ value: m.value, label: m.displayName })),
  ];
  const pick = async (model: string): Promise<void> => {
    try {
      await orchestratorPost(o.name, 'model', { model });
    } catch (err) {
      // model_pending: Claude Code hasn't answered yet, and the Desk shows the model once it does
      showToast(
        (err as { code?: string }).code === 'model_pending' ? 'Model change pending' : 'Model not changed',
        (err as Error).message,
      );
    }
  };
  return (
    <NativeSelect
      id="desk-model"
      size="xs"
      w="max-content"
      aria-label="Model"
      value={current}
      disabled={h.status === 'working' || h.status === 'blocked'}
      data={data}
      onChange={(e) => {
        void pick(e.currentTarget.value);
      }}
    />
  );
}

/** The schedules whose last run failed (the State's), the latest failure last. */
const failingSchedules = (o: OrchestratorView): ScheduleView[] =>
  (o.schedules ?? []).filter((v) => v.last?.ok === false).sort((a, b) => a.last!.at - b.last!.at);

// An orchestrator's warnings, one line each: the bridge's, the web's own line for its schedules whose last run failed
// (their sheet says why), and its reviews in crit no one could take (UndeliveredReview).
function HeadlessWarnings({ o, reviews, clear }: { o: OrchestratorView; reviews: CritReview[]; clear?: () => void }) {
  const warnings = o.headless.warnings;
  const failing = failingSchedules(o);
  if (!warnings.length && !failing.length && !reviews.length) return null;
  return (
    <Stack id="desk-warnings" className="desk-warnings" gap={6}>
      {reviews.map((r) => (
        <UndeliveredReview key={r.id} review={r} />
      ))}
      {failing.length > 0 && (
        <Group className="desk-warning" data-kind="schedules" gap="4px 8px" fz={12} c="blocked">
          <Text inherit flex="1 1 200px" miw={0} className="wrap-anywhere">
            {`⚠ ${failing.length > 1 ? 'Schedules' : 'Schedule'} ${failing.map((v) => v.id).join(', ')} failing`}
            <Text span inherit c="dimmed">{` · ${relativeTime(failing.at(-1)!.last!.at) || 'now'}`}</Text>
          </Text>
          <Button {...SMALL} data-action="schedules" onClick={() => openSchedules(o.name)}>
            Open
          </Button>
        </Group>
      )}
      {warnings.map((w) => (
        <Group key={w.kind} className="desk-warning" data-kind={w.kind} gap="4px 8px" fz={12} c="blocked">
          <Text inherit flex="1 1 200px" miw={0} className="wrap-anywhere">
            {`⚠ ${w.message}`}
            <Text span inherit c="dimmed">{` · ${relativeTime(w.since) || 'now'}`}</Text>
          </Text>
          <Group gap={6}>
            {w.actions.includes('interrupt') && (
              <Button
                {...SMALL}
                data-action="interrupt"
                onClick={() => {
                  void interrupt(o.name);
                }}
              >
                &#9632; Interrupt
              </Button>
            )}
            {w.actions.includes('clear') && clear && (
              <Button {...SMALL} data-action="clear" onClick={clear}>
                Clear
              </Button>
            )}
          </Group>
        </Group>
      ))}
    </Stack>
  );
}

// A review in crit that finished with no one to take its comments (its agent gone; a PR's worker gone and its Desk
// stopped or asking): Copy (the message, to paste where it should go), Show (the message, to select where there is no
// clipboard), Dismiss (DELETE /api/crit/<id>).
function UndeliveredReview({ review }: { review: CritReview }) {
  const [shown, setShown] = useState(false);
  const text = review.undelivered ?? '';
  const copy = (): void => {
    if (!navigator.clipboard) {
      setShown(true);
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => showToast('Copied', 'Your review, to paste where it should go'),
      () => setShown(true),
    );
  };
  return (
    <Stack className="desk-warning" data-kind="review" data-review={review.id} gap={4}>
      <Group gap="4px 8px" fz={12} c="blocked">
        <Text inherit flex="1 1 200px" miw={0} className="wrap-anywhere">
          {`⚠ Your review ${review.url ? `of ${linkLabel(review.url) ?? review.url} ` : ''}in crit finished, but no one could take it`}
        </Text>
        <Group gap={6}>
          <Button {...SMALL} data-action="review-copy" onClick={copy}>
            Copy
          </Button>
          <Button {...SMALL} data-action="review-show" onClick={() => setShown(!shown)}>
            {shown ? 'Hide' : 'Show'}
          </Button>
          <Button
            {...SMALL}
            data-action="review-dismiss"
            onClick={() => {
              void stopReview(review.id);
            }}
          >
            Dismiss
          </Button>
        </Group>
      </Group>
      {shown && (
        <Text
          component="pre"
          fz={12}
          className="m-0 max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere"
          data-review-text
        >
          {text}
        </Text>
      )}
    </Stack>
  );
}

/** A running Desk's topbar (DeskTopTitle, DeskTopRight). A pane's header is its drawer's (app/AgentDrawer.tsx). */
export const deskTopbar = (paneId: string, name: string, actions?: DeskActions): Topbar => ({
  left: <DesksButton name={name} />,
  title: <DeskTopTitle name={name} own={<PaneTitle paneId={paneId} desk />} />,
  right: <DeskTopRight name={name} actions={actions} />,
});

const StoppedTitle = () => <DeskState status="stopped" text="stopped" />;

export const stoppedDeskTopbar = (name: string): Topbar => ({
  left: <DesksButton name={name} />,
  title: <DeskTopTitle name={name} own={<StoppedTitle />} />,
  right: <DeskTopRight name={name} />,
});
