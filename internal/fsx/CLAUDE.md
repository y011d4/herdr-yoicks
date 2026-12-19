# internal/fsx

The files the web UI edits, over model alone: `save.go`, `SaveText`, `MkdirIn`, `MkdirPrivate`, and `WriteIn` (a Desk's file: 0600, its
dir made only in one that is there; `WritePrivate`, any file 0600 through a temp file); `object.go`, `Object`, a JSON
object edited as written (`GetObject`: a member read as an object, an empty one when it is absent or none).

- `SaveText` is the save every file the web UI edits
  goes through: the file replaced whole, only while it still has the rev the editor read (the first 16 hex of its
  SHA-256; `fsx.ErrChanged` with what is there now otherwise), what it replaces kept in `<state>/backups/<file>/` (a Desk's local.md: `<Desk>/backups/local.md/`; 0600, named
  by the time and its own rev, the newest 20), the file itself 0600 after it, whatever it was (a Desk's env is in
  its Desk's env.json; `MkdirPrivate` makes the state dir and the backups dirs (`backups/` and each file's in it) 0700, those that were there looser too, never through a symlink (`MkdirIn` does as much for the dir it makes in one that is there: a Desk's `state/`, through `WriteIn`, and its orchestrator's cwd); `desk.Tighten` also makes a looser config.json, data dir, `desks/`, `removed/`, Desk dir (0700), desk.json or env.json private at the bridge's start and each minute, logged). The new text is written and synced to a temporary file
  first, then the file is looked at, backed up and renamed over, so only that one small write stands between the look and
  the replacement (an edit by another program in that instant is lost: closing it needs that program's part); a file that
  wasn't there is made with a link, never over one made meanwhile. What isn't a regular file is neither read nor
  replaced (`fsx.ErrNotRegular`): a symlink would lead the read to whatever it points at, a pipe would wait for its writer. `desk.EnsureDir` makes a missing
  `local.md` with an exclusive create, so it never writes over a save.
