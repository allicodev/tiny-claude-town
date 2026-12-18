// "Last time…": shown over the village when a project opens. What Claude did
// in the project's most recent session (prompts, files, commits, what was
// left unfinished), and a suggested next step drawn from it. The backend
// works it out from the transcript and the folder (see project_recap in lib.rs).

import { invoke } from "@tauri-apps/api/core";
import { formatAgo, IN_APP, projectName, type Project } from "./sessions.ts";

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

/** Made up, for the browser preview. */
function sampleRecap(project: Project): Recap {
  return {
    session: `${project.id}-1`,
    title: "Fix flaky upload tests",
    branch: "main",
    lastActive: Date.now() - 3 * 3600000,
    prompts: 6,
    firstPrompt: "The upload tests fail about one run in five, find out why",
    lastPrompt: "Now retry the upload when the network drops",
    lastReply: "I added a retry with backoff. Should it give up after 3 tries or 5?",
    files: ["src/upload.ts", "src/upload.test.ts", "src/net/retry.ts"],
    filesTotal: 3,
    commits: ["Make upload tests wait for the server"],
    todos: ["Add a test for the retry"],
    tests: { command: "npm test -- upload", failed: false },
    asked: true,
    uncommitted: 2,
    todoFile: null,
    next: "Finish what was left on Claude's list: Add a test for the retry",
    earlier: [{ id: `${project.id}-2`, title: "Rebuild the checkout flow", lastActive: Date.now() - 30 * 3600000 }],
  };
}

export async function loadRecap(project: Project): Promise<Recap> {
  return IN_APP ? invoke<Recap>("project_recap", { project: project.id }) : sampleRecap(project);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

let shown: HTMLElement | null = null;

export function hideRecap() {
  shown?.remove();
  shown = null;
}

/**
 * Show "Last time…" for a project in `host` (over the village). `resume`
 * opens a session in a terminal, by id; it returns false when that session
 * has no villager to open it from.
 */
export async function showRecap(host: HTMLElement, project: Project, resume: (session: string) => boolean) {
  hideRecap();
  const box = el("aside", "recap");
  box.setAttribute("aria-label", "Last time in this project");
  shown = box;
  const head = el("div", "recap-head");
  const close = el("button", "recap-close", "x");
  close.title = "Close (it can be opened again from the bar above)";
  close.addEventListener("click", hideRecap);
  head.append(el("span", "recap-title", "Last time…"), close);
  const body = el("div", "recap-body");
  body.append(el("p", "recap-line", `Reading ${projectName(project)}…`));
  box.append(head, body);
  host.append(box);

  let r: Recap;
  try {
    r = await loadRecap(project);
  } catch (e) {
    body.replaceChildren(el("p", "recap-line", `Could not read the last session: ${e}`));
    return;
  }
  if (shown !== box) return;
  body.replaceChildren();

  const when = el("p", "recap-when", `${formatAgo(r.lastActive)}${r.branch ? ` on ${r.branch}` : ""}`);
  when.title = new Date(r.lastActive).toLocaleString();
  body.append(el("p", "recap-session", r.title || "Untitled session"), when);

  const facts = el("ul", "recap-facts");
  const fact = (text: string, title = "", className = "") => {
    const li = el("li", `recap-fact ${className}`, text);
    if (title) li.title = title;
    facts.append(li);
  };
  if (r.firstPrompt) fact(`Asked: "${r.firstPrompt}"${r.prompts > 1 ? ` and ${r.prompts - 1} more` : ""}`, r.lastPrompt ? `Last asked: ${r.lastPrompt}` : "");
  if (r.files.length) {
    const more = r.filesTotal - r.files.length;
    fact(`Touched ${r.filesTotal} file${r.filesTotal === 1 ? "" : "s"}: ${r.files.slice(0, 4).join(", ")}${r.filesTotal > 4 ? "…" : ""}`, r.files.join("\n") + (more > 0 ? `\nand ${more} more` : ""));
  }
  if (r.commits.length) fact(`Committed: ${r.commits.map((c) => `"${c}"`).join(", ")}`);
  if (r.tests) fact(`Tests ${r.tests.failed ? "were failing" : "passed"}: ${r.tests.command}`, "", r.tests.failed ? "bad" : "good");
  if (r.todos.length) fact(`Left unfinished: ${r.todos.join("; ")}`, "", "bad");
  if (r.asked) fact("Claude ended with a question for you.", r.lastReply);
  if (r.uncommitted) fact(`${r.uncommitted} uncommitted change${r.uncommitted === 1 ? "" : "s"} in the folder now`);
  if (r.todoFile) fact(`${r.todoFile[1]} open in ${r.todoFile[0]}`, `First: ${r.todoFile[2]}`);
  if (facts.childElementCount) body.append(facts);

  if (r.lastReply) {
    const reply = el("p", "recap-reply", r.lastReply);
    reply.title = "Claude's last words. Click to read it all.";
    reply.addEventListener("click", () => reply.classList.toggle("open"));
    body.append(reply);
  }

  const next = el("div", "recap-next");
  next.append(el("span", "recap-next-label", "Next"), el("span", "recap-next-text", r.next));
  body.append(next);

  const actions = el("div", "recap-actions");
  const go = el("button", "recap-go", "Resume that session");
  go.title = "Open it in a terminal";
  go.addEventListener("click", () => {
    if (resume(r.session)) hideRecap();
    else go.textContent = "Not in this village";
  });
  actions.append(go);
  body.append(actions);

  if (r.earlier.length) {
    const before = el("p", "recap-earlier", `Before that: ${r.earlier.map((s) => `${s.title} (${formatAgo(s.lastActive)})`).join(" · ")}`);
    body.append(before);
  }
}
