// Updates without the Marketplace. Every push to main builds the extension
// and puts it on the repo's "vscode-latest" release (see
// .github/workflows/vscode.yml), with a small vscode-latest.json saying which
// version it is. On start, and from the command "Check for Updates", the
// extension looks there; a newer version is offered, and only installed when
// you say so. Then a reload puts it to use.

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

const RELEASE = "https://github.com/allicodev/tiny-claude-town/releases/download/vscode-latest";
const INFO_URL = `${RELEASE}/vscode-latest.json`;
// Always this one file, from this repo: nothing named in the JSON is fetched.
const VSIX_URL = `${RELEASE}/tiny-claude-town.vsix`;
const SKIPPED_KEY = "update.skipped";

/** Whether version a is newer than b ("0.1.42" against "0.1.9"). */
export function newer(a: string, b: string): boolean {
  const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

async function latestVersion(): Promise<string | null> {
  const res = await fetch(INFO_URL, { signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null; // nothing published yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const info = (await res.json()) as { version?: unknown };
  return typeof info.version === "string" && /^\d+\.\d+\.\d+$/.test(info.version) ? info.version : null;
}

async function install(context: vscode.ExtensionContext, version: string, out: vscode.OutputChannel) {
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Updating Tiny Claude Town to ${version}…` },
    async () => {
      const res = await fetch(VSIX_URL, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`the download failed (${res.status})`);
      const bytes = Buffer.from(await res.arrayBuffer());
      // A .vsix is a zip file: it starts with "PK".
      if (bytes.length < 1024 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("the download is not an extension package");
      const dir = context.globalStorageUri.fsPath;
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "update.vsix");
      fs.writeFileSync(file, bytes);
      try {
        await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
      } finally {
        fs.rmSync(file, { force: true });
      }
    },
  );
  out.appendLine(`updated to ${version}`);
  const reload = await vscode.window.showInformationMessage(
    `Tiny Claude Town ${version} is installed. Reload the window to use it (the town's terminals restart).`,
    "Reload",
  );
  if (reload === "Reload") await vscode.commands.executeCommand("workbench.action.reloadWindow");
}

/**
 * Look for a newer version and offer it. `asked` is true from the command:
 * then "you are up to date" and errors are said too, and a skipped version is
 * offered again.
 */
export async function checkForUpdate(context: vscode.ExtensionContext, out: vscode.OutputChannel, asked: boolean) {
  const current = String(context.extension.packageJSON.version ?? "0.0.0");
  try {
    const latest = await latestVersion();
    if (!latest || !newer(latest, current)) {
      if (asked) void vscode.window.showInformationMessage(`Tiny Claude Town is up to date (${current}).`);
      return;
    }
    if (!asked && context.globalState.get<string>(SKIPPED_KEY) === latest) return;
    const choice = await vscode.window.showInformationMessage(
      `Tiny Claude Town ${latest} is available (you have ${current}).`,
      "Update",
      "Later",
      "Skip this version",
    );
    if (choice === "Skip this version") return void context.globalState.update(SKIPPED_KEY, latest);
    if (choice === "Update") await install(context, latest, out);
  } catch (e) {
    out.appendLine(`update check: ${e instanceof Error ? e.message : e}`);
    if (asked) void vscode.window.showWarningMessage(`Could not update Tiny Claude Town: ${e instanceof Error ? e.message : e}`);
  }
}

/** Check a little after start (not while developing the extension), and register the command. */
export function startUpdates(context: vscode.ExtensionContext, out: vscode.OutputChannel) {
  context.subscriptions.push(
    vscode.commands.registerCommand("tinyClaudeTown.checkForUpdates", () => checkForUpdate(context, out, true)),
  );
  const auto = vscode.workspace.getConfiguration("tinyClaudeTown").get<boolean>("checkForUpdates", true);
  if (!auto || context.extensionMode !== vscode.ExtensionMode.Production) return;
  const timer = setTimeout(() => void checkForUpdate(context, out, false), 15000);
  context.subscriptions.push({ dispose: () => clearTimeout(timer) });
}
