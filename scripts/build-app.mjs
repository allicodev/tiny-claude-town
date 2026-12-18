// Build the app (`npm run build:app`). Updates are signed so installed copies
// can check them: the private key is read from TAURI_SIGNING_PRIVATE_KEY, or
// else from ~/.tauri/tiny-claude-town.key. Without either, the app is built
// with no update files, and a note says so.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const env = { ...process.env };
const args = ["tauri", "build", ...process.argv.slice(2)];
const key = join(homedir(), ".tauri", "tiny-claude-town.key");
if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(key)) {
  env.TAURI_SIGNING_PRIVATE_KEY = key;
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
}
if (!env.TAURI_SIGNING_PRIVATE_KEY) {
  console.warn(`No signing key (${key}): building without update files.`);
  args.push("--config", JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
}
const run = spawnSync("npx", args, { stdio: "inherit", env });
process.exit(run.status ?? 1);
