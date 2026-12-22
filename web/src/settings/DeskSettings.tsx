/**
 * A Desk's entry (its desk.json and env.json, in desks/<name>/) in Settings' Desks. Its env's other variables go by
 * name alone: a value is set anew or taken out, never shown. One more Desk is the same form with a name to give
 * (NEW_DESK).
 *
 * The form saves over the files its fields were filled from (useConfig's save with that rev): a file changed meanwhile,
 * on the PC or by another device, is shown again instead, the change not made. The bridge reads its Desks at its start,
 * so each save here waits for a restart (Settings' ConfigStale banner).
 */
import { Button, Group, Input, PasswordInput, Switch, Text, Textarea, TextInput } from '@mantine/core';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { confirmModal } from '../app/Modals.tsx';
import { NEW_DESK, type SettingsField } from '../app/nav.ts';
import { showToast } from '../shared/notify.ts';
import { store, subscribe } from '../shared/store.ts';
import type { ConfigDesk, ConfigEdit, ConfigResponse } from '../types.ts';
import { type SaveResult, useConfig } from './Config.tsx';
import { Section } from './Settings.tsx';

type DeskFields = NonNullable<ConfigEdit['orchestrators']>[number];

const DESK_NAME = /^[A-Za-z0-9_-]{1,32}$/; // internal/desk's nameRE, at most 32: a directory's name, and the Desk's route
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/; // internal/desk's envNameRE and maxEnvName
/** Why a directory's path can't be saved ('' = it can; empty is "none"). */
const pathError = (path: string): string =>
  path === '' || path.startsWith('/') || path.startsWith('~/') ? '' : 'A path starting with / or ~/';
/** A Desk's auto_compact (tokens): the default, the key's absence, and the least one but 0, off (internal/desk's). */
const AUTO_COMPACT = 150_000,
  AUTO_COMPACT_MIN = 50_000;
/** A Desk's color: internal/desk's DeskColors, in its order (its test checks), each with style.css's shade. */
export const DESK_COLORS = ['red', 'orange', 'lime', 'green', 'cyan', 'blue', 'violet', 'pink'];
// an entry as the form has it: a label that is only the name's stand-in is none
const fields = (o: ConfigDesk): DeskFields => ({
  name: o.name,
  label: o.label === o.name ? '' : o.label,
  claudeConfigDir: o.claudeConfigDir,
  codexHome: o.codexHome,
  color: o.color,
});

/** A Desk's fields; a new one's name too, which then stays (its directory, its to-do list, its session and the app's
 *  own records go by it). Uncontrolled inputs, read on Save. Move earlier and Move later (`place`: where it is among how
 *  many) save the fields as they are too, so what was typed isn't dropped by a move; so does a change to its env's other
 *  variables (`env`: their names; the bridge sends no value). */
