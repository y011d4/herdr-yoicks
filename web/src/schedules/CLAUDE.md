# web/src/schedules

A Desk's Schedules sheet (`SchedulesSheet.tsx`, a sheet as Rules', `app/sheet.ts`'s `historySheet`; opened from
Settings' Desks → Schedules and from the Desk's warning line while one's last run failed), its body `Schedules.tsx` (a
chunk of its own, `app/lazy.tsx`) over the pure `schedules.ts`. What the user sees is `guide/schedules.md`; the rules
and the approval internal/schedule's note; the route `reference/api.md`.

- Each save sends the Desk's whole list over the rev it was read at; a 400 goes under the field it names
  (`fieldError`). A save, a Run now and their failures are said in the sheet, never by a toast.
- A command a Desk set (`pending`) is said on its row and shown whole in its editor over **Approve**, which saves the
  list with `approve` (its hash), as the file has it: off (**Save first**) while something typed isn't saved. Run now is
  off till then, and only as saved.
- The templates are the bridge's (`schedule.Templates`, read from `GET /api/config`'s `orchestrators[].templates`), so
  their words stay out of the cold open's budget. Add from template… is a menu: a menu up takes Escape, not the sheet.
- The check's editor (`CheckEditor`, ⤢) is a history entry of its own over the sheet's. The editor's text inputs are
  uncontrolled; Something new is kept as typed while hidden.
