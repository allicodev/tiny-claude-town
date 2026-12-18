# Replacing the placeholder art

Every picture in the village is a placeholder painted by code in
`src/sprites.ts`. To replace one with real pixel art:

1. Save a PNG in this folder.
2. Add it to `manifest.json` under the sprite's key:

   ```json
   {
     "farmhouse": "farmhouse.png",
     "villager-0": "claude.png"
   }
   ```

3. Reload the app.

A PNG must be exactly the size of the sheet it replaces: frame width × columns
by frame height × rows. If the size is wrong the placeholder stays and the
browser console says which size is needed.

Things are anchored by the bottom of the sprite, centred on the tiles they
stand on, so keep the ground line at the bottom of the image. One tile is
16×16 pixels.

## Keys and sizes

Our own trees, plants, props and lamps are now painted four times finer
than the sizes below, and ground tiles twice as fine. A replacement PNG for
one of them must be that much larger each way (a `lamp` sheet is 128×160:
two frames of 64×160). `src/art/pictures.json` lists the exact frame size
and `res` (how many times finer) of each.

| Key | Frame | Sheet layout |
|---|---|---|
| `villager-0` … `villager-4` (0 is the main agent) | 16×32 | 4 columns (walk frames) × 4 rows (down, right, up, left) |
| `tile-grass-0` … `-3`, `tile-dirt`, `tile-soil`, `tile-water`, `tile-sand`, `tile-stone`, `tile-planks` | 32×32 (shown 16×16) | single |
| `water-shine` | 16×16 | 2 frames in a row |
| `tree-oak`, `tree-maple`, `tree-apple`, `tree-willow` | 192×256 (shown 48×64) | 3 frames in a row (still, lean left, lean right) |
| `tree-pine` | 128×224 (shown 32×56) | 3 frames in a row |
| `tree-fruit` | 128×192 (shown 32×48) | 3 frames in a row |
| `bush`, `bush-berry`, `flower-a/b/c`, `lily` | 64×64 (shown 16×16) | 3 frames in a row |
| `stump`, `rock` | 64×64 (shown 16×16) | single |
| `tallgrass` | 64×64 (shown 16×16) | 3 frames in a row |
| `reeds` | 64×96 (shown 16×24) | 3 frames in a row |
| `lamp` | 16×40 | 2 frames in a row (off, lit) |
| `lamp-glow` | 16×16 | single, drawn over a lit lamp's head at night |
| `farmhouse` | 96×104 | single |
| `barn` | 112×100 | single |
| `coop` | 64×56 | single |
| `library` | 80×92 | single |
| `workshop` | 64×60 | single |
| `greenhouse` | 80×76 | single |
| `windmill` | 48×88 | single |
| `windmill-blades` | 72×72 | 8 frames in a row (one quarter turn) |
| `silo` | 32×72 | single |
| `stall`, `stall-b`, `stall-c`, `stall-d` | 48×48 | single |
| `cottage` | 64×56 | single |
| `tent` | 32×32 | single |
| `fountain` | 48×48 | 3 frames in a row |
| `well` | 32×44 | single |
| `crop-cabbage`, `crop-tomato`, `crop-corn`, `crop-pumpkin`, `crop-carrot` | 16×24 | 4 frames in a row (seed, sprout, growing, ripe) |
| `cow` | 28×20 | 2 frames in a row, facing right |
| `sheep`, `pig` | 24×18, 24×16 | 2 frames in a row, facing right |
| `chicken` | 14×14 | 2 frames in a row, facing right |
| `duck` | 16×12 | 2 frames in a row, facing right |
| `dog` | 22×16 | 2 frames in a row, facing right |

Smaller props (`bench`, `hammock`, `campfire`, `fence-h`, `fence-v`,
`bin`, `mailbox`, and so on), the speech `bubble`, the `icon-*` set and the
`fx-*` effects can be replaced the same way. Their sizes are in
`src/sprites.ts`, next to each `define(...)` call.

## Limits for now

- The ground is laid one whole tile at a time. Real tilesets usually need
  edge and corner tiles (autotiling); that is not built yet.
- A building's size on the map is fixed in `src/world.ts`. A replacement that
  is larger or smaller needs its footprint changed there too.