function DeskEditor({
  desk,
  taken,
  locked,
  place,
  env,
  repos = [],
  autoCompact = AUTO_COMPACT,
  saved,
  onSave,
  extra,
  takeField,
}: {
  desk: DeskFields | null;
  taken: string[];
  locked: boolean;
  place?: { at: number; of: number };
  env?: string[];
  repos?: string[];
  autoCompact?: number;
  saved: boolean;
  takeField?: () => SettingsField | null;
  onSave: (h: DeskFields, move: -1 | 0 | 1) => Promise<string>;
  extra?: ReactNode;
}) {
  const name = useRef<HTMLInputElement>(null);
  const label = useRef<HTMLInputElement>(null);
  const colors = useRef<HTMLDivElement>(null);
  const claude = useRef<HTMLInputElement>(null);
  const codex = useRef<HTMLInputElement>(null);
  const repoList = useRef<HTMLTextAreaElement>(null);
  const autoOn = useRef<HTMLInputElement>(null);
  const autoAt = useRef<HTMLInputElement>(null);
  const envName = useRef<HTMLInputElement>(null);
  const envValue = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<{
    name?: string;
    claude?: string;
    codex?: string;
    repos?: string;
    autoAt?: string;
    save?: string;
    envName?: string;
    envValue?: string;
    env?: string;
  }>({});
  const [busy, setBusy] = useState(false);
  // the variable whose new value is being typed ('': one more, its name too), or null
  const [setting, setSetting] = useState<string | null>(null);
  // opened from the repository picker's Edit…: its Repositories in view and focused, once (an effect: StrictMode runs one twice)
  useEffect(() => {
    if (takeField?.() !== 'repos') return;
    repoList.current!.focus();
    repoList.current!.scrollIntoView({ block: 'center' });
  }, []);
  const save = async (move: -1 | 0 | 1 = 0, change?: Record<string, string | null>): Promise<void> => {
    const h: DeskFields = {
      name: desk?.name ?? name.current!.value.trim(),
      label: label.current!.value.trim(),
      claudeConfigDir: claude.current!.value.trim(),
      codexHome: codex.current!.value.trim(),
      color: colors.current!.querySelector<HTMLInputElement>(':checked')!.value,
      repos: repoList
        .current!.value.split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      autoCompact: autoOn.current!.checked ? Number(autoAt.current!.value) : 0,
      ...(change ? { env: change } : {}),
    };
    const at = h.autoCompact!,
      on = autoOn.current!.checked; // on, an empty field is no 0
    const found = {
      name: desk
        ? ''
        : !DESK_NAME.test(h.name)
          ? 'Letters, digits, - and _ (at most 32)'
          : taken.includes(h.name)
            ? 'There is a Desk of that name'
            : '',
      claude: pathError(h.claudeConfigDir),
      codex: pathError(h.codexHome),
      repos: h.repos!.some(pathError) ? 'Each line a path starting with / or ~/' : '',
      autoAt:
        !on || (Number.isInteger(at) && at >= AUTO_COMPACT_MIN)
          ? ''
          : `A whole number of tokens, at least ${AUTO_COMPACT_MIN}`,
    };
    setErrors(found);
    if (found.name || found.claude || found.codex || found.repos || found.autoAt) return;
    setBusy(true);
    const failed = await onSave(h, move);
    setBusy(false); // saved: the sheet fills the fields again from the file (this editor is gone by then)
    if (failed) setErrors(change ? { env: failed } : { save: failed });
  };
  const setEnv = (): void => {
    const n = setting || envName.current!.value.trim(),
      v = envValue.current!.value.trim();
    const bad = {
      envName: setting
        ? ''
        : !ENV_NAME.test(n)
          ? 'Letters, digits and _, not starting with a digit'
          : (env ?? []).includes(n)
            ? 'It is there: replace its value'
            : '',
      envValue: v ? '' : 'A value',
    };
    setErrors(bad);
    if (!bad.envName && !bad.envValue) void save(0, { [n]: v });
  };
  const dropEnv = async (n: string): Promise<void> => {
    if (
      await confirmModal(
        `Take ${n} out of ${desk!.name}’s env?`,
        'Its value can’t be shown here, so the app can’t bring it back: the backups of env.json on the PC have it.',
        'Take out',
        true,
      )
    )
      void save(0, { [n]: null });
  };
  const field = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, mb: 10 } as const;
  const off = busy || locked;
  return (
    <div className="desk-editor px-4 py-3" data-desk-editor={desk?.name ?? ''}>
      {desk ? (
        // as it is written (a section's title would be in capitals): the one thing here that stays
        <Text fz={13} c="dimmed" mb={12} data-field="fixed-name">
          {'Name '}
          <Text span c="var(--color-text)" ff="monospace">
            {desk.name}
          </Text>
          : its directory and its address in the app
        </Text>
      ) : (
        <TextInput
          ref={name}
          label="Name"
          description="Its directory and its address in the app: it can't be changed later"
          placeholder="work"
          error={errors.name}
          data-field="name"
          {...field}
        />
      )}
      <TextInput
        ref={label}
        label="Label"
        description="Its title in the app (empty: its name)"
        defaultValue={desk?.label}
        maxLength={40}
        data-field="label"
        {...field}
      />
      <Input.Wrapper
        labelElement="div"
        label="Color"
        description="The whole app takes it while this Desk is open, on every device (no restart)"
        mb={10}
      >
        <div
          ref={colors}
          role="radiogroup"
          aria-label="Color"
          className="mt-1.5 flex flex-wrap gap-2.5"
          data-field="color"
        >
          {['', ...DESK_COLORS].map((c) => (
            <input
              key={c}
              type="radio"
              name="desk-color"
              value={c}
              defaultChecked={c === (desk?.color ?? '')}
              aria-label={c || 'none'}
              title={c || 'none'}
              className="desk-swatch"
              data-desk-color={c || undefined}
            />
          ))}
        </div>
      </Input.Wrapper>
      <TextInput
        ref={claude}
        label="Claude account directory"
        description="CLAUDE_CONFIG_DIR (empty: the default account)"
        placeholder="~/.config/claude/work"
        defaultValue={desk?.claudeConfigDir}
        error={errors.claude}
        data-field="claude"
        {...field}
      />
      <TextInput
        ref={codex}
        label="Codex home"
        description="CODEX_HOME, for its Codex workers (empty: none)"
        placeholder="~/.config/codex/work"
        defaultValue={desk?.codexHome}
        error={errors.codex}
        data-field="codex"
        {...field}
      />
      <Textarea
        ref={repoList}
        label="Repositories"
        description="One directory per line: its composer offers them, to say which one a message is about (read as they are, no restart)"
        placeholder={'~/src/app\n~/src/site'}
        defaultValue={repos.join('\n')}
        rows={Math.min(Math.max(repos.length + 1, 2), 8)}
        error={errors.repos}
        data-field="repos"
        {...field}
      />
      <Switch
        ref={autoOn}
        label="Compact early"
        defaultChecked={autoCompact !== 0}
        mb={8}
        data-field="auto-compact"
        description="Its conversation is summarized between turns, none of its workers working, once its context passes this many tokens: each wake-up then reads less (no restart)"
      />
      <TextInput
        ref={autoAt}
        type="number"
        inputMode="numeric"
        min={AUTO_COMPACT_MIN}
        step={10000}
        aria-label="Compact early past, in tokens"
        defaultValue={autoCompact || AUTO_COMPACT}
        error={errors.autoAt}
        data-field="auto-compact-at"
        {...field}
      />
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
          data-action="desk-save"
        >
          {desk ? 'Save' : 'Add'}
        </Button>
        {saved && (
          <Text fz={13} c="dimmed" data-field="saved">
            Saved.
          </Text>
        )}
      </Group>
      {place && (
        <Group gap={10} mt={14} className="border-t border-(--color-border) pt-3">
          <Text
            fz={13}
            c="dimmed"
            className="w-full lg:w-auto lg:flex-1"
            data-field="place"
          >{`${place.at + 1} of ${place.of} in the list of Desks`}</Text>
          <Button
            variant="default"
            h={36}
            px={12}
            fz={13}
            disabled={off || place.at === 0}
            onClick={() => {
              void save(-1);
            }}
            data-action="desk-up"
          >
            Move earlier
          </Button>
          <Button
            variant="default"
            h={36}
            px={12}
            fz={13}
            disabled={off || place.at === place.of - 1}
            onClick={() => {
              void save(1);
            }}
            data-action="desk-down"
          >
            Move later
          </Button>
        </Group>
      )}
      {env && (
        <div className="mt-3.5 border-t border-(--color-border) pt-3" data-env>
          <Text fz={14} fw={600}>
            Other environment variables
          </Text>
          <Text fz={12} c="dimmed" mb={6}>
            For its orchestrator. A value is never shown once saved: replace it, or take the variable out.
          </Text>
          {env.map((n) => (
            <Group key={n} gap={8} wrap="nowrap" className="min-h-11" data-env-var={n}>
              <Text ff="monospace" fz={13} flex={1} truncate>
                {n}
              </Text>
              <Text fz={13} c="dimmed" aria-label="its value is hidden">
                ••••
              </Text>
              <Button
                variant="default"
                h={32}
                px={10}
                fz={13}
                disabled={off}
                onClick={() => {
                  setErrors({});
                  setSetting(n);
                }}
                data-action="env-replace"
              >
                Replace
              </Button>
              <Button
                variant="default"
                h={32}
                px={10}
                fz={13}
                c="blocked"
                disabled={off}
                onClick={() => {
                  void dropEnv(n);
                }}
                data-action="env-remove"
              >
                Take out
              </Button>
            </Group>
          ))}
          {errors.env && (
            <Text c="blocked" fz={13} my={8} data-field="env-error">
              {errors.env}
            </Text>
          )}
          {setting === null ? (
            <Button
              variant="default"
              h={36}
              px={12}
              fz={13}
              mt={6}
              disabled={off}
              onClick={() => {
                setErrors({});
                setSetting('');
              }}
              data-action="env-add"
            >
              Add a variable
            </Button>
          ) : (
            <div className="mt-2" data-env-editor={setting}>
              {setting === '' && (
                <TextInput
                  ref={envName}
                  label="Name"
                  placeholder="GH_HOST"
                  error={errors.envName}
                  data-field="env-name"
                  {...field}
                />
              )}
              <PasswordInput
                ref={envValue}
                label={setting ? `New value of ${setting}` : 'Value'}
                description="Hidden as you type (the eye shows it); once saved, never shown again"
                error={errors.envValue}
                autoComplete="new-password"
                visibilityToggleFocusable
                data-field="env-value"
                {...field}
              />
              <Group gap={10}>
                <Button h={36} px={18} fz={13} disabled={off} onClick={setEnv} data-action="env-set">
                  {setting ? 'Set' : 'Add'}
                </Button>
                <Button
                  h={36}
                  px={18}
                  fz={13}
                  variant="default"
                  onClick={() => {
                    setErrors({});
                    setSetting(null);
                  }}
                  data-action="env-cancel"
                >
                  Cancel
                </Button>
              </Group>
            </div>
          )}
        </div>
      )}
      {extra}
    </div>
  );
}

