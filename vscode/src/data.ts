// Projects and sessions stored by Claude Code, read the same way as the Mac
// app's backend does (src-tauri/src/lib.rs): the list of projects and their
// sessions, a session's counts, the village seed, and "Last time…". Only
// reads, except the village seed file, which the town makes when allowed.

import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const truncate = (s: string, max: number) => [...s].slice(0, max).join("");

export function projectsDir(): string {
  const config = process.env.CLAUDE_CONFIG_DIR;
  return config ? path.join(config, "projects") : path.join(os.homedir(), ".claude", "projects");
}

/** Up to `max` bytes from the start (or the end) of a file, as text. */
export function readPart(file: string, max: number, fromEnd: boolean): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(max, size);
    const start = fromEnd ? size - length : 0;
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** The string value of the first (or last) `"key":"…"` in a piece of a transcript (which may be cut off). */
export function stringField(text: string, key: string, last: boolean): string | null {
  const needle = `"${key}":"`;
  const at = last ? text.lastIndexOf(needle) : text.indexOf(needle);
  if (at < 0) return null;
  // Find the closing quote, skipping escaped characters, then let JSON read the string.
  let i = at + needle.length;
  for (; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') break;
  }
  if (i >= text.length) return null;
  try {
    return JSON.parse(text.slice(at + needle.length - 1, i + 1)) as string;
  } catch {
    return null;
  }
}

type FileInfo = { file: string; size: number; modified: number; created: number };

/** The `.jsonl` transcripts directly inside a folder. */
export function transcripts(dir: string): FileInfo[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: FileInfo[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.isFile()) out.push({ file, size: st.size, modified: Math.round(st.mtimeMs), created: Math.round(st.birthtimeMs) });
    } catch {
      // Gone meanwhile.
    }
  }
  return out;
}

const newest = (files: FileInfo[]) => files.reduce<FileInfo | null>((a, b) => (!a || b.modified > a.modified ? b : a), null);

/** The folder a session was run in, or "" when the transcript does not say. */
export function sessionCwd(transcript: string): string {
  return stringField(readPart(transcript, 256 * 1024, false), "cwd", false) ?? "";
}

export const plainName = (s: string) => !!s && !/[/\\]/.test(s) && !s.includes("..");
/** A session id as Claude Code writes them: letters, digits and dashes. */
export const sessionName = (s: string) => !!s && s.length <= 80 && /^[A-Za-z0-9-]+$/.test(s);

/** The folder a listed project's sessions were run in, from its own newest transcript. */
export function projectFolder(project: string): string {
  if (!plainName(project)) throw new Error("not a project folder");
  const last = newest(transcripts(path.join(projectsDir(), project)));
  if (!last) throw new Error("no sessions");
  const folder = sessionCwd(last.file);
  if (!path.isAbsolute(folder) || !isDir(folder)) throw new Error("the project folder is no longer there");
  return folder;
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

export type ProjectInfo = { id: string; path: string; sessions: number; bytes: number; lastActive: number };

export function listProjects(): ProjectInfo[] {
  const root = projectsDir();
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const projects: ProjectInfo[] = [];
  for (const id of names) {
    const dir = path.join(root, id);
    if (!isDir(dir)) continue;
    const files = transcripts(dir);
    const last = newest(files);
    if (!last) continue;
    projects.push({
      id,
      path: sessionCwd(last.file),
      sessions: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      lastActive: last.modified,
    });
  }
  return projects.sort((a, b) => b.lastActive - a.lastActive);
}

/** The project whose sessions ran in this folder: the most recent one that did. */
export function projectFor(folder: string): string | null {
  const want = path.resolve(folder);
  const found = listProjects().find((p) => p.path && path.resolve(p.path) === want);
  return found?.id ?? null;
}

export type SessionInfo = { id: string; title: string; branch: string; bytes: number; agents: number; started: number; lastActive: number };

/** A session's title, as the session list shows it. */
function titleOf(tail: string): string {
  return stringField(tail, "customTitle", true) ?? stringField(tail, "aiTitle", true) ?? stringField(tail, "lastPrompt", true) ?? "";
}

export function listSessions(project: string): SessionInfo[] {
  if (!plainName(project)) throw new Error("not a project folder");
  const dir = path.join(projectsDir(), project);
  const sessions: SessionInfo[] = [];
  for (const t of transcripts(dir)) {
    const id = path.basename(t.file, ".jsonl");
    const agents = transcripts(path.join(dir, id, "subagents"));
    const tail = readPart(t.file, 256 * 1024, true);
    sessions.push({
      id,
      title: truncate(titleOf(tail).split("\n")[0] ?? "", 120),
      branch: stringField(tail, "gitBranch", true) ?? "",
      bytes: t.size + agents.reduce((n, a) => n + a.size, 0),
      agents: agents.length,
      started: t.created,
      lastActive: t.modified,
    });
  }
  return sessions.sort((a, b) => b.lastActive - a.lastActive);
}

/** Whether a path is a transcript inside Claude Code's own projects folder. */
export function knownTranscript(transcript: string): string | null {
  const root = path.resolve(projectsDir());
  const file = path.resolve(transcript);
  return file.startsWith(root + path.sep) && !transcript.split(/[/\\]/).includes("..") ? file : null;
}

export function transcriptTitle(transcript: string): string | null {
  const file = knownTranscript(transcript);
  if (!file) return null;
  const title = truncate(titleOf(readPart(file, 256 * 1024, true)).split("\n")[0] ?? "", 80);
  return title || null;
}

/** The text of Claude's last reply in a transcript. */
export function lastReply(transcript: string): string | null {
  const file = knownTranscript(transcript);
  if (!file) return null;
  const lines = readPart(file, 512 * 1024, true).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"type":"assistant"')) continue;
    try {
      const entry = JSON.parse(lines[i]);
      const parts = entry?.message?.content;
      if (!Array.isArray(parts)) return null;
      const text = parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text as string);
      if (text.length) return text.join("\n");
    } catch {
      // A line cut off at the start of the piece read.
    }
  }
  return null;
}

