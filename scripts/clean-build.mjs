// Delete the old app bundle (and the old front-end build) before building,
// so no stale .app or .dmg is left beside the new one. Used by
// `npm run build:clean`.
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
for (const dir of ["src-tauri/target/release/bundle", "dist"]) {
  rmSync(root + dir, { recursive: true, force: true });
  console.log(`removed ${dir}`);
}
