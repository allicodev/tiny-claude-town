// The right panel: real `claude` terminals, one tab per session. What each
// one is doing (found out through Claude Code's hooks) decides what that
// session's villager does in the village:
//   open, not running  -> strolls and socialises like everyone else
//   running            -> works at their establishment, with their agents
//   done               -> a short cheer, then back to the market
// A running session about a bug fights a pest; one about an upgrade builds.

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke } from "./host.ts";
import { HOST, listen } from "./host.ts";
import { outsideWho, startPost, type Card, type HookEvent } from "./notify.ts";
import { markSession } from "./panel.ts";
import type { Scene, Task } from "./scene.ts";
import { IN_APP, listProjects, projectName, type Project, type Villager } from "./sessions.ts";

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
  /** The model the session in it uses, as Claude Code names it; null until known. */
  model: string | null;
  modelChip: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  pane: HTMLElement;
  button: HTMLElement;
  doneTimer: number;
  /** A terminal of VS Code's (see vsTerms), not drawn here. */
  external: boolean;
  /** Output already written, as the backend counts it (see pty_replay). */
  after: number;
  /** While a reattached terminal is being redrawn: output that arrived meanwhile. */
  pending: { data: string; end: number }[] | null;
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

/**
 * A model id put shortly: "claude-opus-5-5" -> "Opus 5.5",
 * "claude-sonnet-4-5-20250929" -> "Sonnet 4.5", "claude-3-5-haiku-20241022"
 * -> "Haiku 3.5". Anything else is shown as it is.
 */