// ---------- One session's counts ----------

export type SessionStats = {
  prompts: number;
  replies: number;
  toolCalls: number;
  tools: [string, number][];
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  models: string[];
  days: [string, number][];
  files: number;
};

export function sessionStats(project: string, session: string): SessionStats {
  if (!plainName(project) || !plainName(session)) throw new Error("not a session");
  const text = fs.readFileSync(path.join(projectsDir(), project, `${session}.jsonl`), "utf8");
  const stats: SessionStats = { prompts: 0, replies: 0, toolCalls: 0, tools: [], inputTokens: 0, outputTokens: 0, cacheTokens: 0, models: [], days: [], files: 0 };
  const tools = new Map<string, number>();
  const days = new Map<string, number>();
  const files = new Set<string>();
  for (const line of text.split("\n")) {
    // Most lines are bookkeeping, some of them huge: only messages are parsed.
    if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const message = entry?.message;
    const content = message?.content;
    let counted = false;
    if (entry?.type === "user") {
      // A typed message, not a tool's result coming back.
      const typed = typeof content === "string" || (Array.isArray(content) && content.some((p) => p?.type === "text"));
      if (typed && entry.isMeta !== true) stats.prompts++;
      counted = typed;
    } else if (entry?.type === "assistant") {
      stats.replies++;
      const usage = message?.usage ?? {};
      const n = (k: string) => (typeof usage[k] === "number" ? usage[k] : 0);
      stats.inputTokens += n("input_tokens");
      stats.outputTokens += n("output_tokens");
      stats.cacheTokens += n("cache_read_input_tokens") + n("cache_creation_input_tokens");
      const model = message?.model;
      if (typeof model === "string" && !model.startsWith("<") && !stats.models.includes(model)) stats.models.push(model);
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type !== "tool_use") continue;
        stats.toolCalls++;
        const name = typeof part.name === "string" ? part.name : "?";
        tools.set(name, (tools.get(name) ?? 0) + 1);
        if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name) && typeof part.input?.file_path === "string") files.add(part.input.file_path);
      }
      counted = true;
    }
    if (counted && typeof entry.timestamp === "string") {
      const day = entry.timestamp.slice(0, 10);
      days.set(day, (days.get(day) ?? 0) + 1);
    }
  }
  stats.tools = [...tools].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  stats.days = [...days].sort((a, b) => a[0].localeCompare(b[0]));
  stats.files = files.size;
  return stats;
}

// ---------- The model ----------

/** The model a session's replies came from most recently (see last_model in lib.rs). Read-only. */
export function sessionModel(project: string, session: string): string | null {
  if (!plainName(project) || !sessionName(session)) throw new Error("not a session");
  const text = readPart(path.join(projectsDir(), project, `${session}.jsonl`), 512 * 1024, true);
  let end = text.length;
  for (;;) {
    const at = text.lastIndexOf('"model":"', end - 1);
    if (at < 0) return null;
    const model = stringField(text.slice(at), "model", false);
    if (model && !model.startsWith("<")) return model;
    end = at;
  }
}

