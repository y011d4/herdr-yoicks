/**
 * A Desk's Schedules (in SchedulesSheet.tsx's sheet): the list of its entry's `schedules`, each with a switch saved at
 * once, and one schedule's editor (+ Add a schedule, or Add from template…, the bridge's templates filled for this Desk).
 *
 * Its saves go over the file the form was filled from (useConfig's save with that rev), and the bridge reads them each
 * minute: no restart. A save, a Run now and their failures are said in the sheet, never by a toast (one would lie over
 * the button).
 */
import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Menu,
  Modal,
  Paper,
  Radio,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { confirmModal } from '../app/Modals.tsx';
import { back as historyBack } from '../app/nav.ts';
import { useSheetEscape } from '../app/sheet.ts';
import { useConfig } from '../settings/Config.tsx';
import { Section } from '../settings/Settings.tsx';
import { apiPost } from '../shared/api.ts';
import { store, subscribe } from '../shared/store.ts';
import { useWide } from '../theme.ts';
import { useMinute } from '../todos/Todos.tsx';
import type { ConfigResponse, ScheduleFields, ScheduleResult, ScheduleTemplate, ScheduleView } from '../types.ts';
import {
  clockTime,
  DAYS,
  dayName,
  fieldError,
  fieldsOf,
  MAX_LABEL,
  MAX_PROMPT,
  MAX_SCHEDULES,
  newScheduleId,
  statusText,
  wakeExample,
  whenText,
} from './schedules.ts';

const title = (f: ScheduleFields): string => f.label || f.id;
const blank = (id: string): ScheduleFields => ({
  id,
  label: '',
  enabled: true,
  at: '',
  every: 0,
  days: [],
  between: null,
  tz: '',
  command: '',
  wakeOn: '',
  prompt: '',
});

// the fields the editor shows a 400 under (config.json's keys)
const FIELDS = ['label', 'at', 'every', 'between', 'days', 'tz', 'command', 'wake_on', 'prompt'] as const;
type Field = (typeof FIELDS)[number] | 'save';
interface Failure {
  field: Field;
  text: string;
}

/** Where a failed save of `sent` says why: under the field of the schedule saved (`own`, its place in `sent`) that a 400
 *  names, else beside the button (`save`), a 400 of another schedule naming it by its title. */
function failure(failed: string, sent: ScheduleFields[], own: number): Failure {
  const e = fieldError(failed);
  if (e && e.at === own && (FIELDS as readonly string[]).includes(e.field))
    return { field: e.field as Field, text: e.text };
  return {
    field: 'save',
    text: e && e.at !== own && sent[e.at] ? `“${title(sent[e.at])}” (fix or delete it first): ${e.text}` : failed,
  };
}

