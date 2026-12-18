// The town's own terminals, shown in its right-hand panel as in the Mac app:
// each runs in a pseudo-terminal from node-pty, and the page draws it with
// xterm.js. The same commands and events as the Mac app's backend (pty_* in
// src-tauri/src/lib.rs), so the page does not know the difference.
//
// node-pty ships ready-built for macOS (and Windows); where it cannot be
// loaded, `loadPty` says so and the town uses VS Code's terminals instead
// (see terminals.ts).

import * as fs from "node:fs";
import * as path from "node:path";
import { projectFolder, projectsDir, sessionName, truncate } from "./data";

type IPty = {
  pid: number;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
};
type PtyModule = {
  spawn(file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }): IPty;
};

/** node-pty, or why it could not be had. */
export function loadPty(extensionRoot: string): { pty: PtyModule } | { error: string } {
  try {
    // Its helper loses the right to run when the extension is unpacked; give it back.
    const prebuilds = path.join(extensionRoot, "node_modules", "node-pty", "prebuilds");
    for (const dir of fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds) : []) {
      const helper = path.join(prebuilds, dir, "spawn-helper");
      if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return { pty: require("node-pty") as PtyModule };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** How much of a terminal's output is kept, to redraw it in a reloaded page. */
const REPLAY_BYTES = 512 * 1024;

type Entry = {
  proc: IPty;
  project: string;
  session: string | null;
  resumed: boolean;
  title: string;
  /** The last output, for a reloaded page, and how much there has been in all. */
  tail: Buffer[];
  tailBytes: number;
  total: number;
};

export class Ptys {
  private entries = new Map<number, Entry>();

  constructor(
    private pty: PtyModule,
    private nextId: () => number,
    private hub: () => { sock: string; settings: string },
    private emit: (event: string, payload: unknown) => void,
  ) {}

  has(id: number) {
    return this.entries.has(id);
  }

  /**
   * Start a terminal in a project's folder: `claude` resuming one of its
   * sessions, or (with no session) a plain shell. Returns its id, which the
   * `pty-data` and `pty-exit` events and the hooks of its `claude` carry.
   */
  spawn(project: string, session: string | null, title: string | null, cols: number, rows: number): number {
    const cwd = projectFolder(project);
    if (session && (!sessionName(session) || !fs.existsSync(path.join(projectsDir(), project, `${session}.jsonl`)))) {
      throw new Error("not a session of this project");
    }
    const id = this.nextId();
    const { sock, settings } = this.hub();

    // What VS Code's own process carries is not for a terminal: it would make
    // node-based tools started there act as part of VS Code.
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined || k.startsWith("VSCODE_") || k.startsWith("ELECTRON_")) continue;
      if (k === "CLAUDECODE" || k === "CLAUDE_CODE_ENTRYPOINT") continue;
      env[k] = v;
    }
    Object.assign(env, {
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      TINY_CLAUDE_TOWN_SOCK: sock,
      TINY_CLAUDE_TOWN_SETTINGS: settings,
      TINY_CLAUDE_TOWN_TERM: String(id),
    });
    if (session) env.TINY_CLAUDE_TOWN_RESUME = session;

    // Through the user's login shell, so PATH matches their terminal.
    const shell = process.env.SHELL || "/bin/zsh";
    const args = session
      ? ["-l", "-i", "-c", 'exec claude --settings "$TINY_CLAUDE_TOWN_SETTINGS" --resume "$TINY_CLAUDE_TOWN_RESUME"']
      : ["-l", "-i"];
    const proc = this.pty.spawn(shell, args, { name: "xterm-256color", cols: Math.max(2, cols | 0), rows: Math.max(2, rows | 0), cwd, env });
    const entry: Entry = { proc, project, session, resumed: !!session, title: truncate(title || "Shell", 120), tail: [], tailBytes: 0, total: 0 };
    this.entries.set(id, entry);

    // In a plain shell, a `claude` started by hand reports to the village too
    // (zsh and bash), without touching the user's own settings.
    if (!session && /(zsh|bash)$/.test(shell)) {
      proc.write(' claude() { command claude --settings "$TINY_CLAUDE_TOWN_SETTINGS" "$@"; }; clear\n');
    }

    proc.onData((text) => {
      const bytes = Buffer.from(text, "utf8");
      entry.tail.push(bytes);
      entry.tailBytes += bytes.length;
      while (entry.tailBytes - entry.tail[0].length >= REPLAY_BYTES) entry.tailBytes -= entry.tail.shift()!.length;
      entry.total += bytes.length;
      this.emit("pty-data", { id, data: bytes.toString("base64"), end: entry.total });
    });
    proc.onExit(({ exitCode }) => {
      this.entries.delete(id);
      this.emit("pty-exit", { id, code: exitCode });
    });
    return id;
  }

  write(id: number, data: string) {
    this.entries.get(id)?.proc.write(data);
  }

  /** Type a reply and press Enter on its own, so Claude submits it instead of taking it as a paste. */
  submit(id: number, text: string) {
    this.write(id, text);
    setTimeout(() => this.write(id, "\r"), 80);
  }

  resize(id: number, cols: number, rows: number) {
    try {
      this.entries.get(id)?.proc.resize(Math.max(2, cols | 0), Math.max(2, rows | 0));
    } catch {
      // Ended meanwhile.
    }
  }

  kill(id: number) {
    const e = this.entries.get(id);
    this.entries.delete(id);
    try {
      e?.proc.kill();
    } catch {
      // Already gone.
    }
  }

  killAll() {
    for (const id of [...this.entries.keys()]) this.kill(id);
  }

  /** A terminal's recent output, to redraw it in a reloaded page; `end` is where it stops. */
  replay(id: number) {
    const e = this.entries.get(id);
    if (!e) throw new Error("no such terminal");
    return { data: Buffer.concat(e.tail).toString("base64"), end: e.total };
  }

  list() {
    return [...this.entries].map(([id, e]) => ({ id, project: e.project, session: e.session, resumed: e.resumed, title: e.title }));
  }

  /** Which session a terminal runs, as its hooks say. */
  noteSession(id: number, session: string | null, ended: boolean) {
    const e = this.entries.get(id);
    if (!e) return;
    if (ended && !e.resumed) e.session = null;
    else if (session) e.session = session;
  }
}
