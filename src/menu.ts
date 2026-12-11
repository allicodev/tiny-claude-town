// The project list, reached from the title screen: pick a project, and its
// village is built from the project's sessions. A small bar over the village
// leads back here, and a button here leads back to the title.

import { pixelPicture, showSessions } from "./panel.ts";
import { openProfile } from "./profile.ts";
import { offerTutorial } from "./tutorial.ts";
import type { Scene } from "./scene.ts";
import {
  formatAgo, formatBytes, IN_APP, listProjects, listSessions, pathSeed, projectName, RANKS, savedSeed,
  villagersFor, type Project, type Villager,
} from "./sessions.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function startMenu(
  scene: Scene,
  sceneHost: HTMLElement,
  sessionHost: HTMLElement,
  terminals: {
    setVillage: (project: Project | null, villagers: Villager[]) => void;
    counts: () => Map<string, { open: number; running: number }>;
    onChange: () => void;
  },
  toTitle: () => void,
): { show: () => void } {
  const onVillage = terminals.setVillage;
  const menu = el("div", "menu");
  const panel = el("div", "menu-panel");
  const list = el("div", "menu-list");
  const note = el("p", "menu-note");
  const heading = el("h1", "menu-title", "Choose a project");
  heading.prepend(pixelPicture("campfire", 2));
  const home = el("button", "menu-back", "← Title");
  home.title = "Back to the title screen";
  home.addEventListener("click", () => {
    menu.hidden = true;
    toTitle();
  });
  heading.append(home);
  menu.hidden = true;
  panel.append(
    heading,
    el("p", "menu-sub", "Each session in the project becomes a villager with a place of its own: a house, a farm, livestock or a lake. The place grows as the session gains history."),
    note,
    list,
    el("p", "menu-ranks", `Levels: ${RANKS.map((r, i) => `${i + 1} ${r.rank}`).join("  ·  ")}`),
  );
  menu.append(panel);
  document.body.append(menu);

  // Sessions open in the terminals keep running whichever project is on
  // show, so the menu says how many there are, in all and for each project.
  const live = el("p", "menu-live");
  panel.insertBefore(live, note);
  const badges = new Map<string, HTMLElement>();
  const words = (c: { open: number; running: number }) =>
    `${c.open} open in terminals${c.running ? ` · ${c.running} running` : ""}`;
  const showLive = () => {
    const counts = terminals.counts();
    let open = 0;
    let running = 0;
    for (const c of counts.values()) {
      open += c.open;
      running += c.running;
    }
    live.hidden = !open;
    live.textContent = open ? `Active sessions: ${words({ open, running })}, across ${counts.size} project${counts.size === 1 ? "" : "s"}.` : "";
    live.classList.toggle("running", running > 0);
    for (const [id, badge] of badges) {
      const c = counts.get(id);
      badge.hidden = !c;
      badge.textContent = c ? words(c) : "";
      badge.classList.toggle("running", !!c?.running);
    }
    liveBar.hidden = !open;
    liveBar.textContent = open ? `${open} open${running ? ` · ${running} running` : ""}` : "";
    liveBar.title = "Sessions open in the terminals, in every project";
    liveBar.classList.toggle("running", running > 0);
  };
  const liveBar = el("span", "village-title village-live");
  terminals.onChange = showLive;

  const bar = el("div", "village-bar");
  const back = el("button", "", "← Projects");
  const title = el("span", "village-title");
  bar.append(back, title, liveBar);
  showLive();
  bar.hidden = true;
  sceneHost.append(bar);

  // Asking before anything is written into a project folder.
  const ask = el("div", "menu-ask");
  const askText = el("p", "");
  const allow = el("button", "", "Allow");
  const decline = el("button", "", "Not now");
  ask.append(askText, allow, decline);
  ask.hidden = true;
  panel.insertBefore(ask, list);
  const TRUST_KEY = "village-trust";
  const trust: Record<string, boolean> = JSON.parse(localStorage.getItem(TRUST_KEY) ?? "{}");
  const mayWrite = (project: Project) =>
    new Promise<boolean>((resolve) => {
      if (project.id in trust) return resolve(trust[project.id]);
      askText.textContent =
        `Keep this village the same on every visit? The app would save its layout in ` +
        `${project.path}/.tiny-claude-town/ (one small file, plus a .gitignore beside it so git never picks it up). ` +
        `Nothing else in the project is touched. Without it, the layout is worked out from the folder's path instead.`;
      ask.hidden = false;
      list.hidden = true;
      const answer = (yes: boolean) => () => {
        trust[project.id] = yes;
        localStorage.setItem(TRUST_KEY, JSON.stringify(trust));
        ask.hidden = true;
        list.hidden = false;
        resolve(yes);
      };
      allow.onclick = answer(true);
      decline.onclick = answer(false);
    });
  const seedFor = async (project: Project): Promise<number> => {
    const saved = await savedSeed(project.id, false);
    if (saved) return saved;
    if (!IN_APP || !project.path || !(await mayWrite(project))) return pathSeed(project);
    return (await savedSeed(project.id, true)) ?? pathSeed(project);
  };

  const open = async (project: Project, row: HTMLButtonElement) => {
    row.disabled = true;
    note.textContent = `Building ${projectName(project)}…`;
    try {
      const sessions = await listSessions(project.id);
      const { villagers, hidden } = villagersFor(sessions);
      scene.setVillage(villagers, await seedFor(project));
      showSessions(sessionHost, villagers, scene);
      scene.onProfile = (index, show) => openProfile(villagers, index, show, project);
      onVillage(project, villagers);
      const shown = villagers.filter((v) => v.plan).length;
      const agents = villagers.length - shown;
      title.textContent =
        `${projectName(project)} · ${shown} session${shown === 1 ? "" : "s"}` +
        (agents ? ` · ${agents} agent${agents === 1 ? "" : "s"}` : "") +
        (hidden ? ` · ${hidden} older not shown` : "");
      menu.hidden = true;
      bar.hidden = false;
      offerTutorial(scene);
    } catch (e) {
      note.textContent = `Could not read that project: ${e}`;
    }
    row.disabled = false;
  };

  const load = async () => {
    list.replaceChildren();
    badges.clear();
    note.textContent = "Looking for projects…";
    let projects: Project[];
    try {
      projects = await listProjects();
    } catch (e) {
      note.textContent = `Could not read the projects folder: ${e}`;
      return;
    }
    note.textContent = IN_APP
      ? projects.length ? "" : "No Claude Code sessions were found on this computer yet."
      : "Sample projects. Open the app window to see your own.";
    for (const p of projects) {
      const row = el("button", "menu-item");
      const meta = `${p.sessions} session${p.sessions === 1 ? "" : "s"} · ${formatBytes(p.bytes)} · active ${formatAgo(p.lastActive)}`;
      // A bigger project gets a grander picture.
      const home = p.sessions < 3 ? "tent" : p.sessions < 9 ? "cottage" : p.sessions < 20 ? "library" : "farmhouse";
      const icon = el("span", "menu-icon");
      icon.append(pixelPicture(home, home === "tent" ? 1 : 0.5));
      row.append(icon, el("span", "menu-name", projectName(p)), el("span", "menu-path", p.path || p.id), el("span", "menu-meta", meta));
      const badge = el("span", "menu-badge");
      badge.hidden = true;
      badges.set(p.id, badge);
      row.append(badge);
      row.addEventListener("click", () => void open(p, row));
      list.append(row);
    }
    showLive();
  };

  back.addEventListener("click", () => {
    bar.hidden = true;
    menu.hidden = false;
    onVillage(null, []);
    void load();
  });
  return {
    show: () => {
      menu.hidden = false;
      void load();
    },
  };
}
