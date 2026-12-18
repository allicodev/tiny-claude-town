// The town's sessions run in VS Code's own terminals. Each terminal the town
// knows has a number, passed to the shell as TINY_CLAUDE_TOWN_TERM, which the
// hooks send back with every event (see hooks.ts), so the town knows which
// villager is speaking.
//
// A terminal opened from a villager resumes their session with the town's
// hooks. With "report every terminal" on, a small `claude` wrapper is put in
// front of PATH in every new terminal, so a `claude` started by hand reports
// too; its terminal is taken in by the number the wrapper makes from the
// shell's process id (see `adopt`).

import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { projectFolder, projectsDir, sessionName, truncate } from "./data";

/** Numbers from here up come from the wrapper: this plus the shell's process id. */
const WRAPPED = 1_000_000;

type Entry = { terminal: vscode.Terminal; project: string; session: string | null; resumed: boolean; title: string };

/**
 * The wrapper: run the real `claude` with the town's hook settings while the
 * town is listening, and plain `claude` otherwise.
 */
const WRAPPER = `#!/bin/sh
# Tiny Claude Town (VS Code): runs the real claude with the town's hooks, so
# this terminal's session shows in the village. Put in front of PATH by the
# extension; does nothing extra while the town is not listening.
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PATH=$(printf '%s' "$PATH" | tr ':' '\\n' | grep -vxF "$here" | paste -sd: -)
export PATH
if [ -n "$TINY_CLAUDE_TOWN_SOCK" ] && [ -S "$TINY_CLAUDE_TOWN_SOCK" ] && [ -f "$TINY_CLAUDE_TOWN_SETTINGS" ]; then
  if [ -z "$TINY_CLAUDE_TOWN_TERM" ]; then
    TINY_CLAUDE_TOWN_TERM=$((${WRAPPED} + PPID))
    export TINY_CLAUDE_TOWN_TERM
  fi
  exec claude --settings "$TINY_CLAUDE_TOWN_SETTINGS" "$@"
fi
exec claude "$@"
`;

export class Terminals implements vscode.Disposable {
  private entries = new Map<number, Entry>();
  private subs: vscode.Disposable[] = [];
  readonly bin: string;

  constructor(
    storage: string,
    /** Numbers for terminals, shared with the town's own (ptys.ts). */
    private nextId: () => number,
    private hub: () => { sock: string; settings: string },
    private emit: (event: string, payload: unknown) => void,
    /** The project of the open folder, which terminals the town did not open belong to. */
    private here: () => string | null,
  ) {
    this.bin = path.join(storage, "bin");
    fs.mkdirSync(this.bin, { recursive: true });
    fs.writeFileSync(path.join(this.bin, "claude"), WRAPPER, { mode: 0o755 });
    this.subs.push(
      vscode.window.onDidCloseTerminal((closed) => {
        for (const [id, e] of this.entries) {
          if (e.terminal !== closed) continue;
          this.entries.delete(id);
          this.emit("pty-exit", { id, code: closed.exitStatus?.code ?? null });
        }
      }),
    );
  }

  /** What a terminal of the town is given, on top of what VS Code gives every terminal. */
  private env(id: number): Record<string, string | null> {
    const { sock, settings } = this.hub();
    return {
      TINY_CLAUDE_TOWN_SOCK: sock,
      TINY_CLAUDE_TOWN_SETTINGS: settings,
      TINY_CLAUDE_TOWN_TERM: String(id),
      // If VS Code itself was started from a Claude Code session, the one here is not nested in it.
      CLAUDECODE: null,
      CLAUDE_CODE_ENTRYPOINT: null,
    };
  }

  private open(id: number, cwd: string, title: string, command: string | null): vscode.Terminal {
    const terminal = vscode.window.createTerminal({
      name: truncate(title, 40),
      cwd,
      env: this.env(id),
      iconPath: new vscode.ThemeIcon("home"),
    });
    // Typed into the shell, so the terminal stays when claude ends, as a shell in the project.
    if (command) terminal.sendText(command, true);
    terminal.show(false);
    return terminal;
  }

  /** Open a villager's session (or, with none, a shell) in a project's folder. Returns its number. */
  spawn(project: string, session: string | null, title: string | null): number {
    const cwd = projectFolder(project);
    if (session && (!sessionName(session) || !fs.existsSync(path.join(projectsDir(), project, `${session}.jsonl`)))) {
      throw new Error("not a session of this project");
    }
    const id = this.nextId();
    const name = title || "Shell";
    // The session id is letters, digits and dashes only (checked above), so it is safe to type.
    const command = session ? `command claude --settings "$TINY_CLAUDE_TOWN_SETTINGS" --resume ${session}` : null;
    this.entries.set(id, { terminal: this.open(id, cwd, name, command), project, session, resumed: !!session, title: name });
    return id;
  }

  /** A new Claude session in a folder (the "New Claude Session" command); the village takes it in. */
  startNew(cwd: string): number {
    const id = this.nextId();
    const terminal = this.open(id, cwd, "Claude", `command claude --settings "$TINY_CLAUDE_TOWN_SETTINGS"`);
    this.entries.set(id, { terminal, project: this.here() ?? "", session: null, resumed: false, title: "Claude" });
    this.emit("term-adopt", { id, title: "Claude", session: null, external: true });
    return id;
  }

  /**
   * An event from a terminal the town has not seen: a `claude` started by
   * hand through the wrapper. Its number says which shell it runs in; the
   * terminal of that shell is taken in, and the village is told.
   */
  async adopt(term: number, session: string | null) {
    if (term < WRAPPED || this.entries.has(term)) return;
    const pid = term - WRAPPED;
    for (const terminal of vscode.window.terminals) {
      if ((await terminal.processId) !== pid) continue;
      this.entries.set(term, { terminal, project: this.here() ?? "", session, resumed: false, title: terminal.name });
      this.emit("term-adopt", { id: term, title: terminal.name, session, external: true });
      return;
    }
  }

  /** Which session a terminal runs, as its hooks say. */
  noteSession(term: number, session: string | null, ended: boolean) {
    const e = this.entries.get(term);
    if (!e) return;
    if (ended && !e.resumed) e.session = null;
    else if (session) e.session = session;
  }

  has(id: number) {
    return this.entries.has(id);
  }

  show(id: number) {
    this.entries.get(id)?.terminal.show(false);
  }

  /** Type a reply into a session and press Enter on its own, so Claude submits it. */
  submit(id: number, text: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.terminal.sendText(text, false);
    setTimeout(() => e.terminal.sendText("\r", false), 80);
  }

  kill(id: number) {
    const e = this.entries.get(id);
    this.entries.delete(id);
    e?.terminal.dispose();
  }

  /** The terminals still open, for a page that has (re)loaded. */
  list() {
    return [...this.entries].map(([id, e]) => ({ id, project: e.project, session: e.session, resumed: e.resumed, title: e.title, external: true }));
  }

  dispose() {
    for (const s of this.subs) s.dispose();
  }
}
