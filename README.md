# Tiny Claude Town

Claude Code in a Mac window, with a pixel village that shows what Claude and
its subagents are doing. What changed in each version: `CHANGELOG.md`.

- **Getting in:** the title screen's **Enter the town** opens the repo you
  used last; **Choose a repo** lists them all. In the town, the left panel's
  **Repos** tab goes from repo to repo, and terminals keep running in all of
  them. Clicking an establishment shows whose it is (press the owner to pick
  that villager out) and how it grows.

- **Terminals (right panel):** real terminals running the `claude` CLI, one
  tab per session. Pick a villager and press **Terminal** to resume their
  session, or **+ New** for a fresh one. The panel can be folded away.
- **Village:** a farm village you can zoom and pan, built from a project's
  stored sessions. Each session is a villager with an establishment.
- **What villagers do** follows their session in the terminals:
  - open but not running: they stroll and socialise at the market, like
    everyone whose session is not open;
  - running: they work at their establishment, with their agents;
  - done: a short cheer, then back to the market.
- **What the work looks like** depends on what was asked (the prompt, or
  failing that the session's title):
  - a bug fix: a fight with that place's pest (crows on a farm, a fox among
    the livestock, a giant pike at a lake, rats at a house);
  - an upgrade or improvement: a building job (sprinklers, a new fence, a
    longer dock, an extension);
  - anything else: the ordinary work (watering, feeding, fishing; at a house
    they simply go indoors).

- **Villagers come alive:** they sit on benches, wave hello to neighbours,
  wave back when clicked, wave for attention when their session needs you,
  cheer when a task is done and doze off when asleep. A tree or building
  turns see-through while someone walks behind it. Clicking a villager shows
  a card with their portrait, whose face follows the session (focused at
  work, happy when done, worried when it needs you, tired when asleep).
- **Day and night:** the clock button switches between a fast day cycle,
  your real clock, always day and always night. Each village day has its
  own weather (clear, cloudy, a spell of rain, or fog), and each hour its
  own light: pink dawn, gold late afternoon, blue dusk, then lamplight and
  fireflies. By day cloud shadows drift over the ground, butterflies keep
  to the flowers and birds fly over. Settings, Display, "Weather and
  ambience" turns the extras off.
- **Notifier:** while the town is in the background, a small pixel window in
  the top-right corner of the screen shows a card when a session is done,
  needs your OK, asks a question, or is waiting. Reply, Allow, Always allow,
  say No (with a note), or pick answers right there, or press Open to jump to
  its terminal. The terminal asks at the same time; whichever you answer
  first wins and the card goes away. Turn it (and its chime) off in Settings.
  If you have a notifier hook of your own, it can stay quiet for the town's
  sessions while this one is on: each terminal gets
  `TINY_CLAUDE_TOWN_NOTIFIER`, the path of a file that exists only while the
  town's notifier is switched on. Add this to the top of your hook script:
  `[ -n "$TINY_CLAUDE_TOWN_NOTIFIER" ] && [ -f "$TINY_CLAUDE_TOWN_NOTIFIER" ] && exit 0`
  The title screen checks for this ("Notifier"): it looks at the hooks in
  `~/.claude/settings.json` that fire on Notification, Stop and
  PermissionRequest, and when one runs a shell script without that line,
  "Make it quiet in town" adds it after the `#!` line, keeping a copy of the
  script as it was in `<script>.bak-tiny-claude-town`; "Restore original"
  puts that copy back.
  - Cards from one session stack into one (with a count, the older ones
    folded behind the newest). An edit ask shows a coloured line diff. An ask
    counts down to the 30 minutes after which the terminal decides, and
    nudges in the last two.
  - Settings choose which events make a card (asks, done, done only for
    tasks of some length, waiting), and quiet hours (by the clock, or while
    macOS Focus is on, if the app can read it) that hold cards back or only
    mute the chime, then show what came in.
  - A hotkey (⌃⌥N by default) brings the top card forward from any app:
    A allows, D says no, Enter replies, O opens, X dismisses, the arrows pick
    a card, Esc hides.
  - "Recent" (in the bar over the village, and on the project list) lists the
    last 20 cards and what became of each. "Today" shows what each session
    finished, the files it touched, and its time working against waiting on
    you. A summary card comes once for each day of work: today's at the hour
    set in Settings, or, when you open the town on a later day, the last day
    with work you have not seen yet.
  - The villager whose session waits on you jumps under a "!" in the village.
