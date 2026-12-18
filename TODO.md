# Tiny Claude Town: ideas for later

A list of improvements to pick from in the future. What is built is listed
under "Done". Still open: **17** and the art touch-ups **23** to **25**.
The VS Code extension (**20**, **21**) is built on the `vscode-extension`
branch and waits for a try in a real VS Code window.

## Done on 2026-12-18

Bugs B1 to B5, and ideas 1, 2 to 8, 9, 10, 11 to 13, 15, 16, 18 and 19,
are built (not yet tried by hand in the app). Notes for trying them:

- **B1/B5:** Shift+Enter sends Esc then Return (Claude Code's new line);
  Cmd+Backspace sends Ctrl+U.
- **B2:** the notifier window takes the first click.
- **B3:** the backend refuses to show the notifier while the town is the
  focused window, unless the hotkey or the menu bar icon asks.
- **B4:** opening or answering a card switches the town to that card's
  project and terminal, and brings the town forward.
- **18:** needs a first release tagged on GitHub, and the secret
  `TAURI_SIGNING_PRIVATE_KEY` (see README, Run). The key pair is in
  `~/.tauri/`; keep the private key safe.

Also built on 2026-12-18: **14** (terminals survive a reload of the page:
the backend keeps them and their recent output, and the page takes them up
again) and **22** (session notes: the profile's Notes tab; Claude adds notes
and reminders there when asked, a reminder comes as a card when due).

## Bugs (fixed, see above)

Reported on 2026-12-14 (B1 to B3) and 2026-12-15 (B4, B5), to fix later.
The "lead" lines are unconfirmed guesses at the cause, not findings.

- **B1. Shift+Enter does not make a new line in the terminal.** It submits
  like a plain Enter instead.
  Lead: the terminal sends the same character for both keys; it may need its
  own key handler for Shift+Enter.
- **B2. The notifier needs two clicks to respond.** The first click on a card
  does nothing; only the second one works.
  Lead: the notifier window opens without focus, so the first click may only
  be focusing the window.
- **B3. The notifier appears while the town is the focused window.** No card
  should show when Tiny Claude Town is already in front.
  Lead: "done" and "waiting" cards check focus, but permission and question
  cards are shown regardless.
- **B4. An answered notifier card does not open the right repo.** After a
  card is answered, the town should come forward showing the project that
  card's session belongs to, not whichever project was open before.
- **B5. Cmd+Backspace erases one letter, not the line, in the terminal.**
  It acts like a plain Backspace. It should clear the whole line being
  typed, as it does in other Mac terminals. Option+Backspace already works,
  erasing one word at a time.
  Lead: like B1, the terminal may need its own key handler that sends the
  "erase line" character for this key.

## Your idea

1. **Summary of previous work per project.** Keep a running log of what Claude
   did in each project: sessions run, files touched, commits, questions
   answered and what was left unfinished. When you open the project again,
   show a short "Last time…" recap, plus a suggested next step drawn from
   that history (unfinished tasks, failing tests, open TODOs). That way every
   session starts with the context of the one before.

22. **A note per session.** Let you write a short note on each session
    (villager), for example what it is for, where it stopped or what to do
    next. Details below are suggestions, not decided:
    - Write and edit it in the profile modal; show it on the villager's card
      and in the left panel's session list.
    - Keep it in the app's own storage or the `.tiny-claude-town` file, keyed
      by session id, never in Claude's transcripts or settings.
    - It could feed the "Last time…" recap in idea 1.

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

## Pixel art touch-ups

Set aside on 2026-12-18, after the art was redrawn as fine pictures and the
villagers were rebuilt from parts.

23. **Villager fixes** (`src/villager.ts`):
    - Sitting seen from the front or back reads as a crouch: the legs are
      too short, and short villagers show almost no shin.
    - The balding style from the front, and pigtails in the portrait, can
      look like earmuffs.
    - The high ponytail from the front is a small loop and hard to read.
    - A full beard in the same colour as swept hair leaves only a small
      window for the face.
    - Facing left is a mirror, so a satchel and a side ponytail swap sides.
    - Hair ties use the hat colour even with no hat.
    - Villagers in tall hats show only a thin strip of shoulders in the
      portrait.
    - The work pose always holds a mallet; a tool for each job (watering
      can, rod, pitchfork) would read better.
24. **Other art fixes** (`scripts/make-*.mjs`):
    - The dog's chest looks like a bib; the pig is plain.
    - The fish and cheese on the market stalls are hard to read.
    - Afro curls look like chain mail.
    - Ground tiles have one variant each and repeat faintly; add variants.
    - The title screen's sun, clouds and hills are still blocky next to the
      new art (`src/title.ts`).
25. **Startup and memory.** All 76 pictures are decoded before the town
    starts; decoding only what a village uses, and freeing the PNGs once
    drawn, would start faster and use less memory.

## VS Code extension

Built on 2026-12-18 in `vscode/` (see `vscode/README.md`), with both items
below. Checked: the data, notes and recap code against real projects, the
hook socket with `nc` (a held permission answered from the town), the
`claude` wrapper, and the page in VS Code mode in a browser. Not yet tried
inside VS Code itself: the Town tab, its terminals and its notifications.
The town's own terminal panel (node-pty) was added after: checked in Node
and in the page with a real shell (typing, resizing, replay, closing).
Still to do: a publisher account on the Marketplace and Open VSX.

20. **Tiny Claude Town as a VS Code extension.** A second shell around the
    same front end, beside the Tauri app (which stays the main product).
    - **Shared front end.** The village, panels, profile modal are plain
      TypeScript on a canvas and can run in a webview. Put a small adapter
      where the front end calls `invoke(...)`: Tauri on one side, the
      extension on the other.
    - **Backend port.** Rewrite `lib.rs` (session reader, stats, hook
      listener, seed file) in TypeScript inside the extension.
    - **Lost in the extension:** the pixel notifier over other apps (only
      VS Code's plain toasts are possible), and one window showing many
      projects (a VS Code window is tied to one folder).
    - **Memory:** hidden webviews are paused; keeping the village alive when
      hidden costs extra RAM.
21. **Village in the terminal area.** Your idea: opening the terminal shows
    the village straight away.
    - **"Town" tab in the bottom panel**, next to Terminal. The built-in
      Terminal tab cannot be removed or replaced, so the village sits beside
      it; drag the two side by side once (check VS Code allows that layout).
    - **No project picker.** Use the open workspace folder (each worktree is
      its own folder), or look for `.claude` / `.tiny-claude-town`. Skip the
      title screen and project list.
    - **Real VS Code terminals.** A villager's Terminal button opens a VS
      Code terminal resumed on that session, instead of the app's own right
      panel. Avoid embedding a terminal in the webview: it needs a native
      pty module that VS Code does not officially offer to extensions.
    - **Every terminal reports to the village.** Add the hook environment
      variables and a `PATH` entry with a small `claude` wrapper to all
      terminals in the workspace, so a hand-started `claude` drives its
      villager without touching the user's Claude settings.
    - **Shortcut.** Bind a key to the Town tab and open it at startup
      (taking over `` Ctrl+` `` means overriding a built-in shortcut).
