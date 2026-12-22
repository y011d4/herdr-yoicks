/** Settings (a Desk's part, General) and a Desk's Rules. */
import type { ReactNode } from 'react';
import { openRules, RulesSheet } from '../settings/RulesSheet.tsx';
import { Settings } from '../settings/Settings.tsx';
import { SettingsSheet } from '../settings/SettingsSheet.tsx';
import { STORAGE_DESK } from '../shared/store.ts';
import { $, noop, type Shot, shown, tap, until } from './kit.tsx';

/** Settings, as the app draws it (in its sheet, `sheet`), on the Desk on screen: the one last opened (`onDesk`), else the first running */
const settings = (): ReactNode => <Settings onSignedOut={noop} />;
const settingsSheet = (): ReactNode => (
  <SettingsSheet open>
    <Settings onSignedOut={noop} />
  </SettingsSheet>
);
const onDesk = (name: string) => (): void => localStorage.setItem(STORAGE_DESK, name);
/** Settings' General part */
const general = (): Promise<void> => tap('[data-part=general]', '#config-note');

/** a Settings section, by its title */
const section = (title: string) => (): Element | undefined =>
  [...document.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === title);

export const settingsShots: Shot[] = [
  // a Desk's Rules sheet (its local.md in the editor), its preview, the bundled rules
  {
    name: 'rules',
    sizes: ['phone', 'pc'],
    before: () => openRules('personal'),
    draw: () => <RulesSheet />,
    act: () => until(() => $<HTMLTextAreaElement>('#rules-input')?.value, 'local.md'),
    clip: () => $('.rules-sheet'),
  },
  {
    name: 'rules-preview',
    before: () => openRules('personal'),
    draw: () => <RulesSheet />,
    clip: () => $('.rules-sheet'),
    act: async () => {
      await until(() => $<HTMLTextAreaElement>('#rules-input')?.value, 'local.md');
      await tap('#rules-view input[value=preview]', '#rules-preview');
    },
  },
  {
    name: 'rules-builtin',
    before: () => openRules('personal'),
    draw: () => <RulesSheet />,
    clip: () => $('.rules-sheet'),
    act: async () => {
      await until(() => $<HTMLTextAreaElement>('#rules-input')?.value, 'local.md');
      await tap('#rules-files-tab-builtin', '#rules-builtin');
    },
  },
  // Settings' Desks, in its sheet: on the Desk on screen (side: another env variable, an account directory that isn't
  // there), a phone's chips or a PC's list beside it; personal's rules (not read yet) and schedules (one failing); one
  // variable's Replace; the form for one more Desk
  {
    name: 'home-settings',
    sizes: ['phone', 'pc'],
    before: onDesk('side'),
    draw: settingsSheet,
    act: () => shown('.settings-sheet [data-desk-editor]'),
    clip: () => $('.settings-sheet'),
  },
  {
    name: 'settings-home',
    draw: settings,
    act: () => shown('[data-action=rules]'),
    clip: () => $('[data-action=rules]')?.closest('.settings-section'),
  },
  // a value typed: hidden, as a password (made up: the shots are public)
  {
    name: 'home-env',
    before: onDesk('side'),
    draw: settings,
    clip: () => $('[data-env]'),
    act: async () => {
      await tap('[data-env-var] [data-action=env-replace]', '[data-env-editor]');
      $<HTMLInputElement>('[data-field=env-value]')!.value = 'made-up-value';
    },
  },
  { name: 'home-add', draw: settings, act: () => tap('[data-settings-desk="+"]', '[data-desk-editor=""]') },

  // Settings' General, a section each: this device's, the connection, the bridge's config.json, sign-out; what config.json
  // has that the bridge hasn't taken up (and its restart, over both parts); the public URL's field and a launch profile's
  ...(
    [
      ['notifications', 'Notifications'],
      ['connection', 'Connection'],
      ['bridge', 'Bridge'],
      ['profiles', 'Launch profiles'],
      ['account', 'Account'],
    ] as const
  ).map(
    ([name, title]): Shot => ({
      name: `settings-${name}`,
      draw: settings,
      act: general,
      clip: section(title),
    }),
  ),
  { name: 'settings-config-stale', draw: settings, act: () => shown('#config-stale'), clip: () => $('#config-stale') },
  {
    name: 'settings-public-url',
    draw: settings,
    act: async () => {
      await general();
      await tap('#btn-public-url', '#public-url-editor');
    },
    clip: () => $('#public-url-editor'),
  },
  // a launch profile's command, one argument per line, under its row (claude-sonnet: one of the file's, so Take out…)
  {
    name: 'settings-profile-edit',
    draw: settings,
    clip: section('Launch profiles'),
    act: async () => {
      await general();
      await tap('[data-profile="claude-sonnet"] [data-action=profile-edit]', '[data-profile-editor="claude-sonnet"]');
    },
  },
];
