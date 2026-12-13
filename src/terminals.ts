// The right panel: real `claude` terminals, one tab per session. What each
// one is doing (found out through Claude Code's hooks) decides what that
// session's villager does in the village:
//   open, not running  -> strolls and socialises like everyone else
//   running            -> works at their establishment, with their agents
//   done               -> a short cheer, then back to the market
// A running session about a bug fights a pest; one about an upgrade builds.

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { startPost, type HookEvent } from "./notify.ts";
import { markSession } from "./panel.ts";
import type { Scene, Task } from "./scene.ts";
import { IN_APP, projectName, type Project, type Villager } from "./sessions.ts";

type ClaudeEvent = HookEvent;

type State = "starting" | "open" | "running" | "waiting" | "done" | "ended";

type Tab = {
  id: number; // the backend's id for this terminal; 0 until it has started
  project: Project;
  session: string | null; // the session running in it, once known; null for a shell with no claude
  resumed: boolean; // opened from a villager, to resume their session
  title: string;
  task: Task;
  state: State;
  term: Terminal;
  fit: FitAddon;
  pane: HTMLElement;
  button: HTMLElement;
  doneTimer: number;
};

const STATE_NOTE: Record<State, string> = {
  starting: "Starting…",
  open: "Open, waiting for you",
  running: "Running",
  waiting: "Needs your OK",
  done: "Done",
  ended: "Ended",
};