// ---------- The village seed ----------

/**
 * The seed that keeps a project's village the same on every visit, kept in
 * `<project>/.tiny-claude-town/village.json` (shared with the Mac app). With
 * `create`, a missing one is made, with a `.gitignore` that keeps it out of git.
 */
export function villageSeed(project: string, create: boolean): number | null {
  const dir = path.join(projectFolder(project), ".tiny-claude-town");
  const file = path.join(dir, "village.json");
  try {
    const seed = JSON.parse(fs.readFileSync(file, "utf8"))?.seed;
    if (typeof seed === "number" && seed > 0) return seed >>> 0;
  } catch {
    // None yet.
  }
  if (!create) return null;
  const seed = randomInt(1, 2 ** 32 - 1);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "# Local to this computer: the village layout for Tiny Claude Town.\n*\n");
  fs.writeFileSync(file, JSON.stringify({ seed }, null, 2) + "\n");
  return seed;
}

// ---------- "Last time…" ----------

const oneLine = (text: string, max: number) => {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  return [...line].length > max ? `${truncate(line, max - 1)}…` : line;
};

const isTestCommand = (command: string) => {
  const c = command.trimStart();
  return !c.startsWith("git ") && ["test", "jest", "vitest", "pytest", "rspec", "mocha", "phpunit"].some((w) => c.includes(w));
};

const reportsFailure = (text: string) =>
  text.includes("FAILED") || text.includes("FAIL ") || text.includes("Tests failed") || /(?:^|\D)0*[1-9]\d* failed/.test(text);

function commitMessage(command: string): string | null {
  if (!command.includes("git commit")) return null;
  const here = command.indexOf("<<");
  if (here >= 0) {
    const body = command.slice(here).split("\n").slice(1);
    const first = body.map((l) => l.trim()).find((l) => l);
    return first ? oneLine(first, 90) : null;
  }
  const at = command.indexOf("-m ");
  if (at < 0) return null;
  const rest = command.slice(at + 3).trimStart();
  const quote = rest[0];
  if (quote !== '"' && quote !== "'") return null;
  const body = rest.slice(1);
  const end = body.indexOf(quote);
  const message = oneLine(end < 0 ? body : body.slice(0, end), 90);
  return message || null;
}

function todoFile(folder: string): [string, number, string] | null {
  for (const name of ["TODO.md", "todo.md", "TODO.txt", "TODO"]) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(folder, name), "utf8");
    } catch {
      continue;
    }
    const open = text
      .split("\n")
      .map((l) => l.trimStart())
      .filter((l) => l.startsWith("- [ ]") || l.startsWith("* [ ]"))
      .map((l) => l.slice(5).trim());
    if (open.length) return [name, open.length, oneLine(open[0], 100)];
  }
  return null;
}

function uncommitted(folder: string): number | null {
  const out = spawnSync("git", ["status", "--porcelain"], { cwd: folder, encoding: "utf8", timeout: 5000 });
  if (out.status !== 0) return null;
  return out.stdout.split("\n").filter((l) => l.trim()).length;
}

const contentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (p?.type === "text" ? (p.text ?? "") : p?.type === "tool_result" ? contentText(p.content) : null))
    .filter((t): t is string => t !== null)
    .join("\n");
};

export type Recap = {
  session: string;
  title: string;
  branch: string;
  lastActive: number;
  prompts: number;
  firstPrompt: string;
  lastPrompt: string;
  lastReply: string;
  files: string[];
  filesTotal: number;
  commits: string[];
  todos: string[];
  tests: { command: string; failed: boolean } | null;
  asked: boolean;
  uncommitted: number | null;
  todoFile: [string, number, string] | null;
  next: string;
  earlier: { id: string; title: string; lastActive: number }[];
};

