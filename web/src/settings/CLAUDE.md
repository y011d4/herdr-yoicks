# web/src/settings

- Settings, in two parts (Desks and General: `settings/Settings.tsx`, a chunk of its own: `app/lazy.tsx`; ⚙ opens it on
  the Desk on screen, `openSettings(desk)` on another or, `+`, the form for one more: `nav.ts`'s `settingsDesk`; another
  Desk is picked with chips on a phone, a list at its left on a PC, `DeskPick`; the parts' hooks `data-part`,
  `data-settings-desk`). Desks: a Desk's Rules and Schedules (`LinkRow`s opening their sheets over Settings; Rules "not
  read yet", Schedules their count or "failing") over its entry of config.json (`settings/DeskSettings.tsx`, below); a Desk the
  bridge hasn't taken up yet has the entry alone. General: this device's notifications, its sounds (`shared/sound.ts`: one switch for all of them), its composer's terminal editing keys (`shared/composer-keys.ts`, a PC's: off by default) and sign-out, the connection, and the
  bridge's own configuration from `GET /api/config`: the keys that are no Desk's, the launch profiles among them. Over both,
  its banner names
  the keys the bridge hasn't taken up and has Restart the bridge…, a confirm that names the Desks mid-turn, then `POST
  /api/bridge/restart`, the button off from a yes until the link has dropped and returned; no button for a changed host
  or port. Its sheet, `settings/SettingsSheet.tsx`, scrolls its body, its header outside what scrolls: Mantine's own layout
  scrolls the whole sheet under a sticky header, and what is scrolled into view, a focused field or a part a shot asks
  for, then lands beneath it; e2e's S2 checks the banner. On a PC it is 980px wide and of a height of its own, its two
  panes (the list, the part on show) scrolling each. The periodic check's switch saves at once,
  the public URL from a field under its row (`PublicUrl`), a launch profile's command from one under its (`LaunchProfiles`:
  one argument per line as typed, no quoting; Add a profile, its name then fixed; one of the file's taken out, a built-in
  one put back; a save over the rev its editor opened on, a conflict keeping the draft);
  ntfy and the address are read only. `settings/Config.tsx` is config.json for both places
  that show it, Settings and a Desk's settings: `useConfig` reads it as it mounts, again when state `configStale` changes
  or the app's own link (`store.wsConnected`) comes back, and after each save; `save` is `PATCH /api/config` over a rev (a
  409 `conflict` toasts and shows the file again), holding the form (`busy`) until the file it wrote has been read, a
  read begun before it letting nothing go and one that fails made again (`owed`, 1.5 s apart: freed on the old file, the
  next change would name its rev and read as one made on the PC); the banner is its `ConfigStale`. A Desk's own entry is
  in Settings' Desks, `settings/DeskSettings.tsx` (`DeskSettings`, keyed per pick: one just added from its form goes on there),
  `DeskEditor` (uncontrolled inputs: label, its color (`DESK_COLORS`, internal/desk's `DeskColors`: none and eight native radios, style.css's `.desk-swatch`, read on Save as the rest; no restart), the two directories, the repositories, Compact early, a Switch, and its
  tokens, sent as `autoCompact`, `0` while off, refused under 50000 as the bridge does; a
  new one's name, which then stays; Move earlier/later, which save the fields too; its env's other variables by name,
  each with Replace and Take out, and Add a variable, saved at once with the fields as typed, the value's field gone
  with the save; Take out of config… after a confirm, off while it runs or is the only one: its dir goes to `removed/`), under Settings' banner, since the bridge reads its Desks at its start. Its saves
  go over the file its fields were filled from (`base`), not the latest read, so a file read in under it meanwhile is a
  conflict; after each the fields are filled again from the file as read (not read yet, it says so: a Desk just added
  isn't "gone"). Escape is the top sheet's own: Settings', a Rules or Schedules sheet's over it, a phone's drawer of Desks (`sheet.ts`'s
  `useSheetEscape`, a stack: only the last one shown takes it; their Modals' `closeOnEscape` off): only with no confirm
  over it, which would else take the sheet and what was typed along, as the agent drawer's. One more Desk is the same
  form with a name to give (`addDesk`, Settings on `NEW_DESK`): `+` after the rail's Desks (a PC's sidebar, a phone's
  drawer of Desks), the no-Desk screen's Add a Desk, Settings' own `+`).
- Settings' Desks → Rules opens `settings/RulesSheet.tsx`'s sheet, its body `settings/Rules.tsx`, a chunk of its own
  (`app/lazy.tsx`; `openRules`; Mantine's Modal as Settings', drawn beside `Modals`, on a history entry of its own at the same URL, so Back
  closes it and no route changes): two tabs, one per file its CLAUDE.md loads, with a line under them on how the two
  combine (Mantine's Tabs with `keepMountedMode="display-none"`: its default, React's Activity, takes the editor's ref
  away while the other tab shows). Your rules: the orchestrator's `local.md` in an uncontrolled textarea and its Preview
  (`renderMarkdown`); Edit / Preview and Save are that tab's alone. Built-in rules: the bundled ones as it gets them,
  read only. What is typed is a draft on the device
  (`rulesDraftKey`: its base rev, a newline, the text) until saved; a save names that rev, and a 409 asks which to keep
  (Overwrite with mine, or Load the PC's: only once what was typed is on the clipboard, else, where the browser has none,
  as over plain HTTP, after Discard mine; nothing is replaced when more was typed while it copied). What is typed while a
  save is on its way stays, a draft on the new rev. A save
  is said in the sheet, never by a toast: one would lie over Save.
  While its child runs on rules from before the file changed (state `headless.rulesStale`: the runner's `rulesRead`
  against `rulesNow`, looked at on a start, a save and each minute, so a hand edit shows too) the sheet offers Reload now,
  and the Desk's ⋮ Reload rules (off mid-turn; `onRulesReload` and `DeskActions.reload`: `app/routing.tsx`'s `reloadDeskFlow`, holding
  the Desk through the gap as a Clear).
- Settings' Connection shows the last Claude Code check (state `claudeCheck`).
