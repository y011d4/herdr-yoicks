# internal/fsx

The files the web UI edits, over model alone: `save.go` (`SaveText`, `ReadText`, `MkdirIn`, `MkdirPrivate`, `WriteIn`,
`WritePrivate`) and `object.go` (`Object`: a JSON object edited as written, so what an edit doesn't name stays where it
was). Their comments have the rules; the routes that use them are internal/desk's.

- **Every file the web UI edits goes through `SaveText`**: replaced whole (written and synced to a temp file first, then
  renamed over), only while it still has the rev the editor read (`Rev`: the first 16 hex of its SHA-256; else
  `ErrChanged` with what is there now), what it replaces kept in a backups dir (config.json's
  `<state>/backups/config.json/`, a Desk's files `<Desk>/backups/<file>/`: the newest 20, 0600), the file 0600 after
  it. What isn't a regular file is neither read nor replaced (`ErrNotRegular`: a symlink would lead the read elsewhere,
  a pipe would wait). Trap: an edit by another program between the last look and the rename is lost (save.go's
  `ponytail:` says how to close it).
- Dirs are 0700 (`MkdirPrivate`: a looser one there tightened, never through a symlink). `MkdirIn` and `WriteIn` make a
  dir only in one that is there, so a Desk taken out is never made again by a write. `desk.Tighten` makes the data dir,
  config.json and the Desks' dirs and files private at the start and each minute; `desk.EnsureDir` makes a missing
  `local.md` with an exclusive create, so it never writes over a save.