const BUG_WORDS =
  /\b(bugs?|fix(es|ed|ing)?|errors?|crash\w*|broken|breaks?|fail\w*|issues?|debug\w*|regression|exception|flaky|hotfix|defect|wrong|not working|doesn'?t work)\b/i;
const UPGRADE_WORDS =
  /\b(upgrad\w*|enhanc\w*|improv\w*|optimi[sz]\w*|refactor\w*|migrat\w*|performance|faster|speed ?up|redesign\w*|moderni[sz]\w*|clean ?up|polish\w*|rework\w*|rebuild\w*|revamp\w*|tidy\w*|bump)\b/i;

/** What a piece of text (a prompt, a session title) says the work is about. */
export function taskOf(text: string): Task {
  if (BUG_WORDS.test(text)) return "bug";
  if (UPGRADE_WORDS.test(text)) return "upgrade";
  return "normal";
}

function decode(b64: string): Uint8Array {
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** How many terminals a project has open, and how many of those are running. */
export type LiveCount = { open: number; running: number };

export function startTerminals(host: HTMLElement, scene: Scene, showPanel: (open: boolean) => void) {
  // A reloaded window starts with no tabs, so nothing may be left running from before.
  if (IN_APP) void invoke("pty_kill_all");
  const tabs: Tab[] = [];
  let onChange: () => void = () => {};
  let current: Tab | null = null;
  let project: Project | null = null; // the village on show
  let villagers: Villager[] = [];

  const head = el("div", "term-head");
  const strip = el("div", "term-tabs");
  const fresh = el("button", "term-new", "+ Shell");
  fresh.title = "Open a plain shell in this project's folder. Nothing is started for you: run claude, git or anything else yourself.";
  const hide = el("button", "term-hide", "›");
  hide.id = "panel-right-hide";
  hide.title = "Hide this panel";
  head.append(strip, fresh, hide);
  const body = el("div", "term-body");
  const empty = el("p", "term-empty");
  body.append(empty);
  host.append(head, body);

  /** The villager a tab speaks for, if its session is in the village on show. */
  const ownerOf = (tab: Tab) =>
    project && tab.project.id === project.id && tab.session ? villagers.findIndex((v) => v.session?.id === tab.session) : -1;

  /** Pass a tab's state on to its villager and its card. */
  const apply = (tab: Tab) => {
    tab.button.dataset.state = tab.state;
    tab.button.title = `${tab.title}\n${projectName(tab.project)} · ${STATE_NOTE[tab.state]}`;
    onChange();
    const owner = ownerOf(tab);
    if (owner < 0) return;
    const running = tab.state === "running" || tab.state === "waiting";
    villagers[owner].state = running ? "working" : "idle";
    villagers[owner].live = tab.state === "ended" ? null : running ? "running" : "open";
    scene.setSession(owner, running ? "running" : tab.state === "done" ? "done" : "idle", tab.task);
    markSession(owner, tab.state === "ended" ? null : running ? "running" : "open");
  };

  const setState = (tab: Tab, state: State, task?: Task) => {
    if (tab.state === "ended") return;
    window.clearTimeout(tab.doneTimer);
    tab.state = state;
    if (task) tab.task = task;
    apply(tab);
    // "Done" is a moment, not a place to stay.
    if (state === "done") tab.doneTimer = window.setTimeout(() => setState(tab, "open"), 4000);
  };

  const refit = () => {
    if (!current || !current.pane.clientWidth) return;
    current.fit.fit();
  };

  /** Only the terminals of the village on show are listed; the others keep running unseen. */
  const here = () => tabs.filter((t) => project && t.project.id === project.id);
  const lastShown = new Map<string, Tab>(); // the tab each project was left on

  const show = (tab: Tab | null) => {
    current = tab;
    if (tab) lastShown.set(tab.project.id, tab);
    const mine = here();
    for (const t of tabs) {
      t.pane.hidden = t !== tab;
      t.button.hidden = !mine.includes(t);
      t.button.classList.toggle("on", t === tab);
    }
    empty.hidden = mine.length > 0;
    if (tab) {
      refit();
      tab.term.focus();
    }
  };

  const close = (tab: Tab) => {
    window.clearTimeout(tab.doneTimer);
    post?.gone(tab.id);
    if (tab.id && tab.state !== "ended") void invoke("pty_kill", { id: tab.id });
    tab.state = "ended";
    apply(tab);
    tab.term.dispose();
    tab.pane.remove();
    tab.button.remove();
    const at = tabs.indexOf(tab);
    tabs.splice(at, 1);
    if (lastShown.get(tab.project.id) === tab) lastShown.delete(tab.project.id);
    const mine = here();
    if (current === tab) show(mine[Math.min(at, mine.length - 1)] ?? null);
    onChange();
    // With no session of this village left there is nothing to show: the village takes the room back.
    if (!mine.length) showPanel(false);
  };

  /** Without the app there is no real terminal: a stand-in that the keys r, b, u, d and q drive. */
  const preview = (tab: Tab) => {
    tab.term.writeln("Preview only: the real terminal runs in the app window.");
    tab.term.writeln("");
    tab.term.writeln("Keys:  r  run (from the session's title)   b  run a bug fix");
    tab.term.writeln("       u  run an upgrade   n  run something ordinary");
    tab.term.writeln("       d  done             q  end the session");
    setState(tab, "open");
    tab.term.onData((key) => {
      const say = (text: string) => tab.term.writeln(`> ${text}`);
      if (key === "r") (say("running"), setState(tab, "running", taskOf(tab.title)));
      else if (key === "b") (say("running: fix the crash"), setState(tab, "running", "bug"));
      else if (key === "u") (say("running: upgrade it"), setState(tab, "running", "upgrade"));
      else if (key === "n") (say("running: write the docs"), setState(tab, "running", "normal"));
      else if (key === "d") (say("done"), setState(tab, "done"));
      else if (key === "q") (say("ended"), setState(tab, "ended"));
    });
  };

  const open = async (forProject: Project, session: string | null, title: string) => {
    const already = tabs.find((t) => session && t.session === session && t.project.id === forProject.id && t.state !== "ended");
    if (already) return show(already);

    const term = new Terminal({
      // A plain, readable terminal face: no pixel font here.
      fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, monospace',
      fontSize: 12,
      cursorBlink: true,
      macOptionIsMeta: true,
      scrollback: 3000,
      theme: { background: "#16141f", foreground: "#e8e3f5", cursor: "#e8845c", selectionBackground: "#4a4366" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const pane = el("div", "term-pane");
    body.append(pane);
    const button = el("div", "term-tab");
    const shut = el("button", "term-close", "×");
    shut.title = "Close this terminal (its Claude is stopped; the session can be resumed later)";
    button.append(el("span", "term-dot"), el("span", "term-name", title), shut);
    strip.append(button);
    const tab: Tab = { id: 0, project: forProject, session, resumed: !!session, title, task: taskOf(title), state: "starting", term, fit, pane, button, doneTimer: 0 };
    button.addEventListener("click", () => show(tab));
    shut.addEventListener("click", (e) => {
      e.stopPropagation();
      close(tab);
    });
    tabs.push(tab);
    showPanel(true);
    term.open(pane);
    show(tab);
    apply(tab);

    if (!IN_APP) return preview(tab);
    term.onData((data) => {
      if (tab.id && tab.state !== "ended") void invoke("pty_write", { id: tab.id, data });
    });
    term.onResize(({ cols, rows }) => {
      if (tab.id && tab.state !== "ended") void invoke("pty_resize", { id: tab.id, cols, rows });
    });
    try {
      tab.id = await invoke<number>("pty_spawn", { project: forProject.id, session, cols: term.cols, rows: term.rows });
      setState(tab, "open");
    } catch (err) {
      term.writeln(`Could not start Claude: ${err}`);
      setState(tab, "ended");
    }
  };

  const onEvent = (e: ClaudeEvent) => {
    const tab = tabs.find((t) => t.id === e.term);
    if (!tab) return;
    // A claude started by hand in a shell says which session it is; if that
    // session has a villager here, the villager follows it.
    if (e.session && tab.session !== e.session) {
      const was = ownerOf(tab);
      tab.session = e.session;
      if (was >= 0 && ownerOf(tab) !== was) {
        scene.setSession(was, "idle");
        markSession(was, null);
        villagers[was].live = null;
      }
    }
    switch (e.event) {
      case "UserPromptSubmit": {
        // What was just asked says what the work is; failing that, the session's title does.
        const asked = taskOf(e.prompt ?? "");
        return setState(tab, "running", asked !== "normal" ? asked : taskOf(tab.title));
      }
      case "PreToolUse":
        return setState(tab, "running");
      case "PostToolUse":
        // Only carries on a run already under way; it never starts one (a late
        // event after "Stop" must not send the villager back to work).
        if (tab.state === "waiting") setState(tab, "running");
        return;
      case "Notification":
        if (/permission|approv/i.test(e.message ?? "")) return setState(tab, "waiting");
        if (/waiting for your input/i.test(e.message ?? "") && tab.state === "running") return setState(tab, "done");
        return;
      case "PermissionRequest":
        return setState(tab, "waiting");
      case "Stop":
        return setState(tab, "done");
      case "SessionStart":
        return setState(tab, "open");
      case "SessionEnd":
        // Back at the shell prompt (or the resumed claude has quit).
        setState(tab, "open");
        if (!tab.resumed) {
          const owner = ownerOf(tab);
          if (owner >= 0) {
            markSession(owner, null);
            villagers[owner].live = null;
          }
          tab.session = null;
        }
        return;
    }
  };

  /** Who a tab speaks for, for the notifier: its villager when the village on show has one. */
  const whoOf = (tab: Tab) => {
    const owner = ownerOf(tab);
    const v = owner >= 0 ? villagers[owner] : null;
    return { name: v?.name ?? tab.title, place: projectName(tab.project), look: v?.look ?? tab.session ?? `term:${tab.id}` };
  };

  // The notifier: "Open" on a card brings its terminal into view (when its
  // village is the one on show; otherwise the town just comes to the front).
  const post = IN_APP
    ? startPost((term) => {
        const tab = tabs.find((t) => t.id === term);
        if (!tab || !project || tab.project.id !== project.id) return;
        showPanel(true);
        show(tab);
      })
    : null;

  if (IN_APP) {
    void listen<{ id: number; data: string }>("pty-data", ({ payload }) => {
      tabs.find((t) => t.id === payload.id)?.term.write(decode(payload.data));
    });
    void listen<{ id: number; code: number | null }>("pty-exit", ({ payload }) => {
      const tab = tabs.find((t) => t.id === payload.id);
      if (!tab) return;
      tab.term.writeln("\r\n\x1b[2m[session ended: close this tab, or open the session again]\x1b[0m");
      setState(tab, "ended");
      post?.gone(tab.id);
    });
    void listen<ClaudeEvent>("claude-event", ({ payload }) => {
      onEvent(payload);
      const tab = tabs.find((t) => t.id === payload.term);
      if (tab) post?.event(payload, whoOf(tab));
      // Not one of ours: a waiting hook is let go at once, so its terminal's prompt decides.
      else if (payload.ask !== undefined) void invoke("hook_reply", { id: payload.ask, answer: { kind: "pass" } });
    });
  }

  fresh.addEventListener("click", () => {
    if (project) void open(project, null, "Shell");
  });

  let queued = false;
  new ResizeObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      refit();
    });
  }).observe(body);

  const note = () => {
    fresh.disabled = !project;
    empty.textContent = project
      ? "No terminal is open. Pick a villager and press Terminal to open their session here, or open a plain shell with + Shell."
      : "Choose a project, then pick a villager and press Terminal to open their session here.";
  };
  note();

  return {
    /** A village is on show: its open sessions take up their state again. */
    setVillage(p: Project | null, list: Villager[]) {
      project = p;
      villagers = list;
      note();
      for (const tab of tabs) apply(tab);
      // This village's own terminals come back into view, on the tab it was
      // left on; with none, the panel folds away.
      const mine = here();
      const back = p ? lastShown.get(p.id) : undefined;
      show(back && mine.includes(back) ? back : (mine[0] ?? null));
      showPanel(mine.length > 0);
    },
    /** Open the session of the villager at this place in the list. */
    openSession(index: number) {
      const v = villagers[index];
      if (project && v?.session) void open(project, v.session.id, v.session.title || "Untitled session");
    },
    refit,
    /** Terminals open and running, by project id. They keep going whichever village is on show. */
    counts() {
      const by = new Map<string, LiveCount>();
      for (const tab of tabs) {
        if (tab.state === "ended") continue;
        const c = by.get(tab.project.id) ?? { open: 0, running: 0 };
        c.open++;
        if (tab.state === "running" || tab.state === "waiting") c.running++;
        by.set(tab.project.id, c);
      }
      return by;
    },
    /** Called whenever a terminal opens, closes or changes state. */
    set onChange(fn: () => void) {
      onChange = fn;
    },
  };
}