/** Settings' part for `name` (NEW_DESK: one more; `onAdded` then names the Desk it added, which the part shows from then on);
 *  `takeField`: the field Settings opened to show (openSettings's), which its first form takes. */
export function DeskSettings({
  name,
  takeField,
  onAdded,
}: {
  name: string;
  takeField?: () => SettingsField | null;
  onAdded: (name: string) => void;
}) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const { config, error, busy, save } = useConfig(state);
  // the file as the form's fields were filled from: its saves go over that one, so a read that brings another in
  // under it (an edit at the PC, another device's) makes them a conflict, not a loss
  const [base, setBase] = useState<ConfigResponse | null>(null);
  const [saved, setSaved] = useState(false); // said in the sheet, as its Rules' save is
  // a save went through but the file as saved isn't read yet: the next read is the form's, and until then nothing is
  // said about what the file has (a Desk just added isn't "gone")
  const [refill, setRefill] = useState(false);
  useEffect(() => {
    if (!config || (base && !refill)) return;
    setRefill(false);
    setBase(config);
  }, [config]);

  const note = { fz: 13, c: 'dimmed', px: 4 } as const;
  if (!base || !config)
    return (
      <Text {...note} mb={16} id="desk-settings-note">
        {error || 'Loading…'}
      </Text>
    );
  const adding = name === NEW_DESK;
  const desks = base.orchestrators.map(fields);
  const at = desks.findIndex((h) => h.name === name);
  const entry = base.orchestrators[at];
  const running = !!state?.orchestrators?.find((o) => o.name === name)?.paneId;
  const editable = !config.problem;

  /** After a save of this sheet's: the fields are filled again from the file as it is now. Why it failed, or ''. */
  const done = (r: SaveResult): string => {
    if (r.failed) return r.failed;
    if (r.config) setBase(r.config);
    else setRefill(true);
    setSaved(!r.conflict);
    return '';
  };
  /** The form's save: this Desk's fields in its entry's place (a new one after the others), moved by `move`. */
  const saveDesk = async (h: DeskFields, move: -1 | 0 | 1): Promise<string> => {
    const next = adding ? [...desks, h] : desks.map((x) => (x.name === h.name ? h : x));
    const i = next.findIndex((x) => x.name === h.name);
    if (move && next[i + move]) [next[i], next[i + move]] = [next[i + move], next[i]];
    const r = await save({ orchestrators: next }, base.rev);
    if (adding && !r.failed && !r.conflict) onAdded(h.name);
    return done(r);
  };
  const remove = async (): Promise<void> => {
    if (
      !(await confirmModal(
        `Take ${name} out?`,
        `Its directory (desks/${name}/ in yoicks's data directory on the PC), with its rules (local.md), to-do list, session and env, moves to removed/ beside it: delete it there, or move it back to have it again. It leaves the app when the bridge restarts.`,
        'Take out',
        true,
      ))
    )
      return;
    const failed = done(await save({ orchestrators: desks.filter((h) => h.name !== name) }, base.rev));
    if (failed) showToast('Could not save it', failed);
  };

  return (
    <div id="screen-desk-settings" onInput={() => setSaved(false)}>
      {adding || entry ? (
        <Section title={adding ? 'New Desk' : 'Label, account and environment'}>
          {entry?.problem && (
            <Text fz={13} c="blocked" px={16} pt={12} data-field="problem">
              {entry.problem}
            </Text>
          )}
          <DeskEditor
            key={`${name} ${base.rev}`}
            desk={adding ? null : desks[at]}
            taken={desks.map((h) => h.name)}
            locked={busy || !editable}
            saved={saved}
            onSave={saveDesk}
            place={adding ? undefined : { at, of: desks.length }}
            env={entry?.otherEnv}
            repos={entry?.repos}
            autoCompact={entry?.autoCompact}
            takeField={takeField}
            extra={
              entry && (
                <Group gap={10} mt={14} className="border-t border-(--color-border) pt-3">
                  <Button
                    variant="default"
                    h={36}
                    px={12}
                    fz={13}
                    c="blocked"
                    disabled={busy || !editable || desks.length === 1 || running}
                    onClick={() => {
                      void remove();
                    }}
                    data-action="desk-remove"
                  >
                    {running ? 'Stop it to take it out' : 'Take out…'}
                  </Button>
                </Group>
              )
            }
          />
        </Section>
      ) : refill ? (
        <Text {...note} mb={16} id="desk-settings-reading">
          Saved. Reading it again…
        </Text>
      ) : (
        <Text
          {...note}
          mb={16}
          id="desk-settings-gone"
        >{`${name} is no longer a Desk on the PC: it leaves the app when the bridge restarts.`}</Text>
      )}
      <Text {...note} fz={12} id="desk-settings-note">
        {config.problem ||
          "Saved on the PC, in each Desk's directory (desks/), for every device. The bridge reads its Desks when it starts: a change here waits for its restart."}
      </Text>
    </div>
  );
}
