// Claude Code's hooks report to the town through a Unix socket, as in the
// Mac app (see `start_hook_listener` in src-tauri/src/lib.rs): each hook pipes
// its JSON payload into the socket with `nc`, wrapped with the number of the
// terminal it came from. A permission request is held open until the town
// answers it (or lets the terminal's own prompt decide).

import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { lastReply, sessionName, transcriptTitle, truncate } from "./data";
import { notesContext } from "./notes";

/** How long a permission hook waits for an answer. The terminal asks the same question all along. */
const ASK_WAIT_MS = 30 * 60 * 1000;

const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SubagentStop", "SessionEnd"];

/** The hook for `PermissionRequest` (and `SessionStart`): the same pipe, marked `wait`, printing what comes back. */
const ASK_COMMAND =
  "{ printf '{\"term\":%d,\"wait\":true,\"hook\":' \"${TINY_CLAUDE_TOWN_TERM:-0}\"; cat; printf '}'; } | nc -U \"$TINY_CLAUDE_TOWN_SOCK\" 2>/dev/null || true";
/** The hook for every other event. */
const HOOK_COMMAND =
  "{ printf '{\"term\":%d,\"hook\":' \"${TINY_CLAUDE_TOWN_TERM:-0}\"; cat; printf '}'; } | nc -U \"$TINY_CLAUDE_TOWN_SOCK\" 2>/dev/null || true";

function hookSettings() {
  const hook = { type: "command", command: HOOK_COMMAND, timeout: 5 };
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) {
    hooks[event] =
      event === "PreToolUse" || event === "PostToolUse"
        ? [{ matcher: "*", hooks: [hook] }]
        : event === "SessionStart"
          ? [{ hooks: [{ type: "command", command: ASK_COMMAND, timeout: 5 }] }]
          : [{ hooks: [hook] }];
  }
  hooks.PermissionRequest = [{ matcher: "*", hooks: [{ type: "command", command: ASK_COMMAND, timeout: ASK_WAIT_MS / 1000 + 10 }] }];
  return { hooks };
}

type Json = any;

/** Keep only the small fields the village needs. */
function slim(wrapped: Json) {
  const v = wrapped?.hook ?? wrapped;
  const text = (k: string) => (typeof v?.[k] === "string" ? truncate(v[k], 300) : null);
  const input: Record<string, string> = {};
  const ti = v?.tool_input;
  if (ti && typeof ti === "object") {
    for (const k of ["file_path", "notebook_path", "command", "pattern", "path", "url", "query", "description"]) {
      if (typeof ti[k] === "string") input[k] = truncate(ti[k], 200);
    }
  }
  return {
    term: typeof wrapped?.term === "number" ? wrapped.term : 0,
    session: text("session_id"),
    event: text("hook_event_name"),
    tool: text("tool_name"),
    input,
    message: text("message"),
    prompt: text("prompt"),
    kind: text("notification_type"),
    model: text("model"),
  } as Record<string, Json>;
}

/** What "Always allow" would add, in a few words. */
function suggestionSummary(suggestions: Json): string {
  const parts: string[] = [];
  for (const s of Array.isArray(suggestions) ? suggestions : []) {
    if (s?.type === "addRules") {
      for (const rule of Array.isArray(s.rules) ? s.rules : []) {
        const t = rule?.ruleContent ?? rule?.toolName;
        if (typeof t === "string") parts.push(t);
      }
    } else if (s?.type === "setMode") {
      if (s.mode === "acceptEdits") parts.push("all edits this session");
    } else if (s?.type === "addDirectories") {
      for (const d of Array.isArray(s.directories) ? s.directories : []) {
        if (typeof d === "string") parts.push(`the folder ${d.replace(/\/+$/, "").split("/").pop()}`);
      }
    } else if (typeof s?.type === "string") parts.push(s.type);
  }
  return truncate(parts.join("; "), 120);
}

/** What the town's notifier needs on top of `slim`. */
function forNotifier(wrapped: Json, ask: number | null) {
  const v = wrapped?.hook ?? wrapped;
  const out = slim(wrapped);
  const event = v?.hook_event_name ?? "";
  if (event === "Stop") {
    const last = typeof v.last_assistant_message === "string" ? v.last_assistant_message : typeof v.transcript_path === "string" ? lastReply(v.transcript_path) : null;
    out.last = last ? truncate(last.trim(), 700) : null;
  }
  if (["Stop", "Notification", "PermissionRequest"].includes(event) && typeof v?.transcript_path === "string") {
    out.title = transcriptTitle(v.transcript_path);
  }
  if (ask !== null) {
    out.ask = ask;
    out.expires = Date.now() + ASK_WAIT_MS;
    out.always = suggestionSummary(v?.permission_suggestions);
    const input = v?.tool_input;
    if (Array.isArray(input?.questions)) out.questions = input.questions;
    for (const k of ["old_string", "new_string", "content", "plan"]) {
      if (typeof input?.[k] === "string") out.input[k] = truncate(input[k], 6000);
    }
  }
  return out;
}