export function modelName(id: string): string {
  const big = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  const wide = /\[1m\]$/i.test(id) ? " 1M" : "";
  const bare = id.replace(/\[1m\]$/i, "");
  let m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(bare);
  if (m) return `${big(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ""}${wide}`;
  m = /^claude-(\d{1,2})(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/.exec(bare);
  if (m) return `${big(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ""}${wide}`;
  return id;
}

/** What a piece of text (a prompt, a session title) says the work is about. */
export function taskOf(text: string): Task {
  if (BUG_WORDS.test(text)) return "bug";
  if (UPGRADE_WORDS.test(text)) return "upgrade";
  return "normal";
}

/** A web link in a terminal: opened in the browser, nothing else. */
const isWebLink = (url: string) => /^https?:\/\/[^\s]+$/i.test(url) && url.length < 4096;

/** Open a link from a terminal in the default browser. */
export function openLink(url: string) {
  if (!isWebLink(url)) return;
  if (IN_APP) void invoke("open_link", { url }).catch(() => {});
  else window.open(url, "_blank", "noopener");
}

const URL_RE = /https?:\/\/[^\s"'<>`]+/g;

/**
 * Make the web addresses a terminal prints clickable, also one that wraps
 * onto the next rows. Links Claude Code marks itself (OSC 8) are handled by
 * the terminal's linkHandler instead.
 */
export function linkAddresses(term: Terminal) {
  term.registerLinkProvider({
    provideLinks(y, callback) {
      const buf = term.buffer.active;
      // The whole logical line this row is part of.
      let first = y - 1;
      while (first > 0 && buf.getLine(first)?.isWrapped) first--;
      let last = y - 1;
      while (buf.getLine(last + 1)?.isWrapped) last++;
      let text = "";
      for (let row = first; row <= last; row++) text += buf.getLine(row)?.translateToString(row === last) ?? "";
      const cols = term.cols;
      const at = (i: number) => ({ x: (i % cols) + 1, y: first + Math.floor(i / cols) + 1 });
      const links = [];
      for (const m of text.matchAll(URL_RE)) {
        // Trailing punctuation belongs to the sentence, not the address.
        const url = m[0].replace(/[.,;:!?'")\]}>]+$/, "");
        const start = at(m.index ?? 0);
        const end = at((m.index ?? 0) + url.length - 1);
        if (end.y < y || start.y > y) continue;
        links.push({ range: { start, end }, text: url, decorations: { underline: true, pointerCursor: true }, activate: () => openLink(url) });
      }
      callback(links.length ? links : undefined);
    },
  });
}

/**
 * A picture pasted into a terminal (Cmd+V). A terminal can only carry text,
 * so Claude Code reads pictures from the clipboard itself when it gets
 * Ctrl+V: that is what is sent. A small preview shows what went in.
 */
export function pastePictures(pane: HTMLElement, send: (data: string) => void) {
  let shown: HTMLElement | null = null;
  pane.addEventListener(
    "paste",
    (e) => {
      const data = e.clipboardData;
      if (!data || data.getData("text/plain")) return;
      const item = [...data.items].find((i) => i.kind === "file" && i.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (!file) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      send("\x16");
      shown?.remove();
      const url = URL.createObjectURL(file);
      const card = el("div", "term-pasted");
      const img = el("img", "");
      img.src = url;
      img.alt = "The pasted picture";
      card.append(img, el("span", "", "Picture pasted"));
      pane.append(card);
      shown = card;
      window.setTimeout(() => {
        card.remove();
        URL.revokeObjectURL(url);
        if (shown === card) shown = null;
      }, 4000);
    },
    true,
  );
}

function decode(b64: string): Uint8Array {
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * In VS Code the town's terminals are its own, in the right-hand panel, as in
 * the Mac app, where the extension can run them (it says so: "term_mode").
 * Where it cannot, and for a `claude` started by hand in one of VS Code's
 * terminals, a tab stands for a terminal of VS Code's: the extension opens
 * it, and this side only keeps track of what it is doing. Such a tab holds a
 * stand-in for the terminal widget, which shows and sends nothing.
 */
let vsTerms = false;
const nothing = { dispose() {} };
const headless = () =>
  ({
    cols: 120,
    rows: 30,
    open() {},
    loadAddon() {},
    focus() {},
    write() {},
    writeln() {},
    dispose() {},
    onData: () => nothing,
    onResize: () => nothing,
    attachCustomKeyEventHandler() {},
  }) as unknown as Terminal;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** How many terminals a project has open, and how many of those are running. */
export type LiveCount = { open: number; running: number };

export function startTerminals(host: HTMLElement, scene: Scene, showPanel: (open: boolean) => void) {
  // A reloaded window (a hot reload in development, or the page crashing)
  // takes up the terminals still running in the backend again, below. The
  // cards it had are gone, so any hook still waiting on one is let go.
  if (IN_APP) void invoke("hook_release_all");
  // In VS Code: whether terminals open here or as VS Code's own (see vsTerms).
  const mode =
    HOST === "vscode"
      ? invoke<string>("term_mode")
          .catch(() => "vscode")
          .then((m) => {
            vsTerms = m !== "own";
            document.body.classList.toggle("vs-terms", vsTerms);
          })
      : Promise.resolve();
  const tabs: Tab[] = [];
  let onChange: () => void = () => {};
  /** Put another project's village on show (from the menu), for a notifier card. */
  let toProject: (p: Project) => Promise<void> = async () => {};
  /** Open a session's Notes tab (from a reminder card): project folder name and session id. */
  let toNotes: (project: string, session: string) => void = () => {};
  let cardsNow: readonly Card[] = [];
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

  /**
   * A villager whose session waits on you (an ask, or a waiting card in the
   * notifier) jumps under a "!" in the village until it is answered.
   */
  const alerts = () => {
    const on = new Set<number>();
    for (const tab of tabs) {
      const owner = ownerOf(tab);
      if (owner < 0 || tab.state === "ended") continue;
      const carded = cardsNow.some((c) => !c.outside && c.term === tab.id && (c.kind === "permission" || c.kind === "question" || c.kind === "waiting"));
      if (tab.state === "waiting" || carded) on.add(owner);
    }
    // A reminder from a session's notes is waiting on you too.
    villagers.forEach((v, i) => {
      if (v.session && cardsNow.some((c) => c.kind === "reminder" && c.note?.session === v.session!.id)) on.add(i);
    });
    villagers.forEach((v, i) => v.plan && scene.setAlert(i, on.has(i)));
  };

  /** Pass a tab's state on to its villager and its card. */
  const tip = (tab: Tab) =>
    (tab.button.title = `${tab.title}\n${projectName(tab.project)} · ${STATE_NOTE[tab.state]}${tab.model ? `\nModel: ${tab.model}` : ""}`);
  const apply = (tab: Tab) => {
    tab.button.dataset.state = tab.state;
    tip(tab);
    onChange();
    alerts();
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

  /**
   * Open a terminal: a new one (`claude` resuming `session`, or a plain shell),
   * or with `attach`, one still running in the backend from before a reload.
   */
  const open = async (forProject: Project, session: string | null, title: string, attach?: { id: number; resumed: boolean; external?: boolean }) => {
    const already = tabs.find((t) => session && t.session === session && t.project.id === forProject.id && t.state !== "ended");
    if (already && !attach) {
      if (already.external) void invoke("term_show", { id: already.id });
      return show(already);
    }

    const external = vsTerms || !!attach?.external;
    const term = external ? headless() : new Terminal({
      // A plain, readable terminal face: no pixel font here.
      fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, monospace',
      fontSize: 12,
      cursorBlink: true,
      macOptionIsMeta: true,
      scrollback: 3000,
      theme: { background: "#16141f", foreground: "#e8e3f5", cursor: "#e8845c", selectionBackground: "#4a4366" },
      // Links Claude Code marks itself (OSC 8): only web links, opened in the browser.
      linkHandler: { activate: (_e, uri) => openLink(uri) },
    });
    if (!external) linkAddresses(term);
    const fit = external ? ({ fit() {} } as unknown as FitAddon) : new FitAddon();
    term.loadAddon(fit);
    const pane = el("div", "term-pane");
    body.append(pane);
    if (external) {
      // Nothing to draw here: say where it is instead.
      const note = el("div", "term-external", `This session runs in VS Code's terminal "${title}", below.`);
      const go = el("button", "term-external-go", "Show that terminal");
      go.addEventListener("click", () => void invoke("term_show", { id: tab.id }));
      note.append(go);
      pane.append(note);
    }
    const button = el("div", "term-tab");
    const shut = el("button", "term-close", "×");
    shut.title = "Close this terminal (its Claude is stopped; the session can be resumed later)";
    // The model the session uses, once it is known (see showModel).
    const modelChip = el("span", "term-model");
    modelChip.hidden = true;
    button.append(el("span", "term-dot"), el("span", "term-name", title), modelChip, shut);
    strip.append(button);
    const tab: Tab = {
      id: attach?.id ?? 0,
      project: forProject,
      session,
      resumed: attach ? attach.resumed : !!session,
      title,
      task: taskOf(title),
      state: "starting",
      model: null,
      modelChip,
      term,
      fit,
      pane,
      button,
      doneTimer: 0,
      external,
      after: 0,
      pending: attach ? [] : null,
    };
    button.addEventListener("click", () => show(tab));
    shut.addEventListener("click", (e) => {
      e.stopPropagation();
      close(tab);
    });
    tabs.push(tab);
    term.open(pane);
    if (attach) {
      // Back from before a reload: shown when its village is.
      const mine = here().includes(tab);
      pane.hidden = true;
      button.hidden = !mine;
    } else {
      showPanel(true);
      show(tab);
    }
    apply(tab);

    if (!IN_APP) return preview(tab);
    const write = (data: string) => {
      if (tab.id && tab.state !== "ended") void invoke("pty_write", { id: tab.id, data });
    };
    term.onData(write);
    pastePictures(pane, write);
    // Keys the terminal widget would otherwise send like their plain versions.
    term.attachCustomKeyEventHandler((e) => {
      const only = (mod: "shiftKey" | "metaKey") => e[mod] && !["shiftKey", "metaKey", "ctrlKey", "altKey"].some((m) => m !== mod && e[m as keyof KeyboardEvent]);
      // Shift+Enter: a new line, not a submit. Claude Code (and zsh) take
      // Esc then Return as "new line", the same as Option+Enter.
      const newLine = e.key === "Enter" && only("shiftKey");
      // Cmd+Backspace: erase the whole line being typed (Ctrl+U), as other Mac terminals do.
      const eraseLine = e.key === "Backspace" && only("metaKey");
      if (!newLine && !eraseLine) return true;
      if (e.type === "keydown") write(newLine ? "\x1b\r" : "\x15");
      e.preventDefault();
      return false;
    });
    term.onResize(({ cols, rows }) => {
      if (tab.id && tab.state !== "ended") void invoke("pty_resize", { id: tab.id, cols, rows });
    });
    if (attach) {
      // Redraw what it showed, then what came in meanwhile.
      try {
        const replay = await invoke<{ data: string; end: number }>("pty_replay", { id: tab.id });
        term.write(decode(replay.data));
        tab.after = replay.end;
      } catch {
        // Gone in the meantime: its exit event closes the tab.
      }
      for (const p of tab.pending ?? []) if (p.end > tab.after) term.write(decode(p.data)), (tab.after = p.end);
      tab.pending = null;
      setState(tab, "open");
      lookUpModel(tab);
      return;
    }
    try {
      tab.id = await invoke<number>("pty_spawn", { project: forProject.id, session, title, cols: term.cols, rows: term.rows });
      setState(tab, "open");
      // A resumed session already has replies, so its model is known straight away.
      lookUpModel(tab);
    } catch (err) {
      term.writeln(`Could not start Claude: ${err}`);
      setState(tab, "ended");
    }
  };

  /** Take up the terminals still running in the backend (after a reload). */
  const reattach = async () => {
    const running = await invoke<{ id: number; project: string; session: string | null; resumed: boolean; title: string; external?: boolean }[]>("pty_list").catch(() => []);
    if (!running.length) return;
    const projects = await listProjects().catch(() => [] as Project[]);
    for (const t of running) {
      const p = projects.find((x) => x.id === t.project);
      if (!p) {
        // Its project can no longer be listed: nothing to show it under.
        void invoke("pty_kill", { id: t.id });
        continue;
      }
      await open(p, t.session, t.title || "Shell", { id: t.id, resumed: t.resumed, external: t.external });
    }
    // The village on show (if any) takes its terminals back into view.
    if (project) {
      const mine = here();
      show(mine[0] ?? null);
      showPanel(mine.length > 0);
    }
  };

  /** Show the model on the tab (and in its tooltip), or nothing when it is not known. */
  const showModel = (tab: Tab, model: string | null) => {
    tab.model = model;
    tab.modelChip.hidden = !model;
    tab.modelChip.textContent = model ? modelName(model) : "";
    tab.modelChip.title = model ? `Model: ${model}` : "";
    tip(tab);
  };
  /**
   * Read the model from the session's transcript: the one its latest reply
   * came from. A switch with /model shows from the next reply on.
   */
  const lookUpModel = (tab: Tab) => {
    const session = tab.session;
    if (!IN_APP || !session) return;
    void invoke<string | null>("session_model", { project: tab.project.id, session })
      .then((model) => {
        // Only if the tab still holds that session; a new one with no reply yet keeps what SessionStart said.
        if (tab.session === session && model && model !== tab.model) showModel(tab, model);
      })
      .catch(() => {});
  };

  const onEvent = (e: ClaudeEvent) => {
    if (e.outside) return;
    const tab = tabs.find((t) => t.id === e.term);
    if (!tab) return;
    // A claude started by hand in a shell says which session it is; if that
    // session has a villager here, the villager follows it.
    if (e.session && tab.session !== e.session) {
      const was = ownerOf(tab);
      tab.session = e.session;
      // Another session in this terminal: its own model, once known.
      if (tab.model) showModel(tab, null);
      lookUpModel(tab);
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
        lookUpModel(tab);
        return setState(tab, "done");
      case "SessionStart":
        if (e.model) showModel(tab, e.model);
        else lookUpModel(tab);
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
          showModel(tab, null);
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

  // The notifier: a card that is opened or answered brings its terminal into
  // view, switching the village to the card's own project first if need be.
  const goTo = async (term: number, focus: boolean) => {
    if (focus) void invoke("focus_town");
    const tab = tabs.find((t) => t.id === term);
    if (!tab) return;
    if (!project || tab.project.id !== project.id) await toProject(tab.project);
    if (!project || tab.project.id !== project.id) return;
    showPanel(true);
    show(tab);
    if (tab.external) void invoke("term_show", { id: tab.id });
  };
  const post = IN_APP ? startPost((term, focus) => void goTo(term, focus), (p, s) => toNotes(p, s)) : null;
  post?.onCards((cards) => {
    cardsNow = cards;
    alerts();
  });

  if (IN_APP) {
    const hearing = listen<{ id: number; data: string; end: number }>("pty-data", ({ payload }) => {
      const tab = tabs.find((t) => t.id === payload.id);
      if (!tab) return;
      if (tab.pending) return void tab.pending.push(payload);
      if (payload.end <= tab.after) return; // already in the replay
      tab.after = payload.end;
      tab.term.write(decode(payload.data));
    });
    // Only once output is being heard, so nothing falls between the replay and the events.
    void hearing.then(() => mode).then(reattach);
    void listen<{ id: number; code: number | null }>("pty-exit", ({ payload }) => {
      const tab = tabs.find((t) => t.id === payload.id);
      if (!tab) return;
      tab.term.writeln("\r\n\x1b[2m[session ended: close this tab, or open the session again]\x1b[0m");
      setState(tab, "ended");
      post?.gone(tab.id);
    });
    // VS Code: a terminal the town did not open (a claude started by hand in
    // any terminal, or the "New Claude session" command) reports in. It joins
    // the village on show, and its villager follows it.
    if (HOST === "vscode") {
      void listen<{ id: number; title: string; session: string | null }>("term-adopt", ({ payload }) => {
        if (!project || tabs.some((t) => t.id === payload.id)) return;
        void open(project, payload.session, payload.title || "Terminal", { id: payload.id, resumed: false, external: true });
      });
    }
    void listen<ClaudeEvent>("claude-event", ({ payload }) => {
      onEvent(payload);
      const tab = payload.outside ? undefined : tabs.find((t) => t.id === payload.term);
      if (tab) post?.event(payload, whoOf(tab));
      // A session started outside the town, through the optional global hook.
      else if (payload.outside) post?.event(payload, outsideWho(payload));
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
    /** How to open a session's Notes tab, for a reminder card. */
    set onWantNotes(fn: (project: string, session: string) => void) {
      toNotes = fn;
    },
    /** How to put another project's village on show, for a notifier card. */
    set onWantProject(fn: (p: Project) => Promise<void>) {
      toProject = fn;
    },
  };
}
