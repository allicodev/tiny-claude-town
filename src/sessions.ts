// Projects and sessions Claude Code has stored on this machine, and how a
// session's history turns into a villager with a home.
//
// The app window reads the real list through the Rust backend. In a plain
// browser (the Vite page without the app) there is no backend, so a small
// made-up list is used instead and the menu says so.

import { invoke } from "@tauri-apps/api/core";
import { MAX_PLOTS, type Kind, type Plan } from "./world.ts";

export type Project = { id: string; path: string; sessions: number; bytes: number; lastActive: number };
export type Session = {
  id: string;
  title: string;
  branch: string;
  bytes: number; // transcript plus its subagent transcripts
  agents: number; // subagent transcripts
  started: number;
  lastActive: number;
};

export const IN_APP = "__TAURI_INTERNALS__" in window;

const MB = 1024 * 1024;

/**
 * Experience levels, lowest first. A session's level is the highest one
 * whose `from` its transcript size reaches. The level is also the level of
 * the session's establishment, so the place grows as the session does.
 */
export const RANKS: { from: number; rank: string }[] = [
  { from: 0, rank: "Newcomer" },
  { from: 0.25 * MB, rank: "Settler" },
  { from: 2 * MB, rank: "Villager" },
  { from: 8 * MB, rank: "Crafter" },
  { from: 25 * MB, rank: "Master" },
  { from: 60 * MB, rank: "Elder" },
  { from: 100 * MB, rank: "Founder" },
];

/** What each kind of establishment is at each level, 1 to 7. */
export const PLACES: Record<Kind, string[]> = {
  house: ["a tent", "a cabin", "a cottage", "a stone house", "a farmhouse", "a farmhouse with an orchard", "an estate"],
  farm: [
    "a vegetable patch", "a small garden", "a fenced garden", "a crop field", "a large field",
    "a farm with a greenhouse", "a great farm with greenhouse and silo",
  ],
  livestock: [
    "a chicken run", "a chicken coop", "a coop and pig pen", "a small pasture", "a pasture with a barn",
    "a ranch", "a great ranch",
  ],
  lake: ["a pond", "a reedy pond", "a lily pond", "a fishing pond", "a boating lake", "a lake", "a great lake"],
};

/**
 * The standing a level gives in the village, highest first. The session
 * list is grouped by these.
 */
export const TIERS: { id: string; name: string; note: string; from: number }[] = [
  { id: "council", name: "Village Council", note: "Founders and elders", from: 6 },
  { id: "guild", name: "Guild Masters", note: "Masters and crafters", from: 4 },
  { id: "folk", name: "Townsfolk", note: "Villagers and settlers", from: 2 },
  { id: "new", name: "Newcomers", note: "Just arrived", from: 1 },
];

export const tierOf = (level: number) => TIERS.find((t) => level >= t.from) ?? TIERS[TIERS.length - 1];

/** How far a transcript of this size is towards the next level, 0 to 1 (1 at the top level). */
export function progressOf(bytes: number): number {
  const level = levelOf(bytes);
  const next = RANKS[level];
  if (!next) return 1;
  const from = RANKS[level - 1].from;
  return Math.max(0, Math.min(1, (bytes - from) / (next.from - from)));
}

export const KIND_NAME: Record<Kind, string> = { house: "Home", farm: "Farm", livestock: "Livestock", lake: "Lake" };

/** The picture that stands for an establishment of a kind and level: [sprite, scale, frame]. */
export function pictureOf(kind: Kind, level: number): [string, number, number] {
  if (kind === "house") return [["tent", "workshop", "cottage", "library", "farmhouse", "farmhouse", "farmhouse"][level - 1], level === 1 ? 3 : level < 5 ? 1.5 : 1, 0];
  if (kind === "farm") return level >= 6 ? ["greenhouse", 1.25, 0] : [["crop-carrot", "crop-cabbage", "crop-tomato", "crop-corn", "crop-pumpkin"][level - 1], 4, 3];
  if (kind === "livestock") return level >= 5 ? ["barn", 1, 0] : level >= 2 ? ["coop", 1.5, 0] : ["chicken", 5, 0];
  return level >= 5 ? ["boat", 3, 0] : level >= 3 ? ["lily", 5, 0] : ["reeds", 4, 0];
}

/** Level 1 to 7 for a transcript of this size. */
export function levelOf(bytes: number): number {
  let level = 1;
  RANKS.forEach((r, i) => {
    if (bytes >= r.from) level = i + 1;
  });
  return level;
}

/** Sessions that get a villager: the most experienced few, then the most recent. */
export const MAX_VILLAGERS = MAX_PLOTS;
const MAX_AGENTS_EACH = 2;
const MAX_AGENTS = 8;

