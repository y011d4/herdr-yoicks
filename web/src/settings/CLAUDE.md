# web/src/settings

Settings (`#/settings`, an overlay: `web/CLAUDE.md`'s shell) and a Desk's Rules sheet. What the user sees is the docs'
(`guide/orchestrators.md`, `reference/config.md`; the files and their keys `reference/files.md`); the routes
`reference/api.md` (`/config`, `/bridge/restart`, the rules); what the UI may edit and why, internal/desk's note. Each
file's header has its rules.

## Files

- `SettingsSheet.tsx`: the sheet (in the entry); `Settings.tsx`: its body, a chunk of its own (`app/lazy.tsx`), two
  parts, Desks and General (hooks `data-part`, `data-settings-desk`). ⚙ opens it on the Desk on screen, `openSettings`
  on another, on the form for one more (`NEW_DESK`, `+`) or on a field of a Desk's form (`settingsFieldAsked`, once).
  A Desk's part (`DeskPart`, keyed per pick) has its Rules and Schedules (`LinkRow`s to their sheets) over its entry.
- `DeskSettings.tsx`: a Desk's entry (desk.json, env.json), `DeskEditor`, keyed by the Desk and the file's rev, so a
  save fills its uncontrolled fields again. `Config.tsx`: config.json for both (`useConfig`, `save`) and the banner,
  `ConfigStale` (the keys the bridge hasn't taken up, Restart the bridge…).
- `parts.tsx`: what Settings and a Desk's Schedules are drawn with: the section, the rows by what each is for (says,
  switches, is edited in a box under it, opens another screen) and the buttons (a form's end, an action, a row's Edit).
  A new one is drawn with these; a row or a button gets its margin from its place, and one that means something else
  keeps its own look there, not a size passed to these (the buttons' types take none).
- `RulesSheet.tsx` and `Rules.tsx` (a chunk of its own; `openRules`): a sheet on a history entry of its own at the same
  URL, two tabs, the Desk's `local.md` (edited, with a preview) and the bundled rules, read only.

## Traps

- **A save names the rev it was filled from.** `useConfig`'s `save` is `PATCH /api/config` over a rev (a 409
  `conflict` shows the file again, the change not made). From a save until the file it wrote has been read the form is
  `busy`; a read that fails then is made again (`owed`, 1.5 s apart): freed on the old file, the next change would name
  its rev and read as one made on the PC. A Desk's form saves over `base`, the file its fields were filled from, not the
  latest read, so a file read in under it meanwhile is a conflict; after each save it fills again from the file as read.
- **The forms are uncontrolled** (the inputs, the Rules textarea), as the composer: a State push never resets what is
  typed. So a field that can turn to another thing (an env variable's value) is keyed by that thing: else React keeps the
  input, and what was typed for one is saved as the other's. The editor's own key, the rev, stays over a save that changes
  nothing, so an env variable's field is closed by its save. A Desk's form takes nothing while a save is on its way (read
  only, not disabled, so a value on show can be hidden). Rules' typed text is a draft on the device (`rulesDraftKey`: its base rev, a newline, the text) until saved,
  and what is typed while a save is on its way stays, a draft on the new rev.
- **Rules' tabs** are Mantine's Tabs with `keepMountedMode="display-none"`: the default, React's Activity, takes the
  editor's ref away while the other tab shows.
- **Rules' 409** asks which to keep: Overwrite with mine, or the PC's only once what was typed is on the clipboard (with
  none, as over plain HTTP, after Discard mine); nothing is replaced when more was typed while it copied. A save is said
  in the sheet, never by a toast, which would lie over Save.
- **Escape is the top sheet's own** (`sheet.ts`'s `useSheetEscape`, a stack: only the last shown takes it; their
  Modals' `closeOnEscape` off), and only with no confirm over it, which would else take the sheet and what was typed
  along.
- **The body scrolls, not the sheet**: under Mantine's own sticky header, what is scrolled into view (a focused field,
  a part a shot asks for) would land beneath it. e2e's S2 checks the banner.
- **A Desk's entry waits for a restart** (the bridge reads its Desks at its start; the fields whose description says
  "no restart" don't), so its form sits under the banner. Restart the bridge… names the Desks mid-turn in its confirm;
  its button stays off from a yes until the link has dropped and returned; a changed host or port gets no button.
- The checks the form keeps (Compact early refused under 50000, as the bridge does; the colors, internal/desk's
  `DeskColors`, in its order) mirror the bridge's: change both.
- `rulesStale` (the runner's `rulesRead` against `rulesNow`, looked at on a start, a save and each minute, so a hand
  edit shows too) offers Reload now, and the Desk's ⋮ Reload rules (off mid-turn): `app/routing.tsx`'s
  `reloadDeskFlow`, which holds the Desk through the gap as a Clear.