export function Schedules({ name }: { name: string }) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const { config, error, busy, save } = useConfig(state);
  const now = useMinute();
  // the file as the form was filled from (its saves go over that one), and whether a save's file is still to be read in
  // (as Desk settings')
  const [base, setBase] = useState<ConfigResponse | null>(null);
  const [refill, setRefill] = useState(false);
  useEffect(() => {
    if (!config || (base && !refill)) return;
    setRefill(false);
    setBase(config);
  }, [config]);
  // the one on edit, by its id and the place of its row (two of one id, which the bridge flags, are two rows; a new one, -1,
  // isn't in the file yet, with the template it was filled from), or null: the list
  const [editing, setEditing] = useState<{ id: string; at: number; from?: ScheduleTemplate } | null>(null);
  const [saved, setSaved] = useState(false);
  const [listError, setListError] = useState('');
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.closest('.settings-sheet-body')?.scrollTo?.(0, 0);
  }, [editing]);

  const note = { fz: 13, c: 'dimmed', px: 4 } as const;
  if (!base || !config)
    return (
      <div className="px-4 pt-4">
        <Text {...note} id="schedules-note">
          {error || 'Loading…'}
        </Text>
      </div>
    );
  const entry = base.orchestrators.find((h) => h.name === name);
  const list = entry?.schedules ?? [];
  const o = state?.orchestrators?.find((x) => x.name === name);
  const view = (id: string): ScheduleView | undefined => o?.schedules?.find((v) => v.id === id);
  const locked = busy || !!config.problem;
  const full = locked || list.length >= MAX_SCHEDULES; // nothing more is added: a save on its way, a file it can't edit, ten of them

  /** Saves this Desk's whole list (`own`: the place in it of the one saved; `approve`: the user's approval of a command a
   *  Desk set, by id: its `pending`), then fills the form again from the file as it is now; why it failed, or null. Not while
   *  another one (`edited`: the place in `list` of the one saved or taken out) is one the bridge can't run: sent back as
   *  the form reads it, a value of the wrong type would come back as another (`"days": "mon"`, every day), and one the
   *  bridge refuses would stop the save anyway. */
  const saveList = async (
    next: ScheduleFields[],
    own: number,
    edited: number,
    approve?: Record<string, string>,
  ): Promise<Failure | null> => {
    const bad = list.find((c, i) => c.problem && i !== edited);
    if (bad)
      return { field: 'save', text: `“${title(bad)}” first (fix it in its desk.json, or delete it): ${bad.problem}` };
    const r = await save({ schedules: { desk: name, list: next, approve } }, base.rev);
    if (r.failed) return failure(r.failed, next, own);
    if (r.config) setBase(r.config);
    else setRefill(true);
    setSaved(!r.conflict); // a conflict is told by useConfig, the file shown as it is now
    return null;
  };
  const toggle = async (id: string, on: boolean): Promise<void> => {
    setListError('');
    const failed = await saveList(
      list.map((c) => fieldsOf(c.id === id ? { ...c, enabled: on } : c)),
      -1,
      -1,
    );
    if (failed) setListError(failed.text);
  };

  const at =
    editing === null
      ? -1
      : list[editing.at]?.id === editing.id
        ? editing.at
        : list.findIndex((c) => c.id === editing.id);
  return (
    <div
      id="screen-schedules"
      ref={top}
      className="px-4 pt-4 pb-[calc(var(--safe-bottom)+16px)]"
      onInput={() => setSaved(false)}
    >
      {editing !== null ? (
        <ScheduleEditor
          key={`${editing.id} ${base.rev} ${editing.from?.key ?? ''}`}
          s={at < 0 ? (editing.from?.fields ?? blank(editing.id)) : fieldsOf(list[at])}
          problem={list[at]?.problem ?? ''}
          pending={list[at]?.pending}
          isNew={at < 0}
          desk={name}
          timezone={base.timezone}
          view={view(editing.id)}
          now={now}
          running={!!o?.paneId}
          locked={locked}
          saved={saved}
          back={() => {
            setSaved(false);
            setEditing(null);
          }}
          onSave={(f) =>
            at < 0
              ? saveList([...list.map(fieldsOf), f], list.length, -1)
              : saveList(
                  list.map((c, i) => (i === at ? f : fieldsOf(c))),
                  at,
                  at,
                )
          }
          onApprove={(h) => saveList(list.map(fieldsOf), at, -1, { [list[at]!.id]: h })}
          onDelete={async () => {
            const failed = await saveList(list.filter((_, i) => i !== at).map(fieldsOf), -1, at);
            if (!failed) setEditing(null);
            return failed;
          }}
        />
      ) : (
        <>
          <Paper className="settings-section overflow-hidden" withBorder radius={10} bg="dark.7" mb={12} data-schedules>
            {!list.length && (
              <Text fz={13} c="dimmed" px={16} py={14} data-field="none">
                None yet. A schedule wakes this Desk at set times, or when a check it runs finds something new.
              </Text>
            )}
            {list.map((c, i) => {
              const st = statusText(c, view(c.id), now);
              return (
                <Group
                  key={`${i} ${c.id}`}
                  gap={12}
                  wrap="nowrap"
                  className="min-h-11 border-b border-(--color-border) px-4 py-3 last:border-b-0"
                  data-schedule={c.id}
                >
                  <UnstyledButton
                    flex={1}
                    miw={0}
                    onClick={() => {
                      setSaved(false);
                      setListError('');
                      setEditing({ id: c.id, at: i });
                    }}
                    data-action="schedule-open"
                  >
                    <Text fz={15} truncate>
                      {title(c)}
                    </Text>
                    <Text fz={12} c="dimmed" truncate data-field="when">
                      {whenText(c)}
                    </Text>
                    <Text
                      fz={12}
                      c={st.failed ? 'blocked' : 'dimmed'}
                      lineClamp={2}
                      data-field="status"
                      data-failed={st.failed ? '' : undefined}
                    >
                      {st.failed ? `⚠ ${st.text}` : st.text}
                    </Text>
                  </UnstyledButton>
                  <Switch
                    className="toggle"
                    size="lg"
                    withThumbIndicator={false}
                    aria-label={`${title(c)}: on`}
                    checked={c.enabled}
                    disabled={locked || !!c.problem}
                    onChange={(e) => {
                      void toggle(c.id, e.currentTarget.checked);
                    }}
                    data-action="schedule-enabled"
                  />
                </Group>
              );
            })}
          </Paper>
          {listError && (
            <Text c="blocked" fz={13} mb={10} px={4} data-field="error">
              {listError}
            </Text>
          )}
          <Group gap={8} mb={16}>
            <Button
              variant="default"
              h={36}
              px={12}
              fz={13}
              disabled={full}
              onClick={() => {
                setSaved(false);
                setListError('');
                setEditing({ id: newScheduleId(), at: -1 });
              }}
              data-action="schedule-add"
            >
              {list.length >= MAX_SCHEDULES ? `At most ${MAX_SCHEDULES} per Desk` : '+ Add a schedule'}
            </Button>
            {!!entry?.templates.length && (
              <Menu position="bottom-start" width={320}>
                <Menu.Target>
                  <Button variant="default" h={36} px={12} fz={13} disabled={full} data-action="schedule-from-template">
                    Add from template…
                  </Button>
                </Menu.Target>
                <Menu.Dropdown className="max-w-[calc(100vw-32px)]" data-templates>
                  {entry.templates.map((t) => (
                    <Menu.Item
                      key={t.key}
                      className="min-h-11"
                      data-template={t.key}
                      onClick={() => {
                        const id = t.fields.id || newScheduleId();
                        setSaved(false);
                        setListError('');
                        setEditing({ id, at: -1, from: { ...t, fields: { ...t.fields, id } } });
                      }}
                    >
                      <Text fz={15}>{t.label}</Text>
                      <Text fz={12} c="dimmed">
                        {t.about}
                      </Text>
                    </Menu.Item>
                  ))}
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
          <Text {...note} fz={12} id="schedules-note">
            {config.problem ||
              `Times are the PC's (${base.timezone}) unless a schedule has its own. A Desk that isn't running is never started: one at a time waits for its Start (12 hours at most), one every so many minutes goes on to its next time. Saved in config.json on the PC, for every device, and taken up within a minute.`}
          </Text>
        </>
      )}
    </div>
  );
}

type Errors = Partial<Record<Field, string>>;

// A time is typed, 24-hour, never picked: a native time input follows the browser's locale (AM/PM in some), and nothing
// makes it 24-hour. A phone gets its number pad (1800 is 18:00, clockTime); a blur tidies what was typed into HH:MM. No
// length limit: a paste of "06:00 PM" cut to its first five characters would read as the morning's 06:00.
const HHMM = 'as HH:MM, 24-hour (18:00)';
const timeField = {
  placeholder: 'HH:MM',
  inputMode: 'numeric',
  autoComplete: 'off',
  onBlur: (e: FocusEvent<HTMLInputElement>) => {
    const t = clockTime(e.currentTarget.value);
    if (t) e.currentTarget.value = t;
  },
} as const;

/** One schedule's fields: uncontrolled text inputs (read on Save; a State push never resets what is typed), what is
 *  picked (at or every, between or all day, the days, what wakes) as state. What the bridge refuses shows under the
 *  field it names. Run now runs it as config.json has it (so not while what is typed isn't saved), while its Desk
 *  runs, and says what it did. */
function ScheduleEditor({
  s,
  problem,
  pending,
  isNew,
  desk,
  timezone,
  view,
  now,
  running,
  locked,
  saved,
  back,
  onSave,
  onApprove,
  onDelete,
}: {
  s: ScheduleFields;
  problem: string;
  pending?: string;
  isNew: boolean;
  desk: string;
  timezone: string;
  view?: ScheduleView;
  now: number;
  running: boolean;
  locked: boolean;
  saved: boolean;
  back: () => void;
  onSave: (f: ScheduleFields) => Promise<Failure | null>;
  onApprove: (hash: string) => Promise<Failure | null>;
  onDelete: () => Promise<Failure | null>;
}) {
  const label = useRef<HTMLInputElement>(null);
  const atTime = useRef<HTMLInputElement>(null);
  const every = useRef<HTMLInputElement>(null);
  const from = useRef<HTMLInputElement>(null);
  const to = useRef<HTMLInputElement>(null);
  const tz = useRef<HTMLInputElement>(null);
  const command = useRef<HTMLTextAreaElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<'at' | 'every'>(s.every ? 'every' : 'at');
  const [windowed, setWindowed] = useState(!!s.between);
  const [days, setDays] = useState<string[]>(s.days.length ? s.days : [...DAYS]);
  // Wake the Desk: every time, or only when a check finds something new (its command kept while hidden, as typed); a new
  // check counts new lines (a file's without wake_on is change, the bridge's default)
  const [check, setCheck] = useState(!!s.command);
  const [wakeOn, setWakeOn] = useState(s.command ? s.wakeOn : s.wakeOn || 'new_lines');
  const [, redraw] = useReducer((n: number) => n + 1, 0); // the example follows what is typed
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false); // typed or picked since it was filled: Run now would run the file's, not this
  const [run, setRun] = useState<{ busy?: boolean; result?: ScheduleResult; error?: string }>({});
  const pick =
    <T,>(set: (v: T) => void) =>
    (v: T): void => {
      setDirty(true);
      set(v);
    };
  // the check's command over the whole screen (CheckEditor), on a history entry of its own over the sheet's (its mark kept)
  const [big, setBig] = useState(false);
  const expand = (): void => {
    history.pushState({ ...history.state, checkEditor: true }, '');
    setBig(true);
  };
  const shrink = useCallback((): void => {
    setBig(false);
    if (history.state?.checkEditor) historyBack();
  }, []); // (back: the props', All schedules)

  const save = async (): Promise<void> => {
    const time = (i: HTMLInputElement | null): string => clockTime(i!.value) ?? '';
    const f: ScheduleFields = {
      ...s,
      label: label.current!.value.trim(),
      at: mode === 'at' ? time(atTime.current) : '',
      every: mode === 'every' ? Number(every.current!.value) : 0,
      days: days.length === DAYS.length ? [] : DAYS.filter((d) => days.includes(d)),
      between: mode === 'every' && windowed ? [time(from.current), time(to.current)] : null,
      tz: tz.current!.value.trim(),
      command: check ? command.current!.value.trim() : '',
      prompt: prompt.current!.value.trim(),
    };
    f.wakeOn = f.command ? wakeOn : '';
    const found: Errors = {
      command: check && !f.command ? 'A command to run, or pick Every time' : '',
      at: mode === 'at' && !f.at ? (atTime.current!.value.trim() ? `A time ${HHMM}` : 'A time') : '',
      every:
        mode === 'every' && !(Number.isInteger(f.every) && f.every >= 1 && f.every <= 1440) ? '1 to 1440 minutes' : '',
      between: !f.between
        ? ''
        : !f.between[0] || !f.between[1]
          ? `Two times ${HHMM}`
          : f.between[0] === f.between[1]
            ? 'Two different times'
            : '',
      days: days.length ? '' : 'At least one day',
      prompt: !f.prompt
        ? 'What the Desk is to do'
        : [...f.prompt].length > MAX_PROMPT
          ? `At most ${MAX_PROMPT} characters`
          : '',
      label: [...f.label].length > MAX_LABEL ? `At most ${MAX_LABEL} characters` : '',
    };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    setBusy(true);
    const failed = await onSave(f);
    // saved: the sheet fills the fields again from the file (a new rev: this editor is gone by then; the same, as a save
    // that changed nothing leaves it: what it shows is the file's)
    setBusy(false);
    if (failed) setErrors({ [failed.field]: failed.text });
    else setDirty(false);
  };
  const remove = async (): Promise<void> => {
    if (
      !(await confirmModal(
        `Delete “${title(s)}”?`,
        "It is taken out of its Desk's desk.json (the backups on the PC keep it), and runs no more.",
        'Delete',
        true,
      ))
    )
      return;
    setBusy(true);
    const failed = await onDelete();
    setBusy(false);
    if (failed) setErrors({ save: failed.text });
  };
  const approve = async (hash: string): Promise<void> => {
    setBusy(true);
    const failed = await onApprove(hash);
    setBusy(false);
    if (failed) setErrors({ save: failed.text });
  };
  const runNow = async (): Promise<void> => {
    setRun({ busy: true });
    try {
      const r = await apiPost<{ ok: true; result: ScheduleResult }>(
        `/api/orchestrators/${encodeURIComponent(desk)}/schedules/${encodeURIComponent(s.id)}/run`,
      );
      setRun(r.result ? { result: r.result } : { error: 'it was turned off, deleted or changed meanwhile' });
    } catch (err) {
      setRun({ error: (err as Error).message });
    }
  };

  const off = busy || locked;
  const st = isNew ? null : statusText({ ...s, problem }, view, now);
  const why = !running
    ? 'Its Desk isn’t running'
    : !s.enabled
      ? 'It is off'
      : problem
        ? ''
        : dirty
          ? 'Save first: it runs as saved'
          : '';
  const field = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, mb: 12 } as const;
  const err = (k: keyof Errors) => errors[k] || undefined;
  const pills = { h: 36, px: 0, fz: 13 } as const;
  const lines = wakeOn === 'new_lines'; // else change: '', or one the bridge refuses (none of the two is shown picked)
  const example = wakeExample(
    (label.current?.value ?? s.label).trim() || s.id,
    (mode === 'at' && clockTime(atTime.current?.value ?? s.at)) || new Date(now).toTimeString().slice(0, 5),
    check ? (lines ? 'new_lines' : 'change') : null,
    prompt.current?.value ?? s.prompt,
  );
  return (
    <div
      data-schedule-editor={s.id}
      onInput={() => {
        setDirty(true);
        redraw();
      }}
    >
      <Button
        variant="subtle"
        color="gray"
        h={32}
        px={6}
        mb={8}
        fz={13}
        disabled={busy}
        onClick={back}
        data-action="schedule-back"
      >
        ← All schedules
      </Button>
      <Section title={isNew ? 'New schedule' : 'Schedule'}>
        {/* nothing typed or picked while a save or a delete is on its way: the file read after it fills the fields again */}
        <fieldset disabled={off} className="m-0 min-w-0 border-0 px-4 py-3">
          {problem && <Text fz={13} c="blocked" mb={10} data-field="problem">{`It doesn’t run: ${problem}`}</Text>}
          {/* a command its Desk set: shown whole, as it would run, until the user approves that very text (its hash) */}
          {pending && (
            <div className="mb-3" data-field="pending">
              <Text fz={13} c="blocked" mb={6}>
                Its Desk set this check command. Nothing of this schedule runs until you approve it, exactly as shown
                (or change it, or delete the schedule):
              </Text>
              <Paper withBorder radius={8} bg="dark.8" px={10} py={8} mb={8}>
                <Text component="pre" fz={12} className="m-0 font-mono break-all whitespace-pre-wrap">
                  {s.command}
                </Text>
              </Paper>
              <Button
                h={36}
                px={14}
                fz={13}
                disabled={off}
                onClick={() => {
                  void approve(pending);
                }}
                data-action="schedule-approve"
              >
                Approve
              </Button>
            </div>
          )}
          {st && !problem && !pending && (
            <Text fz={13} c={st.failed ? 'blocked' : 'dimmed'} mb={12} data-field="last">
              {st.failed ? `⚠ ${st.text}` : st.text}
            </Text>
          )}
          <TextInput
            ref={label}
            label="Name"
            description={`Its title in the app and in the Desk’s message (${isNew ? 'optional' : `empty: its id, ${s.id}`})`}
            defaultValue={s.label}
            error={err('label')}
            data-field="label"
            {...field}
          />

          <Text fz={14} fw={500} mb={4}>
            When
          </Text>
          <SegmentedControl
            fullWidth
            mb={10}
            value={mode}
            onChange={pick((v: string) => setMode(v as 'at' | 'every'))}
            data-field="mode"
            data={[
              { label: 'At a time', value: 'at' },
              { label: 'Every…', value: 'every' },
            ]}
          />
          {mode === 'at' ? (
            <TextInput
              ref={atTime}
              aria-label="At"
              description="Once a day, at this time (24-hour)"
              defaultValue={s.at}
              error={err('at')}
              data-field="at"
              {...field}
              {...timeField}
            />
          ) : (
            <>
              <TextInput
                ref={every}
                type="number"
                inputMode="numeric"
                min={1}
                max={1440}
                aria-label="Every"
                description="Counted from midnight, or from the start of its window"
                rightSection={
                  <Text span fz={13} c="dimmed">
                    min
                  </Text>
                }
                rightSectionWidth={44}
                defaultValue={s.every || ''}
                error={err('every')}
                data-field="every"
                {...field}
              />
              <Checkbox
                label="Only between two times"
                checked={windowed}
                onChange={(e) => pick(setWindowed)(e.currentTarget.checked)}
                mb={10}
                data-field="window"
              />
              {windowed && (
                <>
                  <Group gap={8} wrap="nowrap" align="center">
                    <TextInput
                      ref={from}
                      aria-label="From"
                      defaultValue={s.between?.[0]}
                      flex={1}
                      data-field="from"
                      {...field}
                      {...timeField}
                      mb={0}
                    />
                    <Text fz={13} c="dimmed">
                      to
                    </Text>
                    <TextInput
                      ref={to}
                      aria-label="To"
                      defaultValue={s.between?.[1]}
                      flex={1}
                      data-field="to"
                      {...field}
                      {...timeField}
                      mb={0}
                    />
                  </Group>
                  <Text fz={12} c={errors.between ? 'blocked' : 'dimmed'} mt={4} mb={12} data-field="between-note">
                    {errors.between || 'From the first until before the second (24-hour); a window can pass midnight'}
                  </Text>
                </>
              )}
            </>
          )}
          <Group gap={4} grow wrap="nowrap" mb={errors.days ? 4 : 12} role="group" aria-label="Days" data-field="days">
            {DAYS.map((d) => {
              const on = days.includes(d);
              return (
                <Button
                  key={d}
                  {...pills}
                  miw={0}
                  variant={on ? 'filled' : 'default'}
                  aria-pressed={on}
                  data-day={d}
                  onClick={() => pick(setDays)(on ? days.filter((x) => x !== d) : [...days, d])}
                >
                  {dayName(d)}
                </Button>
              );
            })}
          </Group>
          {errors.days && (
            <Text fz={12} c="blocked" mb={12} data-field="days-error">
              {errors.days}
            </Text>
          )}
          <TextInput
            ref={tz}
            label="Time zone"
            description={`As Europe/Paris; empty: the PC’s (${timezone})`}
            defaultValue={s.tz}
            error={err('tz')}
            data-field="tz"
            {...field}
          />

          <div data-field="wake">
            <Text fz={14} fw={500} mb={6}>
              Wake the Desk
            </Text>
            <Radio.Group
              value={check ? 'check' : 'always'}
              onChange={pick((v: string) => setCheck(v === 'check'))}
              mb={12}
              data-field="trigger"
            >
              <Stack gap={10}>
                <Radio value="always" label="Every time" description="It gets your instruction at each time" />
                <Radio
                  value="check"
                  label="Only when a check finds something new"
                  description="A command runs on the PC first: nothing new, no wake-up"
                />
              </Stack>
            </Radio.Group>
            {/* hidden, not gone, with Every time: its command stays as typed; its box grows with a script, up to 320px
                (field-sizing; a browser without it shows 4 rows); ⤢ in its corner opens it over the whole screen */}
            <div className={check ? 'mb-3 ml-2 border-l-2 border-(--color-border) pl-3' : 'hidden'} data-field="check">
              <Textarea
                ref={command}
                label="Check command"
                rows={4}
                defaultValue={s.command}
                error={err('command')}
                data-field="command"
                {...field}
                rightSection={
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size={36}
                    aria-label="Open in a larger editor"
                    onClick={expand}
                    data-action="check-expand"
                  >
                    {EXPAND_ICON}
                  </ActionIcon>
                }
                rightSectionWidth={44}
                rightSectionPointerEvents="all"
                rightSectionProps={{ className: 'items-start pt-1' }}
                classNames={{ input: 'font-mono field-sizing-content min-h-24 max-h-80' }}
                description="A command or a whole script, run on the PC by /bin/sh (or the #! line's interpreter) in your home directory, 30 s at most. An exit other than 0 is a failure: retried, and you are alerted"
              />
              <CheckEditor opened={big} close={shrink} field={command} />
              <Text fz={14} fw={500} mb={4}>
                Something new is
              </Text>
              <SegmentedControl
                fullWidth
                mb={4}
                value={wakeOn || 'change'}
                onChange={pick((v: string) => setWakeOn(v as ScheduleFields['wakeOn']))}
                data-field="wake-on"
                data={[
                  { label: 'A new line', value: 'new_lines' },
                  { label: 'Any change', value: 'change' },
                ]}
              />
              <Text fz={12} c={errors.wake_on ? 'blocked' : 'dimmed'} data-field="wake-on-note">
                {errors.wake_on ||
                  `${lines ? 'A line its last check didn’t print: the Desk gets just those lines.' : 'An output unlike the last one sent: the Desk gets all of it.'} Its first run only notes what is there now.`}
              </Text>
            </div>
            <Textarea
              ref={prompt}
              label="Instruction for the Desk"
              description={check ? 'What it is to do with what the check found' : 'What it is to do, in your words'}
              rows={4}
              defaultValue={s.prompt}
              error={err('prompt')}
              data-field="prompt"
              {...field}
              autoCapitalize="sentences"
              autoCorrect="on"
              spellCheck
            />
            <Text fz={14} fw={500} mb={4}>
              What the Desk gets{' '}
              <Text span fz={12} c="dimmed" fw={400}>
                · an example
              </Text>
            </Text>
            <Paper withBorder radius={8} bg="dark.8" px={10} py={8} mb={12} data-field="example">
              <Text component="pre" fz={12} c="dimmed" className="m-0 font-mono break-words whitespace-pre-wrap">
                {example.join('\n')}
              </Text>
            </Paper>
          </div>

          {errors.save && (
            <Text c="blocked" fz={13} mb={10} data-field="error">
              {errors.save}
            </Text>
          )}
          <Group gap={12}>
            <Button
              h={36}
              px={18}
              fz={13}
              disabled={off}
              onClick={() => {
                void save();
              }}
              data-action="schedule-save"
            >
              {isNew ? 'Add' : 'Save'}
            </Button>
            {saved && !dirty && (
              <Text fz={13} c="dimmed" data-field="saved">
                Saved.
              </Text>
            )}
          </Group>
          {!isNew && (
            <div className="mt-3.5 border-t border-(--color-border) pt-3" data-run>
              <Group gap={10}>
                <Button
                  variant="default"
                  h={36}
                  px={12}
                  fz={13}
                  disabled={!!why || !!problem || !!pending || run.busy}
                  onClick={() => {
                    void runNow();
                  }}
                  data-action="schedule-run"
                >
                  {run.busy ? 'Running…' : 'Run now'}
                </Button>
                {why && (
                  <Text fz={12} c="dimmed" data-field="run-why">
                    {why}
                  </Text>
                )}
              </Group>
              {(run.result || run.error) && (
                <Text
                  fz={13}
                  mt={8}
                  c={run.result?.ok ? 'dimmed' : 'blocked'}
                  data-field="run-result"
                  data-failed={run.result?.ok ? undefined : ''}
                >
                  {run.result ? `${run.result.ok ? '' : '⚠ '}${run.result.text}` : `⚠ ${run.error}`}
                </Text>
              )}
              <Button
                variant="default"
                h={36}
                px={12}
                fz={13}
                mt={14}
                c="blocked"
                disabled={off}
                onClick={() => {
                  void remove();
                }}
                data-action="schedule-delete"
              >
                Delete…
              </Button>
            </div>
          )}
        </fieldset>
      </Section>
    </div>
  );
}

