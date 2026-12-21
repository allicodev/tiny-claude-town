// The repos (projects) and their villages. "Enter the town" on the title
// screen opens the repo used last; the left panel's Repos tab goes from repo
// to repo (terminals keep running in all of them); the full list here is
// reached from the title screen. A small bar over the village leads back to
// the title.

import { openDaily } from "./daily.ts";
import { HOST, invoke, listen, log } from "./host.ts";
import { openHistory, openWindow } from "./history.ts";
import { notesSide } from "./notes.ts";
import { pixelPicture, refreshRepoBadges, repoPicture, showSessions } from "./panel.ts";
import { openPlace, openProfile } from "./profile.ts";
import { hideRecap, showRecap } from "./recap.ts";
import { settings } from "./settings.ts";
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
    openSession: (index: number) => void;
    counts: () => Map<string, { open: number; running: number }>;
    onChange: () => void;
  },
  toTitle: () => void,
): {
  show: () => void;
  enter: () => Promise<void>;
  openProject: (project: Project) => Promise<void>;
  openNotes: (project: string, session: string) => Promise<void>;
  openHere: () => Promise<void>;
} {
  const onVillage = terminals.setVillage;
  const menu = el("div", "menu");
  const panel = el("div", "menu-panel");
  const list = el("div", "menu-list");
  const note = el("p", "menu-note");
  const heading = el("h1", "menu-title", "Choose a repo");
  heading.prepend(pixelPicture("campfire", 2));
  const home = el("button", "menu-back", "← Title");
  home.title = "Back to the title screen";
  home.addEventListener("click", () => {
    menu.hidden = true;
    toTitle();
  });
  // VS Code has no title screen to go back to.
  if (HOST !== "vscode") heading.append(home);
  // The card history and today's summary, from the project list too.
  const extras = el("div", "menu-extras");
  const recentButton = el("button", "menu-back", "Recent cards");
  recentButton.title = "The last cards the notifier showed, and what became of each";
  recentButton.addEventListener("click", openHistory);
  const dayButton = el("button", "menu-back", "Today");
  dayButton.title = "What each session did today";
  dayButton.addEventListener("click", () => openDaily());
  extras.append(recentButton, dayButton);
  menu.hidden = true;
  panel.append(
    heading,
    el("p", "menu-sub", "Each session in the repo becomes a villager with a place of its own: a house, a farm, livestock or a lake. The place grows as the session gains history. In the town, the left panel's Repos tab goes from repo to repo."),
    extras,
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
    refreshRepoBadges();
  };
  const liveBar = el("span", "village-title village-live");
  terminals.onChange = showLive;

  const bar = el("div", "village-bar");
  const back = el("button", "", "← Title");
  back.title = "Back to the title screen. Terminals keep running.";
  const title = el("span", "village-title");
  const lastTime = el("button", "", "Last time");
  lastTime.title = "What happened in this project's last session, and what to do next";
  const recentBar = el("button", "", "Recent");
  recentBar.title = "The last cards the notifier showed, and what became of each";
  recentBar.addEventListener("click", openHistory);
  const dayBar = el("button", "", "Today");
  dayBar.title = "What each session did today: finished, files, working and waiting time";
  dayBar.addEventListener("click", () => openDaily());
  bar.append(...(HOST === "vscode" ? [] : [back]), title, liveBar, lastTime, recentBar, dayBar);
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
      // Asked over the town too, when the repo was picked from the left panel.
      menu.hidden = false;
      ask.hidden = false;
      list.hidden = true;
      // In a short window the question could sit below the fold, leaving what looks like an empty list.
      ask.scrollIntoView({ block: "center" });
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

  // "Last time…" opens by itself once a day for each repo: the first visit.
  const RECAP_KEY = "recap-shown";
  const todayDate = () => new Date().toLocaleDateString("en-CA");
  const recapSeenToday = (project: Project) => {
    try {
      return JSON.parse(localStorage.getItem(RECAP_KEY) ?? "{}")[project.id] === todayDate();
    } catch {
      return false;
    }
  };
  const markRecapSeen = (project: Project) => {
    try {
      const seen = JSON.parse(localStorage.getItem(RECAP_KEY) ?? "{}");
      seen[project.id] = todayDate();
      localStorage.setItem(RECAP_KEY, JSON.stringify(seen));
    } catch {
      // It may open again today.
    }
  };
  // The repo used last, for "Enter the town".
  const LAST_KEY = "last-repo";

  let onShow: Project | null = null;
  let shownVillagers: Villager[] = [];
  /** "Last time…" over the village; Resume opens that session's villager in a terminal. */
  const recap = (project: Project, villagers: Villager[]) =>
    void showRecap(sceneHost, project, (session) => {
      const index = villagers.findIndex((v) => v.session?.id === session);
      if (index < 0) return false;
      terminals.openSession(index);
      return true;
    });

  const open = async (project: Project, row?: HTMLButtonElement) => {
    if (row) row.disabled = true;
    note.textContent = `Building ${projectName(project)}…`;
    if (!bar.hidden) title.textContent = `Going to ${projectName(project)}…`;
    try {
      const sessions = await listSessions(project.id);
      const { villagers, hidden } = villagersFor(sessions);
      scene.setVillage(villagers, await seedFor(project));
      showSessions(sessionHost, villagers, scene, {
        current: project,
        list: listProjects,
        open: (p) => void open(p),
        counts: terminals.counts,
      });
      // An establishment opens a window of its own; its owner is picked out from there.
      scene.onProfile = (index, show) =>
        show === "place" ? openPlace(villagers, index, (i) => scene.focus(i)) : openProfile(villagers, index, show, project);
      onVillage(project, villagers);
      const shown = villagers.filter((v) => v.plan).length;
      const agents = villagers.length - shown;
      title.textContent =
        `${projectName(project)} · ${shown} session${shown === 1 ? "" : "s"}` +
        (agents ? ` · ${agents} agent${agents === 1 ? "" : "s"}` : "") +
        (hidden ? ` · ${hidden} older not shown` : "");
      menu.hidden = true;
      bar.hidden = false;
      onShow = project;
      shownVillagers = villagers;
      lastTime.onclick = () => recap(project, villagers);
      hideRecap();
      if (settings().showRecap && !recapSeenToday(project)) {
        markRecapSeen(project);
        recap(project, villagers);
      }
      try {
        localStorage.setItem(LAST_KEY, project.id);
      } catch {
        // "Enter the town" falls back to the most recent repo.
      }
      offerTutorial(scene);
    } catch (e) {
      note.textContent = `Could not read that repo: ${e}`;
      if (!bar.hidden) title.textContent = `Could not open ${projectName(project)}: ${e}`;
    }
    if (row) row.disabled = false;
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
      // A bigger repo gets a grander picture.
      const icon = el("span", "menu-icon");
      icon.append(pixelPicture(...repoPicture(p)));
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
    hideRecap();
    onShow = null;
    bar.hidden = true;
    onVillage(null, []);
    toTitle();
  });
  return {
    show: () => {
      menu.hidden = false;
      void load();
    },
    /** Into the town, on the repo used last (or the most recent); the list if there is none. */
    enter: async () => {
      const projects = await listProjects().catch(() => [] as Project[]);
      let last: string | null = null;
      try {
        last = localStorage.getItem(LAST_KEY);
      } catch {
        // The most recent, then.
      }
      const project = projects.find((p) => p.id === last) ?? projects[0];
      if (!project) {
        menu.hidden = false;
        return void load();
      }
      await open(project);
      // It could not be opened: the list says why.
      if (bar.hidden) {
        menu.hidden = false;
        void load();
      }
    },
    /**
     * Open a session's Notes tab (for a reminder card): its project's village
     * comes on show, then its profile. A session too old to have a villager
     * gets its notes in a window of their own.
     */
    openNotes: async (projectId: string, session: string) => {
      const project = (await listProjects().catch(() => [])).find((p) => p.id === projectId);
      if (project && (onShow?.id !== project.id || bar.hidden)) await open(project);
      const index = shownVillagers.findIndex((v) => v.session?.id === session);
      if (project && onShow?.id === project.id && index >= 0) return openProfile(shownVillagers, index, "notes", project);
      const { body } = openWindow("Notes", "notes-window");
      body.append(notesSide(session));
    },
    /**
     * VS Code: the village of the folder open in the window. Until that folder
     * has a Claude Code session there is none: the list says so, and the
     * village opens by itself once the first session is there.
     */
    openHere: async () => {
      const here = await invoke<string | null>("town_project").catch(() => null);
      const project = here ? (await listProjects().catch(() => [] as Project[])).find((p) => p.id === here) : undefined;
      log(project ? `opening the village of ${project.id}` : "this folder has no sessions yet");
      if (project) return void (await open(project));
      menu.hidden = false;
      await load();
      note.textContent =
        "This folder has no Claude Code sessions yet. Start one with \"Tiny Claude Town: New Claude Session\" (or run claude in a terminal), and its village opens here. Or pick another repo below.";
      const stop = await listen<string>("project-ready", ({ payload }) => {
        stop();
        void listProjects().then((all) => {
          const p = all.find((x) => x.id === payload);
          if (p && !onShow) void open(p);
        });
      });
    },
    /** Put a project's village on show, from wherever the town is (for a notifier card). */
    openProject: async (project: Project) => {
      if (onShow?.id === project.id && !bar.hidden) return;
      await open(project);
    },
  };
}