export type Villager = {
  name: string;
  role: string;
  info: string;
  /** What the villager's looks are generated from: anything that identifies them. */
  look: string;
  /** The session behind a villager; null for an agent. */
  session: Session | null;
  /** What its establishment is called, e.g. "a cottage"; "" for an agent. */
  place: string;
  /** Transcript size, the measure of experience; 0 for an agent. */
  bytes: number;
  /** Experience level, 1 to 7; 0 for an agent. */
  level: number;
  /** The establishment to build, or null for an agent, who belongs to its session's. */
  plan: Plan | null;
  /** Index of the session an agent belongs to, or -1 for a session. */
  parent: number;
  /** working: the session is active right now. idle: it is not, so the villager roams. */
  state: "working" | "idle";
  /** Set while the session is in one of the app's terminals: open there, or running. */
  live?: "open" | "running" | null;
};

/** A well-mixed number from a piece of text, so near-identical ids still land far apart. */
function seed(text: string): number {
  let n = 2166136261;
  for (let i = 0; i < text.length; i++) n = Math.imul(n ^ text.charCodeAt(i), 16777619);
  n ^= n >>> 16;
  n = Math.imul(n, 0x85ebca6b);
  n ^= n >>> 13;
  n = Math.imul(n, 0xc2b2ae35);
  return (n ^ (n >>> 16)) >>> 0;
}