function recapOf(transcript: string, folder: string): Recap {
  const r: Recap = {
    session: "", title: "", branch: "", lastActive: 0, prompts: 0, firstPrompt: "", lastPrompt: "", lastReply: "",
    files: [], filesTotal: 0, commits: [], todos: [], tests: null, asked: false, uncommitted: null, todoFile: null, next: "", earlier: [],
  };
  const calls = new Map<string, [string, string]>();
  let files: string[] = [];
  const tasks: [string, string][] = [];
  let todoList: [string, string][] | null = null;
  for (const line of readPart(transcript, 6 * 1024 * 1024, true).split("\n")) {
    if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if (typeof entry.gitBranch === "string") r.branch = entry.gitBranch;
    if (entry.type === "user") {
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type !== "tool_result") continue;
        const call = calls.get(part.tool_use_id ?? "");
        if (!call) continue;
        calls.delete(part.tool_use_id);
        const [name, command] = call;
        const error = part.is_error === true;
        if (name === "Bash" && isTestCommand(command)) r.tests = { command: oneLine(command, 80), failed: error || reportsFailure(contentText(part.content)) };
        if (name === "Bash" && !error) {
          const message = commitMessage(command);
          if (message) r.commits.push(message);
        }
      }
      if (entry.isMeta === true) continue;
      const typed = (
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join(" ")
            : ""
      ).trim();
      // Slash commands, command output and reminders are not prompts.
      if (!typed || typed.startsWith("<") || typed.startsWith("Caveat:")) continue;
      r.prompts++;
      if (!r.firstPrompt) r.firstPrompt = oneLine(typed, 160);
      r.lastPrompt = oneLine(typed, 160);
    } else if (entry.type === "assistant") {
      const text = contentText(content).trim();
      if (text) r.lastReply = truncate(text, 600);
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type !== "tool_use") continue;
        const name: string = typeof part.name === "string" ? part.name : "";
        const input = part.input ?? {};
        const field = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
        if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) {
          const f = field("file_path") || field("notebook_path");
          if (f) files = [...files.filter((x) => x !== f), f];
        } else if (name === "TodoWrite" && Array.isArray(input.todos)) {
          todoList = input.todos.map((t: any) => [String(t?.content ?? ""), String(t?.status ?? "")]);
        } else if (name === "TaskCreate") {
          tasks.push([field("subject") || field("description"), "pending"]);
        } else if (name === "TaskUpdate") {
          const n = parseInt(String(input.taskId ?? "").replace(/"/g, ""), 10);
          const task = Number.isFinite(n) && n >= 1 ? tasks[n - 1] : undefined;
          if (task && field("status")) task[1] = field("status");
        }
        if (typeof part.id === "string") calls.set(part.id, [name, field("command")]);
      }
    }
  }
  const open = ([subject, status]: [string, string]) => (!["completed", "deleted"].includes(status) && subject ? oneLine(subject, 100) : null);
  r.todos = [...(todoList ?? []), ...tasks].map(open).filter((t): t is string => !!t).slice(0, 6);
  r.filesTotal = files.length;
  r.files = files
    .slice()
    .reverse()
    .slice(0, 8)
    .map((f) => (f.startsWith(folder + path.sep) ? path.relative(folder, f) : f));
  r.commits = r.commits.slice(-5);
  r.asked = r.lastReply.trimEnd().endsWith("?");
  r.uncommitted = uncommitted(folder);
  r.todoFile = todoFile(folder);
  r.next = nextStep(r);
  return r;
}

function nextStep(r: Recap): string {
  if (r.tests?.failed) return `Get the tests passing again: ${r.tests.command}`;
  if (r.todos[0]) return `Finish what was left on Claude's list: ${r.todos[0]}`;
  if (r.asked) return "Answer Claude's last question: it was waiting on you.";
  if (r.uncommitted === 1) return "Review and commit the 1 uncommitted change.";
  if (r.uncommitted && r.uncommitted > 1) return `Review and commit the ${r.uncommitted} uncommitted changes.`;
  if (r.todoFile) return `Next in ${r.todoFile[0]}: ${r.todoFile[2]}`;
  if (r.lastPrompt) return `Carry on from: "${r.lastPrompt}"`;
  return "Start a new session.";
}

export function projectRecap(project: string): Recap {
  const folder = projectFolder(project);
  const files = transcripts(path.join(projectsDir(), project)).sort((a, b) => b.modified - a.modified);
  if (!files[0]) throw new Error("no sessions");
  const recap = recapOf(files[0].file, folder);
  recap.session = path.basename(files[0].file, ".jsonl");
  recap.title = transcriptTitle(files[0].file) ?? "";
  recap.lastActive = files[0].modified;
  recap.earlier = files.slice(1, 4).map((f) => ({
    id: path.basename(f.file, ".jsonl"),
    title: transcriptTitle(f.file) ?? "Untitled session",
    lastActive: f.modified,
  }));
  return recap;
}
