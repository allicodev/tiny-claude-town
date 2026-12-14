# Tiny Claude Town: ideas for later

A list of improvements to pick from in the future. Nothing here is started yet.
Suggested next three: **1**, **5** and **14**.

## Your idea

1. **Summary of previous work per project.** Keep a running log of what Claude
   did in each project: sessions run, files touched, commits, questions
   answered and what was left unfinished. When you open the project again,
   show a short "Last time…" recap, plus a suggested next step drawn from
   that history (unfinished tasks, failing tests, open TODOs). That way every
   session starts with the context of the one before.

## Notifier

2. **Group cards from the same session.** Show several finishes or asks from
   one villager as a single card with a count, so the stack doesn't fill up.
3. **Quiet hours / Do Not Disturb.** Hold cards, or mute the chime, during set
   hours or when macOS Focus is on, then show what was missed.
4. **Choose which events make a card.** For example "only permission asks" or
   "skip done cards for tasks shorter than 30 s".
5. **Keyboard shortcuts on cards.** A global hotkey brings the top card
   forward, then `A` allows, `D` denies and `Enter` replies.
6. **Fuller diff preview on permission cards.** A coloured line diff for
   Edit/Write asks instead of plain old/new text.
7. **Card history.** A "recent" list in the town (last 20 cards and what was
   answered), so a dismissed card isn't lost.
8. **Timeout warning.** A countdown on permission cards (they wait up to
   30 min) and a nudge before the ask falls back to the terminal.

## Notifications outside the town

9. **Optional notifier for plain terminal sessions.** An opt-in button that
   installs a small script and a global hook, so sessions started outside the
   town also show town-style cards (while the app runs) instead of osascript
   dialogs.
10. **Menu bar icon.** A tiny pixel icon that shows how many sessions are
    waiting and opens the notifier, even when the town window is closed.

## Title-screen checks

11. **Hook health check.** Send a test event through the socket on startup to
    catch a missing `nc` or a stale socket.
12. **Undo for the quiet-line fix.** A "Restore original" button that puts the
    `.bak-tiny-claude-town` copy back.
13. **Show why a check failed.** For example, the exact hook command from
    `settings.json`, so the manual fix is easy to copy.

## Town and sessions

14. **Keep terminals alive across front-end reloads.** A hot reload currently
    kills the PTYs. Reattaching to running sessions would help dev work and
    crash recovery.
15. **Villager reacts to cards.** The villager with a waiting card waves or
    shows a "!" bubble in town.
16. **Daily summary.** An end-of-day card with what each session finished,
    the files touched, and time spent working versus waiting on you.

## Shipping

17. **Signing and notarization.** Set up an Apple developer ID so the build
    opens without right-click → Open.
18. **Auto-update.** Use Tauri's updater plugin so installed copies get new
    versions from GitHub releases.
19. **Build-copy cleanup.** An `npm run build:clean` script that deletes the
    old bundle before building.
