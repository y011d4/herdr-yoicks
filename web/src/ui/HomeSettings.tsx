/**
 * ui/HomeSettings.tsx — a Home's own settings, with that Home: its ⋮'s Home settings… (a stopped Home's too), beside
 * its Rules…. Its entry of config.json's orchestrators: its label, the two directories of its env (its Claude account,
 * its Codex home), its env's other variables (by name alone: a value is set anew or taken out, never shown), its place
 * among the Homes, and taking it out. One more Home is the same sheet with a name to give
 * (addHome: the "+" after the Homes, in the PC's rail and a phone's switcher; a phone with one Home has no switcher, so
 * its ⋮ has Add a Home…). What is no Home's (the PR watch, the periodic check, how the bridge is reached, the launch
 * profiles) stays in Settings.
 *
 * A sheet as its Rules' (ui/sheet.ts: a history entry of its own, so Back closes it), the whole screen on a phone,
 * centered on a PC. The form saves over the file its fields were filled from (useConfig's save with that rev): a file
 * changed meanwhile, on the PC or by another device, is shown again instead, the change not made. The bridge reads its
 * Homes at its start, so each save here waits for a restart: the sheet has Settings' banner for it (ConfigStale).
 */
import { Button, Group, Modal, Text, TextInput } from '@mantine/core';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { showToast } from '../notify.ts';
import { store, subscribe } from '../store.ts';
import { useWide } from '../theme.ts';
import type { ConfigEdit, ConfigHome, ConfigResponse } from '../types.ts';
import { ConfigStale, useConfig, type SaveResult } from './Config.tsx';
import { orchestratorLabel } from './Dashboard.tsx';
import { confirmModal } from './Modals.tsx';
import { Section } from './Settings.tsx';
import { historySheet, useSheetEscape } from './sheet.ts';

const sheet = historySheet('homeSheet');
const NEW = '+'; // the sheet for one more Home: no Home's name (they are letters, digits, - and _)

/** Opens `name`'s settings. */
export const openHomeSettings = (name: string): void => sheet.open(name);
/** Opens the sheet for one more Home. */
export const addHome = (): void => sheet.open(NEW);
/** The name of the Home whose sheet is on show ('+': the one for one more), or null. */
export const homeSettingsOpen = (): string | null => sheet.get()?.name ?? null;
/** Closes the sheet (its history entry taken back off, the focus given back). */
export const closeHomeSettings = (): void => sheet.close();

type HomeFields = NonNullable<ConfigEdit['orchestrators']>[number];

const HOME_NAME = /^[A-Za-z0-9_-]{1,32}$/; // config.go's orchestratorNameRE: a directory's name, and the Home's route
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/; // config.go's envNameRE, configedit.go's maxEnvName
/** Why a directory's path can't be saved ('' = it can; empty is "none"). */
const pathError = (path: string): string => (path === '' || path.startsWith('/') || path.startsWith('~/') ? '' : 'A path starting with / or ~/');
// an entry as the form has it: a label that is only the name's stand-in is none
const fields = (o: ConfigHome): HomeFields => ({ name: o.name, label: o.label === o.name ? '' : o.label, claudeConfigDir: o.claudeConfigDir, codexHome: o.codexHome });

/** A Home's fields: its label and its env's two directories; a new one's name too, which then stays (its directory, its
 *  to-do list, its session and the app's own records go by it). Uncontrolled inputs, read on Save; what the bridge
 *  refuses shows under them. Move earlier and Move later (`place`: where it is among how many) save the fields as they
 *  are too, with its new place: what was typed isn't dropped by a move. So does a change to its env's other variables
 *  (`env`: their names; the bridge sends no value): one's value set anew, one taken out after a confirm, one more. */