/** The hook's answer for a reply from the town, or null to let the terminal decide. */
function decisionFor(hook: Json, answer: Json): string | null {
  let decision: Json;
  switch (answer?.kind) {
    case "allow":
      decision = { behavior: "allow" };
      break;
    case "always": {
      const rules = hook?.permission_suggestions;
      decision = Array.isArray(rules) && rules.length ? { behavior: "allow", updatedPermissions: rules } : { behavior: "allow" };
      break;
    }
    case "deny": {
      const note = typeof answer.note === "string" ? answer.note.trim() : "";
      decision = {
        behavior: "deny",
        message: note ? `The user said no to this and wrote: ${truncate(note, 2000)}` : "The user said no to this from Tiny Claude Town.",
      };
      break;
    }
    case "answers": {
      const questions = hook?.tool_input?.questions;
      const given = answer.answers;
      if (!Array.isArray(questions) || !given || typeof given !== "object") return null;
      const answers: Record<string, string> = {};
      for (const q of questions) {
        const a = typeof q?.question === "string" ? given[q.question] : undefined;
        if (typeof a === "string" && a.trim()) answers[q.question] = truncate(a, 2000);
      }
      if (!Object.keys(answers).length) return null;
      decision = { behavior: "allow", updatedInput: { questions, answers } };
      break;
    }
    default:
      return null;
  }
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
}

export type HookHub = {
  /** The socket and the hook settings file, for terminals' environment. */
  sock: string;
  settings: string;
  reply(ask: number, answer: Json): void;
  releaseAll(): void;
  dispose(): void;
};

/**
 * Open the socket. Each event goes to `emit` as "claude-event" (or
 * "ask-expired"); `before` runs first, so a terminal the town did not open can
 * be taken in before its first event arrives.
 */
export function startHooks(
  emit: (event: string, payload: unknown) => void,
  before: (term: number, session: string | null) => Promise<void>,
  onSession: (term: number, session: string | null, ended: boolean) => void,
): HookHub {
  const base = path.join(os.tmpdir(), `tiny-claude-town-vscode-${process.pid}`);
  const sock = `${base}.sock`;
  const settings = `${base}.json`;
  fs.writeFileSync(settings, JSON.stringify(hookSettings()));
  try {
    fs.rmSync(sock, { force: true });
  } catch {
    // Not there.
  }
  const asks = new Map<number, { hook: Json; answer: (text: string | null) => void }>();
  let nextAsk = 1;

  // Half-open: `nc` may close its sending side once the payload is sent, and
  // a held permission request still has to write its answer back after that.
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    let text = "";
    let done = false;
    socket.setEncoding("utf8");
    const timer = setTimeout(() => socket.destroy(), 2000);
    socket.on("error", () => {});
    socket.on("data", (chunk: string) => {
      if (done) return;
      text += chunk;
      let v: Json;
      try {
        v = JSON.parse(text);
      } catch {
        return; // not all of it yet
      }
      done = true;
      clearTimeout(timer);
      void handle(v, socket);
    });
  });

  const handle = async (v: Json, socket: net.Socket) => {
    const event: string = v?.hook?.hook_event_name ?? "";
    const wait = v?.wait === true;
    const term = typeof v?.term === "number" ? v.term : 0;
    const id: string | null = typeof v?.hook?.session_id === "string" && sessionName(v.hook.session_id) ? v.hook.session_id : null;
    await before(term, id);
    onSession(term, id, event === "SessionEnd");
    if (wait && event === "SessionStart") {
      emit("claude-event", forNotifier(v, null));
      const context = id && notesContext(id);
      if (context) socket.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
      socket.end();
      return;
    }
    if (!(wait && event === "PermissionRequest")) {
      emit("claude-event", forNotifier(v, null));
      socket.end();
      return;
    }
    // Hold the hook open until the town answers, or gives up.
    const ask = nextAsk++;
    const timeout = setTimeout(() => {
      emit("ask-expired", { ask });
      settle(null);
    }, ASK_WAIT_MS);
    const settle = (answer: string | null) => {
      clearTimeout(timeout);
      asks.delete(ask);
      if (answer) socket.write(answer);
      socket.end();
    };
    asks.set(ask, { hook: v.hook ?? null, answer: settle });
    socket.on("close", () => {
      // The hook gave up (Claude was answered in the terminal): the card goes.
      if (asks.has(ask)) {
        asks.delete(ask);
        clearTimeout(timeout);
        emit("ask-expired", { ask });
      }
    });
    emit("claude-event", forNotifier(v, ask));
  };

  server.on("error", (e) => console.error(`tiny-claude-town: hook socket: ${e}`));
  server.listen(sock);

  return {
    sock,
    settings,
    reply(ask, answer) {
      const waiting = asks.get(ask);
      if (waiting) waiting.answer(decisionFor(waiting.hook, answer));
    },
    releaseAll() {
      for (const a of [...asks.values()]) a.answer(null);
    },
    dispose() {
      for (const a of [...asks.values()]) a.answer(null);
      server.close();
      for (const f of [sock, settings]) fs.rmSync(f, { force: true });
    },
  };
}
