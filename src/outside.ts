// Cards for sessions started outside the town (opt-in). A button in
// Settings installs a small script and a global hook in the user's Claude
// settings, so `claude` run in any terminal shows town-style cards while the
// town runs (and does nothing while it does not). The same button removes
// them again. See outside_install in lib.rs.

import { invoke } from "./host.ts";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { HOST } from "./host.ts";
import { IN_APP } from "./sessions.ts";
import { addSettingsAction, settings } from "./settings.ts";

let installed = false;

async function refresh() {
  if (!IN_APP) return;
  installed = await invoke<boolean>("outside_status").catch(() => false);
}

async function toggle() {
  if (!IN_APP) return;
  await refresh();
  if (installed) {
    const sure = await ask(
      "Take the town's hook back out of your Claude settings (~/.claude/settings.json) and delete its script? Sessions outside the town go back to your usual notifications.",
      { title: "Cards for outside sessions", kind: "info", okLabel: "Remove", cancelLabel: "Keep" },
    );
    if (!sure) return;
  } else {
    const sure = await ask(
      "Add a global hook to your Claude settings (~/.claude/settings.json), so Claude Code sessions started in any terminal show town-style cards while the town is running. It does nothing while the town is closed.\n\n" +
        "A copy of your settings as they are now is kept beside them (settings.json.bak-tiny-claude-town). Your other notifiers keep working; the title screen can make them stay quiet while the town shows cards.",
      { title: "Cards for outside sessions", kind: "info", okLabel: "Install", cancelLabel: "Not now" },
    );
    if (!sure) return;
  }
  try {
    await invoke(installed ? "outside_remove" : "outside_install");
    await refresh();
    // The town tells its flag file again, now that the hook is (or is not) there.
    await invoke("notifier_enabled", { on: settings().notifier }).catch(() => {});
    await message(
      installed
        ? "Installed. Claude Code sessions started from now on, in any terminal, show cards here. Sessions already running pick it up when they next start."
        : "Removed. Sessions outside the town no longer show cards here.",
      { title: "Cards for outside sessions", kind: "info" },
    );
  } catch (e) {
    await message(`Could not change your Claude settings: ${e}`, { title: "Cards for outside sessions", kind: "error" });
  }
}

void refresh();
// In VS Code every terminal reports to the town instead (see the extension's settings).
if (HOST !== "vscode") addSettingsAction(
  "notifier",
  () => (installed ? "Cards for sessions outside the town: on" : "Cards for sessions outside the town"),
  () => (installed ? "Remove" : "Install"),
  () => void toggle(),
);