export function formatBytes(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(bytes >= 10 * MB ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatAgo(time: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

/** "flashworks-studio", or "framework-v2 · hotfix" for a worktree of it. */
export function projectName(p: Project): string {
  if (!p.path) return p.id.replace(/^-/, "").split("-").slice(-2).join("-");
  const [repo, worktree] = p.path.split("/.claude/worktrees/");
  const base = repo.replace(/\/+$/, "").split("/").pop() || repo;
  return worktree ? `${base} · ${worktree}` : base;
}

/**
 * The kind of establishment a session keeps for life, worked out from its
 * id so it never changes as the session grows.
 */
function kindOf(id: string): Kind {
  const r = (seed(`kind:${id}`) % 1000) / 1000;
  return r < 0.42 ? "house" : r < 0.66 ? "farm" : r < 0.9 ? "livestock" : "lake";
}

/**
 * Turn a project's sessions into the villagers to show. They come back
 * oldest first, so a session keeps its plot when newer ones join.
 */
export function villagersFor(sessions: Session[]): { villagers: Villager[]; hidden: number } {
  const bySize = [...sessions].sort((a, b) => b.bytes - a.bytes);
  const byRecent = [...sessions].sort((a, b) => b.lastActive - a.lastActive);
  const chosen = new Set<Session>(bySize.slice(0, 4));
  for (const s of byRecent) if (chosen.size < MAX_VILLAGERS) chosen.add(s);
  const shown = sessions.filter((s) => chosen.has(s)).sort((a, b) => a.started - b.started || a.id.localeCompare(b.id));

  // One lake at most (the oldest session that wants one keeps it), and the
  // most experienced session always works the land rather than just living there.
  const kinds = new Map<Session, Kind>();
  let lake = false;
  for (const s of shown) {
    let kind = kindOf(s.id);
    if (kind === "lake" && lake) kind = "house";
    if (kind === "lake") lake = true;
    kinds.set(s, kind);
  }
  const top = bySize.find((s) => chosen.has(s));
  if (top && shown.length > 1 && kinds.get(top) === "house") kinds.set(top, seed(top.id) % 2 ? "farm" : "livestock");

  const titleOf = (s: Session) => {
    const t = (s.title || "Untitled session").trim();
    return t.length > 44 ? `${t.slice(0, 43)}…` : t;
  };
  // Nobody is at work until their session runs in one of the app's terminals.
  const stateOf = (_s: Session): Villager["state"] => "idle";

  const villagers: Villager[] = shown.map((s) => {
    const level = levelOf(s.bytes);
    const kind = kinds.get(s)!;
    const agents = s.agents ? ` · ${s.agents} agent${s.agents > 1 ? "s" : ""}` : "";
    return {
      name: titleOf(s),
      role: `${formatBytes(s.bytes)} (${RANKS[level - 1].rank.toUpperCase()})${agents}`,
      info: [
        `Keeps ${PLACES[kind][level - 1]}`,
        `Last active ${formatAgo(s.lastActive)}${s.branch ? ` on ${s.branch}` : ""}`,
      ].join("\n"),
      look: s.id,
      session: s,
      place: PLACES[kind][level - 1],
      bytes: s.bytes,
      level,
      plan: { kind, level },
      parent: -1,
      state: stateOf(s),
    };
  });

  // Agents: a few farmhands for the sessions that used subagents.
  let total = 0;
  shown.forEach((s, i) => {
    for (let k = 0; k < Math.min(s.agents, MAX_AGENTS_EACH) && total < MAX_AGENTS; k++, total++) {
      villagers.push({
        name: `Agent ${k + 1} of ${Math.min(s.agents, MAX_AGENTS_EACH)}`,
        role: `Works for: ${villagers[i].name}`,
        info: `One of ${s.agents} agent${s.agents > 1 ? "s" : ""} this session sent out`,
        look: `${s.id}:${k}`,
        session: null,
        place: "",
        bytes: 0,
        level: 0,
        plan: null,
        parent: i,
        state: villagers[i].state,
      });
    }
  });
  return { villagers, hidden: sessions.length - shown.length };
}

// ---------- loading ----------

export async function listProjects(): Promise<Project[]> {
  return IN_APP ? invoke<Project[]>("list_projects") : SAMPLE_PROJECTS;
}

export async function listSessions(project: string): Promise<Session[]> {
  return IN_APP ? invoke<Session[]>("list_sessions", { project }) : sampleSessions(project);
}

/**
 * The number that fixes a project's village layout. A saved one lives in the
 * project folder (`.tiny-claude-town/village.json`, kept out of git) so the
 * village survives the folder being moved; `create` makes it on first use.
 * Returns null when there is none, or when it cannot be read or written.
 */
export async function savedSeed(project: string, create: boolean): Promise<number | null> {
  if (!IN_APP) return null;
  try {
    return await invoke<number | null>("village_seed", { project, create });
  } catch {
    return null;
  }
}

/** A seed worked out from the project's path alone: steady, but nothing is saved. */
export function pathSeed(p: Project): number {
  return seed(p.path || p.id) || 1;
}

// ---------- made-up data for the browser preview ----------

const now = Date.now();
const HOUR = 3600000;
const SAMPLE_PROJECTS: Project[] = [
  { id: "sample-studio", path: "/sample/harbour-studio", sessions: 20, bytes: 330 * MB, lastActive: now - 4 * 60000 },
  { id: "sample-api", path: "/sample/ledger-api", sessions: 5, bytes: 41 * MB, lastActive: now - 30 * HOUR },
  { id: "sample-hotfix", path: "/sample/ledger-api/.claude/worktrees/hotfix", sessions: 1, bytes: 0.1 * MB, lastActive: now - 400 * HOUR },
];

function sampleSessions(project: string): Session[] {
  const sizes: Record<string, number[]> = {
    "sample-studio": [130, 72, 40, 31, 12, 9, 6, 3, 2.4, 1.2, 0.6, 0.3, 0.1, 0.05, 110, 64, 28, 9, 4, 0.2],
    "sample-api": [28, 9, 3, 0.4, 0.1],
    "sample-hotfix": [0.1],
  };
  const titles = ["Rebuild the checkout flow", "Fix flaky upload tests", "Migrate reports to the new API", "Tidy the settings page", ""];
  return (sizes[project] ?? []).map((mb, i) => ({
    id: `${project}-${i}`,
    title: titles[i % titles.length],
    branch: i % 3 ? "main" : "feature/reports",
    bytes: mb * MB,
    agents: [3, 0, 1, 0, 2, 0][i % 6],
    started: now - (i + 2) * 30 * HOUR,
    lastActive: i === 1 ? now - 3 * 60000 : now - (i * i + 1) * 9 * HOUR,
  }));
}

// ---------- one session in detail ----------

/** What went on in one session, counted from its transcript (see session_stats in lib.rs). */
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

/** Made-up counts for the sample sessions, steady for a given session. */
function sampleStats(session: Session): SessionStats {
  let n = seed(session.id);
  const next = () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296);
  const scale = Math.max(1, session.bytes / (40 * 1024));
  const replies = Math.round(scale * (0.8 + next()));
  const names = ["Bash", "Edit", "Read", "Grep", "Write", "Agent", "WebSearch", "Glob"];
  const tools = names.map((name, i): [string, number] => [name, Math.round((replies * (0.2 + next())) / (i + 1.5))]).filter(([, c]) => c > 0);
  tools.sort((a, b) => b[1] - a[1]);
  const span = Math.max(1, Math.min(28, Math.round((session.lastActive - session.started) / 86400000) + 1));
  const days: [string, number][] = [];
  for (let d = 0; d < span; d++) {
    if (d > 0 && d < span - 1 && next() < 0.35) continue;
    const day = new Date(session.started + d * 86400000).toISOString().slice(0, 10);
    days.push([day, Math.max(1, Math.round(((replies * 1.2) / span) * (0.3 + next() * 1.6)))]);
  }
  return {
    prompts: Math.max(1, Math.round(replies * 0.12)),
    replies,
    toolCalls: tools.reduce((sum, [, c]) => sum + c, 0),
    tools,
    inputTokens: Math.round(replies * 900 * (0.5 + next())),
    outputTokens: Math.round(replies * 650 * (0.5 + next())),
    cacheTokens: Math.round(replies * 42000 * (0.5 + next())),
    models: ["sample-model"],
    days,
    files: Math.max(1, Math.round((tools.find(([name]) => name === "Edit")?.[1] ?? 2) * 0.3)),
  };
}

export async function sessionStats(project: string, session: Session): Promise<SessionStats> {
  if (!IN_APP) return sampleStats(session);
  return invoke<SessionStats>("session_stats", { project, session: session.id });
}