function HomeEditor({ home, taken, locked, place, env, saved, onSave, extra }:
  { home: HomeFields | null; taken: string[]; locked: boolean; place?: { at: number; of: number }; env?: string[]; saved: boolean;
    onSave: (h: HomeFields, move: -1 | 0 | 1) => Promise<string>; extra?: ReactNode }) {
  const name = useRef<HTMLInputElement>(null);
  const label = useRef<HTMLInputElement>(null);
  const claude = useRef<HTMLInputElement>(null);
  const codex = useRef<HTMLInputElement>(null);
  const envName = useRef<HTMLInputElement>(null);
  const envValue = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<{ name?: string; claude?: string; codex?: string; save?: string; envName?: string; envValue?: string; env?: string }>({});
  const [busy, setBusy] = useState(false);
  // the variable whose new value is being typed ('': one more, its name too), or null
  const [setting, setSetting] = useState<string | null>(null);
  const save = async (move: -1 | 0 | 1 = 0, change?: Record<string, string | null>): Promise<void> => {
    const h: HomeFields = { name: home?.name ?? name.current!.value.trim(), label: label.current!.value.trim(),
      claudeConfigDir: claude.current!.value.trim(), codexHome: codex.current!.value.trim(), ...(change ? { env: change } : {}) };
    const found = { name: home ? '' : !HOME_NAME.test(h.name) ? 'Letters, digits, - and _ (at most 32)' : taken.includes(h.name) ? 'There is a Home of that name' : '',
      claude: pathError(h.claudeConfigDir), codex: pathError(h.codexHome) };
    setErrors(found);
    if (found.name || found.claude || found.codex) return;
    setBusy(true);
    const failed = await onSave(h, move);
    setBusy(false); // saved: the sheet fills the fields again from the file (this editor is gone by then)
    if (failed) setErrors(change ? { env: failed } : { save: failed });
  };
  /** The variable on edit gets the value typed (a new one: its name too). */
  const setEnv = (): void => {
    const n = setting || envName.current!.value.trim(), v = envValue.current!.value.trim();
    const bad = { envName: setting ? '' : !ENV_NAME.test(n) ? 'Letters, digits and _, not starting with a digit' : (env ?? []).includes(n) ? 'It is there: replace its value' : '',
      envValue: v ? '' : 'A value' };
    setErrors(bad);
    if (!bad.envName && !bad.envValue) void save(0, { [n]: v });
  };
  const dropEnv = async (n: string): Promise<void> => {
    if (await confirmModal(`Take ${n} out of ${home!.name}’s env?`, 'Its value can’t be shown here, so the app can’t bring it back: the backups of config.json on the PC have it.', 'Take out', true)) void save(0, { [n]: null });
  };
  const field = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, mb: 10 } as const;
  const off = busy || locked;
  return (
    <div className="home-editor px-4 py-3" data-home-editor={home?.name ?? ''}>
      {home
        // as it is written (a section's title would be in capitals): the one thing here that stays
        ? <Text fz={13} c="dimmed" mb={12} data-field="fixed-name">Name <Text span c="var(--color-text)" ff="monospace">{home.name}</Text>: its directory and its address in the app</Text>
        : <TextInput ref={name} label="Name" description="Its directory and its address in the app: it can't be changed later" placeholder="work" error={errors.name} data-field="name" {...field} />}
      <TextInput ref={label} label="Label" description="Its title in the app (empty: its name)" defaultValue={home?.label} maxLength={40} data-field="label" {...field} />
      <TextInput ref={claude} label="Claude account directory" description="CLAUDE_CONFIG_DIR (empty: the default account)" placeholder="~/.config/claude/work"
        defaultValue={home?.claudeConfigDir} error={errors.claude} data-field="claude" {...field} />
      <TextInput ref={codex} label="Codex home" description="CODEX_HOME, for its Codex workers (empty: none)" placeholder="~/.config/codex/work"
        defaultValue={home?.codexHome} error={errors.codex} data-field="codex" {...field} />
      {errors.save && <Text c="blocked" fz={13} mb={10} data-field="error">{errors.save}</Text>}
      <Group gap={12}>
        <Button h={36} px={18} fz={13} disabled={off} onClick={() => { void save(); }} data-action="home-save">{home ? 'Save' : 'Add'}</Button>
        {saved && <Text fz={13} c="dimmed" data-field="saved">Saved.</Text>}
      </Group>
      {place && (
        <Group gap={10} mt={14} className="border-t border-(--color-border) pt-3">
          <Text fz={13} c="dimmed" className="w-full lg:w-auto lg:flex-1" data-field="place">{`${place.at + 1} of ${place.of} in the list of Homes`}</Text>
          <Button variant="default" h={36} px={12} fz={13} disabled={off || place.at === 0} onClick={() => { void save(-1); }} data-action="home-up">Move earlier</Button>
          <Button variant="default" h={36} px={12} fz={13} disabled={off || place.at === place.of - 1} onClick={() => { void save(1); }} data-action="home-down">Move later</Button>
        </Group>
      )}
      {env && (
        <div className="mt-3.5 border-t border-(--color-border) pt-3" data-env>
          <Text fz={14} fw={600}>Other environment variables</Text>
          <Text fz={12} c="dimmed" mb={6}>For its orchestrator. A value is never shown once saved: replace it, or take the variable out.</Text>
          {env.map((n) => (
            <Group key={n} gap={8} wrap="nowrap" className="min-h-11" data-env-var={n}>
              <Text ff="monospace" fz={13} flex={1} truncate>{n}</Text>
              <Text fz={13} c="dimmed" aria-label="its value is hidden">••••</Text>
              <Button variant="default" h={32} px={10} fz={13} disabled={off} onClick={() => { setErrors({}); setSetting(n); }} data-action="env-replace">Replace</Button>
              <Button variant="default" h={32} px={10} fz={13} c="blocked" disabled={off} onClick={() => { void dropEnv(n); }} data-action="env-remove">Take out</Button>
            </Group>
          ))}
          {errors.env && <Text c="blocked" fz={13} my={8} data-field="env-error">{errors.env}</Text>}
          {setting === null
            ? <Button variant="default" h={36} px={12} fz={13} mt={6} disabled={off} onClick={() => { setErrors({}); setSetting(''); }} data-action="env-add">Add a variable</Button>
            : (
              <div className="mt-2" data-env-editor={setting}>
                {setting === '' && <TextInput ref={envName} label="Name" placeholder="GH_HOST" error={errors.envName} data-field="env-name" {...field} />}
                <TextInput ref={envValue} label={setting ? `New value of ${setting}` : 'Value'} description="Shown while you type; once saved, never again" error={errors.envValue}
                  autoComplete="off" data-field="env-value" {...field} />
                <Group gap={10}>
                  <Button h={36} px={18} fz={13} disabled={off} onClick={setEnv} data-action="env-set">{setting ? 'Set' : 'Add'}</Button>
                  <Button h={36} px={18} fz={13} variant="default" onClick={() => { setErrors({}); setSetting(null); }} data-action="env-cancel">Cancel</Button>
                </Group>
              </div>
            )}
        </div>
      )}
      {extra}
    </div>
  );
}