- **Menu bar icon:** a tiny pixel villager with the number of sessions
  waiting on you. Its menu shows the notifier or opens the town. While it is
  on, closing the town only hides it (Quit is in the icon's menu).
- **Outside the town (opt-in):** Settings, Notifier, "Cards for sessions
  outside the town" installs a small script in
  `~/.claude/tiny-claude-town/` and a global hook in `~/.claude/settings.json`
  (a copy is kept first), so `claude` started in any terminal shows cards here
  while the town runs; it does nothing while it does not. The same button
  removes both.
- **Notes:** each session's profile has a Notes tab: notes and reminders to
  come back to, added or deleted there. Claude adds them too: in a session,
  ask it to remember something, or say "remind me on June 24, 2027 to…".
  When a session starts, the town tells Claude where its notes go (one small
  JSON file each, in the app's data folder, never in the project) and which
  notes it has. A note with a date comes back as a card when it is due (a
  date alone means 9:00), and its villager jumps under a "!" until then.
- **Reloads:** terminals keep running if the page reloads (a hot reload in
  development, or a crash of the page): the town takes them up again and
  redraws their recent output.
- **Last time…:** opening a project shows what its last session did
  (prompts, files, commits, tests, unfinished tasks, Claude's last words) and
  a suggested next step, from the transcript, `git status` and a TODO file.
  It opens by itself on the first visit to a repo each day; the **Last time**
  button opens it whenever you like.

## Run

```sh
npm install
npm run tauri dev     # development window with hot reload
npm run build:app     # builds the app and a disk image for this Mac
npm run build:clean   # the same, after deleting the old bundle
```

**Updates:** installed copies check GitHub releases on the title screen and
offer to update. Updates are signed: `npm run build:app` signs with
`~/.tauri/tiny-claude-town.key` (or `TAURI_SIGNING_PRIVATE_KEY`), and builds
without update files when there is no key. Pushing a tag such as `v1.1.0`
runs `.github/workflows/release.yml`, which builds and publishes the release
with its `latest.json`; it needs the key's contents as the repository secret
`TAURI_SIGNING_PRIVATE_KEY`. Raise the version in `package.json`,
`src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` before tagging.

Requires Node, Rust, and the `claude` CLI on your PATH. The title screen
checks the last of these, and the rest of what the app needs, each time it
opens.

The build lands in `src-tauri/target/release/bundle/`: `macos/Tiny Claude
Town.app` and `dmg/Tiny Claude Town_<version>_<arch>.dmg`. It is made for
the kind of Mac it was built on (Apple silicon or Intel) and is signed only
for local use, not notarised. On another Mac, the first launch needs
right-click, Open (or System Settings, Privacy & Security, Open Anyway).

## VS Code extension

The same village also runs as a **Town** tab in VS Code's bottom panel, built
from the open folder's sessions, with VS Code's own terminals and
notifications. It lives in `vscode/`; see `vscode/README.md`.

```sh
npm run build:vscode     # the page (into vscode/media) and the extension
npm run package:vscode   # the same, then vscode/tiny-claude-town-<version>.vsix
```

Install the `.vsix` with **Extensions: Install from VSIX…** or
`code --install-extension vscode/tiny-claude-town-0.1.0.vsix`. To share it
widely, publish it to the VS Code Marketplace (`npx vsce publish`) and Open
VSX (`npx ovsx publish`) under a publisher account.

**Updates:** every push to `main` builds the extension
(`.github/workflows/vscode.yml`) and puts it on the repo's `vscode-latest`
release as version `0.1.<run number>`. Installed copies check that release a
little after VS Code starts and offer the update (Update, Later, Skip this
version); nothing is installed until you choose Update, then a reload puts it
to use. **Tiny Claude Town: Check for Updates** checks on demand, and the
setting `tinyClaudeTown.checkForUpdates` turns the start-up check off. Put
`[skip release]` in a commit message to push to `main` without a new version.
The release is a pre-release, so the Mac app's own updates (from the latest
release) are not affected.
The same build is published to the VS Code Marketplace when the repository
secret `VSCE_PAT` is set, so Marketplace installs update the usual way.

## How it works

- `src-tauri/src/lib.rs` starts each `claude` in its own pseudo-terminal and
  passes bytes to and from the window. Hook events are tagged with the
  terminal they came from. `src/terminals.ts` is the right panel. It also listens on a Unix socket in the
  temp folder.
- Claude is started with `--settings` pointing at a generated file that adds
  hooks. Each hook pipes its event into that socket. Your own Claude
  settings files are not modified.
- `src/tutorial.ts` is the tour shown when a project opens, until "Don't
  show again" is ticked; `src/settings.ts` holds the settings and can replay it.
- `src/title.ts` is the first screen: a picture of the town painted from
  the village's own sprites, "Enter the town" and "Choose a repo", and a
  check that the machine has what the app needs (`check_ready` in `lib.rs`).
- `src/menu.ts` builds a repo's village, from the title screen, the full
  repo list or the left panel's Repos tab (`src/panel.ts`).
- `src/sessions.ts` turns a project's stored sessions into villagers. Each
  session owns one establishment: a house, a farm, livestock or a lake
  (fixed by the session's id). Its transcript size sets its level, 1 to 7
  (the `RANKS` table), and the establishment is built at that level, so it
  grows as the session does. Its subagents become farmhands. The list comes
  from the Rust commands `list_projects` and `list_sessions`, which only
  read `~/.claude/projects`. In a plain browser there is no backend, so
  sample projects are shown instead.
- Each project gets its own village from a seed: the woodland, where each
  establishment settles, the lake's shape and which way its stream runs
  (west, east or south), the crops, and the landmarks (a windmill, a picnic
  spot and so on). With your permission (asked once per project) the seed
  is saved in `<project>/.tiny-claude-town/village.json`, next to a
  `.gitignore` that keeps that folder out of git. Otherwise the seed is
  worked out from the folder's path. Edit the number to get another village.
- The middle of the map is the meeting place: a campfire below five
  sessions, otherwise a market with 2 to 10 stalls (about four for every
  ten sessions) and a fountain once there are four stalls. Establishments
  settle around it at random, as near as they find room, and a winding path
  is trodden from each one to the middle. The map is sized to fit, so fewer
  sessions give a smaller map. At most 24 sessions are shown.
- Every villager is drawn from who they are: `characterFor(text)` (in
  `src/sprites.ts`, painted by `src/villager.ts`) takes anything that
  identifies a person (a session id here) and always returns the same,
  one-of-a-kind character for it, put together from parts: build and
  height, face (eyes, brows, nose, mouth), hair (19 styles), hat, top,
  trousers, shorts or skirt, shoes, glasses, beard, bag, earrings and
  colours. No picture is stored per villager. Each sheet has eight rows:
  walking down, right, up and left, then idle (blink, breathe), sitting,
  working (a mallet swing) and gestures (waving, cheering, asleep); see
  `VILLAGER_ROWS`. `portraitFor(text, mood)` gives the same villager's
  head-and-shoulders portrait with one of five moods, for the click card,
  the session list, the profile and the notifier. `src/ink.ts` is the small
  pixel painter they use. A session's villager is named after the
  session's title and labelled with its size and rank.
- A villager whose session is active works at its own establishment.
  Everyone else keeps moving. Each time they finish what they were doing
  (6 to 20 seconds after arriving) one roll picks what is next: 60% join
  the others at a stall, the fountain, a bench or the fire; 25% wander
  round the market; 10% go home for a while; 5% stroll anywhere in the
  village (the `ROAM` table in `src/scene.ts`).
- `src/notify.ts` turns hook events into notifier cards and carries out what
  is pressed on them; `src/notifier.ts` (with `notifier.html` and
  `src/notifier.css`) is the corner window that shows them. A permission
  request's hook (`PermissionRequest`, see `ASK_COMMAND` in `lib.rs`) is held
  open on the socket until a card is answered, then prints the decision.
- `src/main.ts` maps hook events to moods.
- `src/world.ts` generates the village: ground, establishments, the middle,
  walkable tiles and the spots villagers work and meet at.
- `src/scene.ts` runs the camera, the agents, the animals and clicks, picks
  each villager's pose, and makes scenery see-through over villagers.
- `src/ambience.ts` holds the weather and the feel of each hour: the colour
  of the light, cloud shadows, mist, rain, birds, butterflies and
  flickering lamplight.
- `src/pathfind.ts` finds a walking route between two tiles.
- `src/sprites.ts` holds every picture, looked up by key. Villagers and
  portraits (from `src/villager.ts`), speech icons and small effects are
  drawn by code, four times finer than the village grid; everything else is
  loaded from `src/art/`.
- `src/art/pictures/*.png` is our fine art, painted at four picture pixels
  to each village pixel (two for ground tiles). Scripts paint them and list
  them in `src/art/pictures.json` (size, frames, and how far a picture
  sways): `node scripts/make-trees.mjs` for trees, `make-plants.mjs` for
  bushes, flowers, reeds, lily pads, tall grass, rocks, stumps and logs,
  `make-props.mjs` for benches, fences, the campfire, street lamps and
  other objects, `make-ground.mjs` for grass, the dirt path, soil,
  water, sand, paving and planks, `make-buildings.mjs` for the houses,
  barn, coop, library, workshop and greenhouse, `make-landmarks.mjs` for
  the windmill, silo, stalls, tent, fountain and well, `make-crops.mjs`
  and `make-animals.mjs`. To change a picture, change its painter
  or recipe in the script and run it again. `scripts/lib/paint.mjs` holds
  the painting tools they share. The app loads these files before it
  starts (`src/boot.ts`).
  Trees and plants sway (still, lean left, lean right); `lamp` has two
  frames, off then lit.
- `public/sprites/` takes PNGs that override either of the above; see the
  README there.
