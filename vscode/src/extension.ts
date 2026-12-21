// Tiny Claude Town as a VS Code extension: the village in a "Town" tab of the
// bottom panel, next to the Terminal tab, built from the open folder's Claude
// Code sessions. The page is the Mac app's own front end (built into media/
// by `npm run build:vscode` in the repo root); it calls this side by message
// (see src/host.ts), where the Mac app would call its Rust backend.

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { Cards } from "./cards";
import { listProjects, listSessions, projectFor, projectRecap, sessionModel, sessionName, sessionStats, villageSeed } from "./data";
import { startHooks } from "./hooks";
import { addNote, deleteNote, noteCounts, notesOf, reminders } from "./notes";
import { loadPty, Ptys } from "./ptys";
import { Terminals } from "./terminals";
import { startUpdates } from "./update";

const VIEW = "tinyClaudeTown.town";

export function activate(context: vscode.ExtensionContext) {
  const out = vscode.window.createOutputChannel("Tiny Claude Town");
  context.subscriptions.push(out);
  // New versions from the repo's vscode-latest release (see update.ts).
  startUpdates(context, out);
  const storage = context.globalStorageUri.fsPath;
  fs.mkdirSync(storage, { recursive: true });
  let view: vscode.WebviewView | null = null;
  const emit = (event: string, payload: unknown) => void view?.webview.postMessage({ type: "event", event, payload });

  // The project of the open folder: the newest one whose sessions ran there.
  // Looking means reading every project's newest transcript, so it is kept a few seconds.
  let hereAt = 0;
  let hereId: string | null = null;
  const here = () => {
    if (Date.now() - hereAt < 5000) return hereId;
    hereAt = Date.now();
    hereId = null;
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      hereId = projectFor(f.uri.fsPath);
      if (hereId) break;
    }
    return hereId;
  };
  // While the folder has no session yet, look now and then, and tell the page when one appears.
  let watching: NodeJS.Timeout | null = null;
  const watchForProject = () => {
    if (watching) return;
    watching = setInterval(() => {
      hereAt = 0;
      const id = here();
      if (!id) return;
      clearInterval(watching!);
      watching = null;
      emit("project-ready", id);
    }, 4000);
  };

  // eslint-disable-next-line prefer-const
  let hub: ReturnType<typeof startHooks>;
  // Terminals have one numbering, whichever kind they are.
  let lastId = 0;
  const nextId = () => ++lastId;
  const terms = new Terminals(storage, nextId, () => hub, emit, here);
  // The town's own terminals, in its right-hand panel; VS Code's terminals
  // where node-pty cannot be loaded (it ships ready-built for macOS).
  const loaded = loadPty(context.extensionPath);
  const ptys = "pty" in loaded ? new Ptys(loaded.pty, nextId, () => hub, emit) : null;
  if (!ptys) out.appendLine(`The town's own terminals are not available here (${(loaded as { error: string }).error}); VS Code's terminals are used.`);
  hub = startHooks(
    emit,
    (term, session) => terms.adopt(term, session),
    (term, session, ended) => (ptys?.noteSession(term, session, ended), terms.noteSession(term, session, ended)),
  );
  const cards = new Cards((action) => emit("notifier-action", action));

  // Every new terminal can report to the town (a setting): the hook socket in
  // its environment and the `claude` wrapper in front of PATH (see terminals.ts).
  const applyEnv = () => {
    const env = context.environmentVariableCollection;
    env.persistent = false;
    env.clear();
    if (!vscode.workspace.getConfiguration("tinyClaudeTown").get("reportAllTerminals", true)) return;
    env.description = "Tiny Claude Town: claude started in this terminal shows in the village";
    env.replace("TINY_CLAUDE_TOWN_SOCK", hub.sock);
    env.replace("TINY_CLAUDE_TOWN_SETTINGS", hub.settings);
    // Each terminal gets its own number from the wrapper; never one inherited
    // from wherever VS Code itself was started.
    env.replace("TINY_CLAUDE_TOWN_TERM", "");
    // Also once more after the shell's startup files have run (through VS
    // Code's shell integration): a .zshrc that puts its own claude folder in
    // front of PATH would otherwise hide the wrapper.
    env.prepend("PATH", terms.bin + path.delimiter, { applyAtProcessCreation: true, applyAtShellIntegration: true });
  };
  applyEnv();

  // Whether the town is in front: its view showing in a focused window.
  // While it is, news is seen in the village and does not pop up.
  const focused = () => !!view?.visible && vscode.window.state.focused;
  let wasFocused = false;
  const tellFocus = () => {
    const now = focused();
    if (now === wasFocused) return;
    wasFocused = now;
    emit("focus-changed", now);
  };

  const reveal = () => void vscode.commands.executeCommand(`${VIEW}.focus`);
  const none = () => null;
  const commands: Record<string, (a: any) => unknown> = {
    list_projects: () => listProjects(),
    list_sessions: (a) => listSessions(a.project),
    village_seed: (a) => villageSeed(a.project, !!a.create),
    session_stats: (a) => sessionStats(a.project, a.session),
    session_model: (a) => sessionModel(a.project, a.session),
    // A web link clicked in one of the town's terminals: the default browser opens it.
    open_link: (a) => {
      const url = String(a.url ?? "");
      if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length >= 4096) throw new Error("only web links open");
      return vscode.env.openExternal(vscode.Uri.parse(url, true));
    },
    project_recap: (a) => projectRecap(a.project),
    notes_list: (a) => {
      if (!sessionName(a.session)) throw new Error("not a session");
      return notesOf(a.session);
    },
    notes_add: (a) => addNote(a.session, a.text, a.remind ?? null),
    notes_delete: (a) => deleteNote(a.session, a.id),
    notes_counts: () => noteCounts(),
    notes_reminders: () => reminders(),
    // Whether terminals open in the town ("own") or as VS Code's ("vscode").
    term_mode: () => (ptys ? "own" : "vscode"),
    pty_spawn: (a) =>
      ptys
        ? ptys.spawn(a.project, a.session ?? null, a.title ?? null, a.cols ?? 100, a.rows ?? 30)
        : terms.spawn(a.project, a.session ?? null, a.title ?? null),
    pty_submit: (a) => (ptys?.has(a.id) ? ptys.submit(a.id, a.text) : terms.submit(a.id, a.text)),
    pty_kill: (a) => (ptys?.has(a.id) ? ptys.kill(a.id) : terms.kill(a.id)),
    pty_list: () => [...(ptys?.list() ?? []), ...terms.list()].sort((a, b) => a.id - b.id),
    pty_replay: (a) => (ptys?.has(a.id) ? ptys.replay(a.id) : { data: "", end: 0 }),
    pty_write: (a) => ptys?.write(a.id, a.data),
    pty_resize: (a) => ptys?.resize(a.id, a.cols, a.rows),
    pty_kill_all: () => ptys?.killAll(),
    term_show: (a) => terms.show(a.id),
    hook_reply: (a) => hub.reply(a.id, a.answer),
    hook_release_all: () => hub.releaseAll(),
    town_project: () => {
      hereAt = 0;
      const id = here();
      if (!id) watchForProject();
      return id;
    },
    town_focused: () => focused(),
    focus_town: () => reveal(),
    outside_status: () => false,
    check_ready: () => [],
    // The Mac app's window, menu bar icon, hotkey and memory figure have no place here.
    app_memory: none,
    focus_mode: none,
    notifier_show: none,
    notifier_enabled: none,
    notifier_focus: none,
    set_hotkey: none,
    tray_update: none,
    hook_reopen: none,
    quiet_notifier: none,
    restore_notifier: none,
  };

  const onMessage = async (m: any) => {
    if (m?.type === "invoke") {
      const run = commands[m.cmd];
      try {
        if (process.env.TINY_CLAUDE_TOWN_DEBUG) out.appendLine(`invoke ${m.cmd}`);
        if (!run) throw new Error(`${m.cmd} is not available in VS Code`);
        const value = await run(m.args ?? {});
        void view?.webview.postMessage({ type: "result", id: m.id, ok: true, value: value ?? null });
      } catch (e) {
        out.appendLine(`${m.cmd} failed: ${e instanceof Error ? e.message : e}`);
        void view?.webview.postMessage({ type: "result", id: m.id, ok: false, value: e instanceof Error ? e.message : String(e) });
      }
    } else if (m?.type === "log") {
      out.appendLine(String(m.text));
    } else if (m?.type === "emit" && m.event === "notifier-cards") {
      cards.post(m.payload);
    } else if (m?.type === "storage" && typeof m.key === "string") {
      const saved = { ...context.globalState.get<Record<string, string>>("storage", {}) };
      if (typeof m.value === "string") saved[m.key] = m.value;
      else delete saved[m.key];
      void context.globalState.update("storage", saved);
    }
  };

  const page = (webview: vscode.Webview) => {
    const media = vscode.Uri.joinPath(context.extensionUri, "media");
    let html = fs.readFileSync(path.join(media.fsPath, "vscode.html"), "utf8");
    const src = webview.cspSource;
    const csp = [
      "default-src 'none'",
      `img-src ${src} data: blob:`,
      `style-src ${src} 'unsafe-inline'`,
      `font-src ${src} data:`,
      `script-src ${src}`,
      `connect-src ${src}`,
    ].join("; ");
    const head =
      `<base href="${webview.asWebviewUri(media)}/">` + `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
    // What the page keeps, handed back (see keepStorage in src/host.ts). Not run: it is data.
    const kept = JSON.stringify(context.globalState.get("storage", {})).replace(/</g, "\\u003c");
    html = html.replace("<head>", `<head>${head}`).replace("</body>", `<script type="application/json" id="town-storage">${kept}</script></body>`);
    return html;
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      VIEW,
      {
        resolveWebviewView(v) {
          view = v;
          v.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")] };
          v.webview.html = page(v.webview);
          v.webview.onDidReceiveMessage(onMessage);
          v.onDidChangeVisibility(tellFocus);
          v.onDidDispose(() => {
            if (view === v) view = null;
            hub.releaseAll();
          });
          setTimeout(tellFocus, 500);
        },
      },
      // The village keeps living while another panel tab is in front (it does
      // not draw then: the page's animation stops while it is hidden).
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.window.onDidChangeWindowState(tellFocus),
    vscode.commands.registerCommand("tinyClaudeTown.show", reveal),
    vscode.commands.registerCommand("tinyClaudeTown.newSession", () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) return void vscode.window.showInformationMessage("Open a folder first: the session runs in it.");
      terms.startNew(folder.uri.fsPath);
      reveal();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("tinyClaudeTown.reportAllTerminals")) applyEnv();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => (hereAt = 0)),
    terms,
    // The town's terminals end with VS Code, as they do when the Mac app quits.
    { dispose: () => (watching && clearInterval(watching), ptys?.killAll(), hub.dispose()) },
  );
}

export function deactivate() {}