export function HomeSettingsSheet() {
  const open = useSyncExternalStore(sheet.subscribe, sheet.get);
  return open ? <Sheet key={open.mark} first={open.name} /> : null;
}

function Sheet({ first }: { first: string }) {
  const wide = useWide();
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const [name, setName] = useState(first); // a Home added here is the one the sheet shows from then on
  const o = state?.orchestrators?.find((x) => x.name === name); // none yet for a Home just added: the bridge hasn't taken it up
  const title = name === NEW ? 'Add a Home' : `Home settings · ${o ? orchestratorLabel(o) : name}`;
  useSheetEscape(closeHomeSettings); // its own: not with a confirm over it, which would take what was typed along
  return (
    <Modal opened onClose={closeHomeSettings} closeOnEscape={false} title={title} fullScreen={!wide} centered size={560} lockScroll={false}
      transitionProps={{ transition: wide ? 'fade' : 'slide-up', duration: 200 }}
      closeButtonProps={{ 'aria-label': 'Close', id: 'btn-home-settings-close' }}
      classNames={{ content: 'settings-sheet home-sheet flex flex-col overflow-hidden', header: 'settings-sheet-head', title: 'settings-sheet-title',
        body: 'settings-sheet-body min-h-0 flex-1 overflow-y-auto' }}>
      {/* where the focus starts: not ✕ (its ring would show), not a field (a phone's keyboard would come up) */}
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      <HomeSettings name={name} onAdded={setName} />
    </Modal>
  );
}

