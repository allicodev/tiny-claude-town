# Changelog

What changed in each version of Tiny Claude Town, newest first. The version
is kept the same in `package.json`, `src-tauri/tauri.conf.json` and
`src-tauri/Cargo.toml`; raise all three together, add a section here, then
tag the release (`v1.1.0`) to publish it (see README, Run).

## 1.2.0 (2026-12-21)

- **Hide village**: a button over the terminals (and in the village's bar)
  hides the village to leave just the repos and the terminals. The village
  stops drawing altogether meanwhile; sessions keep reporting in, so it is up
  to date when it comes back.
- Each terminal tab shows the **model** its Claude session uses (for example
  "Opus 5.5"), read from the session's transcript. A switch with /model shows
  after the next reply.
- **Links** in terminals open in the browser when clicked, also ones that wrap
  onto the next line. Only web (http/https) links open.
- **Pasting a picture** (Cmd+V) into a terminal now reaches Claude Code: it is
  passed on as Claude Code's own image paste, and a small preview shows what
  went in.
- The **VS Code extension updates itself**: each push to `main` publishes a
  new build, and installed copies offer it on start (or from **Check for
  Updates**). Installs only when you choose Update.
- The repo list scrolls in a short window (VS Code's bottom panel), so the
  "Keep this village the same?" question for a new repo is no longer hidden.

## 1.1.0 (2026-12-18)

### Getting around
- The left panel's second tab is now **Repos**: every repo, with how many of
  its sessions are open or running in terminals. Pick one to go to its
  village; terminals keep running in all of them. The full repo list is no
  longer needed to switch.
- The title screen's main button is now **Enter the town**, which opens the
  repo used last. **Choose a repo** opens the full list. The bar over the
  village goes back to the title.
- Clicking an establishment opens a window of its own: whose it is (press the
  owner to pick that villager out in the village) and how it grows with the
  owner's experience. The villager's profile now has **Session** and
  **Notes** tabs.
- **Last time…** opens by itself only on the first visit to each repo in a
  day; the Last time button opens it whenever you like.

### Notes and reminders
- A **Notes** tab for each session: notes and reminders, added and deleted
  there. Claude adds them too when asked in the session ("remind me on June
  24, 2027 to…"). A note with a date comes back as a reminder card when due.

### Notifier
- Cards from one session stack into one, with a count.
- Choose which events make a card; quiet hours (or macOS Focus) that hold
  cards back or only mute the chime.
- A hotkey (⌃⌥N) brings the top card forward, with keys to answer it.
- Coloured line diffs on edit asks; a countdown and a nudge before an ask
  falls back to the terminal.
- **Recent** lists the last 20 cards and what became of each.
- **Today** shows what each session finished, the files it touched, and its
  time working against waiting on you. The summary card shows once: today's
  at the hour set, or the last day with work you have not seen yet (Monday's
  work shows on Thursday if the town was not opened in between, and not
  again after).
- The villager of a session waiting on you jumps under a "!".
- A menu bar icon with the number of sessions waiting; closing the town only
  hides it while the icon is on.
- Optional cards for sessions started outside the town (a global hook,
  installed and removed from Settings).

### Projects and sessions
- **Last time…**: what the last session did and a suggested next step.
- Terminals survive a reload of the page (a hot reload in development, or a
  crash of the page).

### Title screen checks
- A hook health check that sends a test event through the socket.
- Failed checks show exactly what is in the way, with a Copy button.
- **Restore original** undoes the quiet-line fix to a notifier script.

### Fixes
- Shift+Enter makes a new line in the terminal; Cmd+Backspace erases the line.
- The notifier acts on the first click.
- The notifier no longer shows while the town is the window in front.
- Opening or answering a card brings the town forward on that card's repo.

### Shipping
- Updates from GitHub releases, signed, offered on the title screen.
- `npm run build:app` (signed build) and `npm run build:clean` (deletes the
  old bundle first).

## 1.0.0 (2026-12-12)

The first version: Claude Code sessions as a pixel village.

- Real `claude` terminals in the right panel; each session is a villager with
  an establishment that grows with its history.
- Villagers work while their session runs, fight pests on bug fixes, build on
  upgrades, and cheer when done.
- A title screen with checks of what the machine needs, a hands-on tutorial,
  session profiles and settings.
- The notifier (added 2026-12-14): cards in the corner of the screen for
  sessions that are done, need an OK, ask a question or wait.
