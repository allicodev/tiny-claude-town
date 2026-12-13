# Tiny Claude Town

Claude Code in a Mac window, with a pixel village that shows what Claude and
its subagents are doing.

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
  script as it was in `<script>.bak-tiny-claude-town`.

## Run

```sh
npm install
npm run tauri dev     # development window with hot reload
npm run tauri build   # builds the app and a disk image for this Mac
```

Requires Node, Rust, and the `claude` CLI on your PATH. The title screen
checks the last of these, and the rest of what the app needs, each time it
opens.

The build lands in `src-tauri/target/release/bundle/`: `macos/Tiny Claude
Town.app` and `dmg/Tiny Claude Town_<version>_<arch>.dmg`. It is made for
the kind of Mac it was built on (Apple silicon or Intel) and is signed only
for local use, not notarised. On another Mac, the first launch needs
right-click, Open (or System Settings, Privacy & Security, Open Anyway).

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
  the village's own sprites, the "Open a repo" button, and a check that the
  machine has what the app needs (`check_ready` in `lib.rs`).
- `src/menu.ts` is the project list: pick a project and its village is built.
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
- Every villager is drawn from who they are: `characterFor(text)` in
  `src/sprites.ts` takes anything that identifies a person (a session id
  here) and always returns the same, one-of-a-kind character for it: skin,
  hair and hairstyle, hat, clothes, glasses, beard and so on. A session's
  villager is named after the session's title and labelled with its size
  and rank.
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
- `src/scene.ts` runs the camera, the agents, the animals and clicks.
- `src/pathfind.ts` finds a walking route between two tiles.
- `src/sprites.ts` holds every picture, looked up by key. The stone and
  plank tiles, the villagers and their speech icons are still drawn by code
  here; everything else is loaded from `src/art/`.
- `src/art/*.sprites.json` is our own art, kept as pixel grids we improve
  over time: `trees.sprites.json` for trees, `plants.sprites.json` for
  bushes, flowers, reeds and lily pads, `lamps.sprites.json` for street lamps,
  `props.sprites.json` for benches, fences and other objects,
  `buildings.sprites.json` for every building,
  `crops.sprites.json`, `animals.sprites.json`, and `ground.sprites.json`
  for grass, soil, water, sand and the dirt path. Each sprite has a size, a
  palette (one character per colour) and either `rows` (one picture) or
  `frames` (several), one character per pixel, with `.` for see-through.
  Rows are stored packed (`12a` is twelve `a` pixels, `7(l3kh)` is the group
  `l3kh` seven times, `=` repeats the row above; `src/spriteCodec.ts` has the full list), and plain rows work too.
  `node scripts/pack-sprites.mjs --unpack` writes plain rows for editing by
  hand and `node scripts/pack-sprites.mjs` packs them again. Palette keys
  must be letters.
  Trees and plants with three frames sway (still, lean left, lean right);
  `lamp` has two frames, off then lit. Saving the file reloads the village.
- `public/sprites/` takes PNGs that override either of the above; see the
  README there.