function HomeSettings({ name, onAdded }: { name: string; onAdded: (name: string) => void }) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const { config, error, busy, save } = useConfig(state);
  // the file as the form's fields were filled from: its saves go over that one, so a read that brings another in
  // under it (an edit at the PC, another device's) makes them a conflict, not a loss
  const [base, setBase] = useState<ConfigResponse | null>(null);
  const [saved, setSaved] = useState(false); // said in the sheet, as its Rules' save is
  // a save went through but the file as saved isn't read yet: the next read is the form's, and until then nothing is
  // said about what the file has (a Home just added isn't "gone")
  const [refill, setRefill] = useState(false);
  useEffect(() => {
    if (!config || (base && !refill)) return;
    setRefill(false);
    setBase(config);
  }, [config]);

  const note = { fz: 13, c: 'dimmed', px: 4 } as const;
  if (!base || !config) return <div className="px-4 pt-4"><Text {...note} id="home-settings-note">{error || 'Loading…'}</Text></div>;
  const adding = name === NEW;
  const homes = base.orchestrators.map(fields);
  const at = homes.findIndex((h) => h.name === name);
  const entry = base.orchestrators[at];
  const running = !!state?.orchestrators?.find((o) => o.name === name)?.paneId;
  const editable = !config.problem;

  /** After a save of this sheet's: the fields are filled again from the file as it is now. Why it failed, or ''. */
  const done = (r: SaveResult): string => {
    if (r.failed) return r.failed;
    if (r.config) setBase(r.config); else setRefill(true);
    setSaved(!r.conflict);
    return '';
  };
  /** The form's save: this Home's fields in its entry's place (a new one after the others), moved by `move`. */
  const saveHome = async (h: HomeFields, move: -1 | 0 | 1): Promise<string> => {
    const next = adding ? [...homes, h] : homes.map((x) => (x.name === h.name ? h : x));
    const i = next.findIndex((x) => x.name === h.name);
    if (move && next[i + move]) [next[i], next[i + move]] = [next[i + move], next[i]];
    const r = await save({ orchestrators: next }, base.rev);
    if (adding && !r.failed && !r.conflict) onAdded(h.name);
    return done(r);
  };
  const remove = async (): Promise<void> => {
    if (!(await confirmModal(`Take ${name} out of config.json?`,
      'Its directory with its rules (local.md), its to-do list and its session stay on disk: the same name added again brings it back. It leaves the app when the bridge restarts.',
      'Take out', true))) return;
    const failed = done(await save({ orchestrators: homes.filter((h) => h.name !== name) }, base.rev));
    if (failed) showToast('Could not save config.json', failed);
  };

  return (
    <div id="screen-home-settings" className="px-4 pt-4 pb-[calc(var(--safe-bottom)+16px)]" onInput={() => setSaved(false)}>
      <ConfigStale state={state} />
      {adding || entry ? (
        <Section title={adding ? 'New Home' : 'This Home'}>
          {entry?.problem && <Text fz={13} c="blocked" px={16} pt={12} data-field="problem">{entry.problem}</Text>}
          <HomeEditor key={`${name} ${base.rev}`} home={adding ? null : homes[at]} taken={homes.map((h) => h.name)} locked={busy || !editable} saved={saved} onSave={saveHome}
            place={adding ? undefined : { at, of: homes.length }} env={entry?.otherEnv}
            extra={entry && (
              <Group gap={10} mt={14} className="border-t border-(--color-border) pt-3">
                <Button variant="default" h={36} px={12} fz={13} c="blocked" disabled={busy || !editable || homes.length === 1 || running} onClick={() => { void remove(); }}
                  data-action="home-remove">{running ? 'Stop it to take it out' : 'Take out of config…'}</Button>
              </Group>
            )} />
        </Section>
      ) : refill ? (
        <Text {...note} mb={16} id="home-settings-reading">Saved. Reading config.json again…</Text>
      ) : (
        <Text {...note} mb={16} id="home-settings-gone">{`${name} is no longer in config.json: it leaves the app when the bridge restarts. Its directory, its rules and its to-do list stay on disk.`}</Text>
      )}
      <Text {...note} fz={12} id="home-settings-note">
        {config.problem || 'Saved in config.json on the PC, for every device. The bridge reads its Homes when it starts: a change here waits for its restart.'}
      </Text>
    </div>
  );
}