// two arrows out to the corners: open larger
const EXPAND_ICON = (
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
    <path d="M15 3h6v6" />
    <path d="M9 21H3v-6" />
    <path d="M21 3l-7 7" />
    <path d="M3 21l7-7" />
  </svg>
);

/** Tab types four spaces in a script (Shift+Tab still leaves the field), through the browser's own insert where it has one,
 *  so Undo takes them back. */
function tabSpaces(e: KeyboardEvent<HTMLTextAreaElement>): void {
  if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
  e.preventDefault(); // before Mantine's focus trap, which leaves a handled Tab alone
  const t = e.currentTarget;
  if (document.execCommand?.('insertText', false, '    ')) return;
  t.setRangeText('    ', t.selectionStart, t.selectionEnd, 'end');
  t.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The check's command over the whole screen, to read and write a script: monospace, unwrapped (a long line scrolls
 *  sideways), Tab typing spaces, the box over the keyboard (--app-height, as the agent drawer's) and clear of the notch
 *  and the home bar. What is typed goes into the editor's own field (`field`) as it is typed, so Done, Escape (its own:
 *  not the sheet's under it, sheet.ts) and the phone's Back (its history entry) only close it. Focus starts on no field on
 *  a phone (its keyboard would cover what is to be read), in the text on a PC. */
function CheckEditor({
  opened,
  close,
  field,
}: {
  opened: boolean;
  close: () => void;
  field: RefObject<HTMLTextAreaElement | null>;
}) {
  const wide = useWide();
  useSheetEscape(opened ? close : null);
  useEffect(() => {
    if (!opened) return;
    const onPop = (): void => {
      if (!history.state?.checkEditor) close();
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, [opened, close]);
  return (
    <Modal.Root
      opened={opened}
      onClose={close}
      closeOnEscape={false}
      fullScreen
      lockScroll={false}
      transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      classNames={{
        content: 'settings-sheet flex h-(--app-height,100dvh) flex-col overflow-hidden',
        header: 'settings-sheet-head',
        title: 'settings-sheet-title',
        body: 'flex min-h-0 flex-1 flex-col p-0 pb-(--safe-bottom)',
      }}
    >
      <Modal.Overlay />
      <Modal.Content data-check-editor>
        <Modal.Header>
          <Modal.Title>Check command</Modal.Title>
          <Button h={32} px={14} fz={13} onClick={close} data-action="check-done">
            Done
          </Button>
        </Modal.Header>
        <Modal.Body>
          {!wide && <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>}
          <Textarea
            aria-label="Check command"
            defaultValue={field.current?.value}
            wrap="off"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            data-autofocus={wide || undefined}
            onKeyDown={tabSpaces}
            onInput={(e) => {
              field.current!.value = e.currentTarget.value;
            }}
            classNames={{
              root: 'flex min-h-0 flex-1 flex-col',
              wrapper: 'flex min-h-0 flex-1 flex-col',
              input: 'min-h-0 flex-1 rounded-none border-0 px-3 py-2.5 font-mono',
            }}
          />
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
