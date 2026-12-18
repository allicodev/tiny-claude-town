# Tiny Claude Town for VS Code

Your Claude Code sessions as villagers in a pixel village, in a **Town** tab
of the bottom panel, next to the Terminal tab.

- **The open folder's village.** Each Claude Code session run in this folder
  is a villager with an establishment. Click one to see their portrait, what
  they are up to and their profile.
- **Terminals beside the village.** A villager's **Terminal** button resumes
  their session in a terminal on the town's right side, as in the Mac app;
  **+ Shell** opens a plain one in the folder. What runs there drives the
  villager: they work while Claude works, cheer when it is done, and wave
  for you when it needs your OK. (On macOS. Elsewhere the town uses VS
  Code's own terminals instead.)
- **Every terminal reports.** `claude` started by hand in any new VS Code
  terminal joins the village too, with a tab in the town that points to it
  (setting: `tinyClaudeTown.reportAllTerminals`).
- **Cards as notifications.** While the Town tab is not in front, a session
  that is done, needs your OK or asks a question pops up as a notification:
  Allow, say No (with a note), answer, or reply right there.
- **Notes and "Last time…"**, shared with the Tiny Claude Town Mac app.

## Commands

- **Tiny Claude Town: Show the Town** (`Ctrl+Cmd+T` on a Mac, `Ctrl+Shift+Alt+T` elsewhere)
- **Tiny Claude Town: New Claude Session**: a terminal running `claude` in
  the folder, reporting to the village.

## Requirements

- The `claude` CLI on your PATH.
- macOS or Linux: the hooks talk to the town through a Unix socket with `nc`.

## How it connects

The town's own terminals run through `node-pty`, the library VS Code uses for
its terminals, bundled ready-built for macOS (Apple silicon and Intel). They
end when VS Code closes, as they do when the Mac app quits.

Your Claude settings are never changed. The town's terminals start `claude`
with `--settings` pointing at a hook file of its own (in the temp folder,
removed when VS Code closes). With **report every terminal** on, new
terminals get the town's socket in their environment and a small `claude`
wrapper in front of `PATH`, which adds the same `--settings` while the town
is listening and runs plain `claude` otherwise. The wrapper is put in front
again after your shell's startup files run, through VS Code's shell
integration (on by default). With shell integration off, a startup file that
puts another `claude` folder first hides the wrapper: use **New Claude
Session**, or a villager's **Terminal** button, instead. Terminals that were
open before the extension started need to be reopened.

The village layout is kept in `<folder>/.tiny-claude-town/village.json`
(with a `.gitignore`, so it stays out of git), once you allow it.
