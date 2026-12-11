// The profile window: everything about one session, and about the
// establishment that session keeps. Opened from a villager's card (showing
// the session first) or from an establishment's (showing the place first).

import { pixelPicture } from "./panel.ts";
import {
  formatAgo, formatBytes, KIND_NAME, pictureOf, PLACES, progressOf, RANKS, sessionStats, tierOf,
  type Project, type SessionStats, type Villager,
} from "./sessions.ts";
import { characterFor } from "./sprites.ts";

type Side = "session" | "place";

const count = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : String(n));
const day = (time: number) => new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function tile(label: string, value: string, note = ""): HTMLElement {
  const box = el("div", "stat");
  box.append(el("span", "stat-value", value), el("span", "stat-label", label));
  if (note) box.title = note;
  return box;
}

function section(title: string, ...children: HTMLElement[]): HTMLElement {
  const box = el("section", "profile-section");
  box.append(el("h3", "profile-heading", title), ...children);
  return box;
}

/** Bars across: one row per item, longest first. */
function bars(items: [string, number][]): HTMLElement {
  const box = el("div", "bars");
  const most = Math.max(1, ...items.map(([, n]) => n));
  for (const [name, n] of items) {
    const track = el("span", "bar-track");
    const fill = el("span", "bar-fill");
    fill.style.width = `${Math.max(2, Math.round((n / most) * 100))}%`;
    track.append(fill);
    box.append(el("span", "bar-name", name), track, el("span", "bar-count", count(n)));
  }
  return box;
}

/** Columns: messages per day, squeezed into at most `max` columns. */
function columns(days: [string, number][], max = 36): HTMLElement {
  const box = el("div", "columns");
  const per = Math.ceil(days.length / max);
  const groups: [string, number][] = [];
  for (let i = 0; i < days.length; i += per) {
    const part = days.slice(i, i + per);
    const label = part.length > 1 ? `${part[0][0]} to ${part[part.length - 1][0]}` : part[0][0];
    groups.push([label, part.reduce((sum, [, n]) => sum + n, 0)]);
  }
  const most = Math.max(1, ...groups.map(([, n]) => n));
  for (const [label, n] of groups) {
    const col = el("span", "column");
    col.style.height = `${Math.max(4, Math.round((n / most) * 100))}%`;
    col.title = `${label}: ${n} message${n === 1 ? "" : "s"}`;
    box.append(col);
  }
  return box;
}

function sessionSide(v: Villager, project: Project): HTMLElement {
  const s = v.session!;
  const side = el("div", "profile-side");
  const rank = RANKS[v.level - 1].rank;
  const next = RANKS[v.level];
  const progress = progressOf(v.bytes);

  const head = el("div", "profile-head");
  const face = el("span", "profile-face");
  face.append(pixelPicture(characterFor(v.look), 5, { y: 2, h: 20 }));
  const who = el("div", "profile-who");
  const bar = el("span", "session-bar");
  const fill = el("span", "session-bar-fill");
  fill.style.width = `${Math.round(progress * 100)}%`;
  bar.append(fill);
  who.append(
    el("h2", "profile-name", s.title || "Untitled session"),
    el("span", "session-level", `Lv ${v.level} ${rank}`),
    bar,
    el("span", "profile-note", next ? `${formatBytes(Math.max(0, next.from - v.bytes))} more to become ${next.rank}` : "The highest level there is"),
  );
  head.append(face, who);
  // Whether the session is in one of the terminals right now; kept up to date while the window is open.
  const live = el("span", "profile-live");
  const showLive = () => {
    if (started && !document.querySelector(".profile-veil")) return window.clearInterval(timer);
    live.hidden = !v.live;
    live.textContent = v.live === "running" ? "Running now" : "Open in a terminal";
    live.classList.toggle("running", v.live === "running");
  };
  who.append(live);
  let started = false;
  const timer = window.setInterval(showLive, 500);
  showLive();
  started = true;

  const tiles = el("div", "stats");
  const loading = el("p", "profile-note", "Reading the session…");
  const more = el("div", "profile-more");
  tiles.append(
    tile("History", formatBytes(v.bytes), "Size of the transcript, with its agents' transcripts"),
    tile("Agents", String(s.agents), "Subagents this session sent out"),
    tile("Last active", formatAgo(s.lastActive)),
  );
  side.append(head, tiles, loading, more);

  const facts = el("dl", "facts");
  const fact = (name: string, value: string) => value && facts.append(el("dt", "", name), el("dd", "", value));
  fact("Started", day(s.started));
  fact("Branch", s.branch);
  fact("Session", s.id);

  void sessionStats(project.id, s).then(
    (stats: SessionStats) => {
      loading.remove();
      const busiest = stats.days.reduce((best, d) => (d[1] > best[1] ? d : best), ["", 0] as [string, number]);
      tiles.append(
        tile("Prompts", count(stats.prompts), "Messages you typed"),
        tile("Replies", count(stats.replies), "Replies from Claude"),
        tile("Tool calls", count(stats.toolCalls)),
        tile("Files edited", count(stats.files), "Different files written or edited"),
        tile("Days active", String(stats.days.length)),
        tile("Words out", count(stats.outputTokens), "Output tokens"),
      );
      if (stats.tools.length) more.append(section("Tools used most", bars(stats.tools.slice(0, 7))));
      if (stats.days.length > 1) {
        more.append(section("Activity by day", columns(stats.days), el("p", "profile-note", `${stats.days[0][0]} to ${stats.days[stats.days.length - 1][0]} · busiest day ${busiest[0]} (${busiest[1]} messages)`)));
      }
      more.append(
        section("Tokens", bars([["Cached", stats.cacheTokens], ["In", stats.inputTokens], ["Out", stats.outputTokens]])),
      );
      fact("Model", stats.models.join(", "));
      more.append(section("Details", facts));
    },
    (error) => {
      loading.textContent = `Could not read the session: ${error}`;
      more.append(section("Details", facts));
    },
  );
  return side;
}

function placeSide(v: Villager, villagers: Villager[], index: number, showSession: () => void): HTMLElement {
  const { kind, level } = v.plan!;
  const side = el("div", "profile-side");
  const [key, scale, frame] = pictureOf(kind, level);

  const head = el("div", "profile-head");
  const picture = el("span", "profile-place");
  picture.append(pixelPicture(key, scale, undefined, frame));
  const what = el("div", "profile-who");
  const name = v.place.charAt(0).toUpperCase() + v.place.slice(1);
  what.append(el("h2", "profile-name", name), el("span", "session-level", `${KIND_NAME[kind]} · level ${level} of ${RANKS.length}`));
  // Who it belongs to; pressing it turns to their session.
  const owner = el("button", "profile-owner");
  owner.title = "Show this session";
  owner.append(pixelPicture(characterFor(v.look), 2, { y: 2, h: 20 }), el("span", "", `Belongs to: ${v.name}`));
  owner.addEventListener("click", showSession);
  what.append(owner);
  head.append(picture, what);

  const helpers = villagers.filter((other) => !other.plan && villagers.filter((x) => x.plan)[other.parent] === villagers[index]).length;
  const next = RANKS[level];
  const tiles = el("div", "stats");
  tiles.append(
    tile("Kind", KIND_NAME[kind]),
    tile("Level", `${level} / ${RANKS.length}`),
    tile("Owner's history", formatBytes(v.bytes)),
    tile("Farmhands", String(helpers), "Agents of this session shown in the village"),
    tile("Right now", v.live === "running" ? "At work" : v.live ? "Open, idle" : "Quiet", "Whether the session is running in one of the terminals here"),
    tile("Next upgrade", next ? `at ${formatBytes(next.from)}` : "Complete"),
  );

  // The whole ladder for this kind of place, with where it stands now.
  const ladder = el("ol", "ladder");
  PLACES[kind].forEach((place, i) => {
    const step = el("li", `ladder-step ${i + 1 < level ? "done" : i + 1 === level ? "now" : "ahead"}`);
    const [k, sc, fr] = pictureOf(kind, i + 1);
    const pic = el("span", "ladder-picture");
    const shrink = Math.min(1, 30 / (Math.max(1, sc) * 40));
    pic.append(pixelPicture(k, Math.max(0.25, Math.round(sc * shrink * 4) / 4), undefined, fr));
    step.append(
      el("span", "ladder-level", `Lv ${i + 1}`),
      pic,
      el("span", "ladder-name", place),
      el("span", "ladder-need", i + 1 === level ? "now" : `${RANKS[i].from ? formatBytes(RANKS[i].from) : "start"}`),
    );
    ladder.append(step);
  });
  side.append(
    head,
    tiles,
    section("How it grows", el("p", "profile-note", next ? `${formatBytes(Math.max(0, next.from - v.bytes))} more history and it becomes ${PLACES[kind][level]}.` : "It has grown as far as it can."), ladder),
  );
  return side;
}

let open: { close: () => void } | null = null;

/** Show the profile of one villager's session, starting on the given side. */
export function openProfile(villagers: Villager[], index: number, show: Side, project: Project) {
  const v = villagers[index];
  if (!v?.plan || !v.session) return;
  open?.close();

  const veil = el("div", "profile-veil");
  const box = el("div", `profile tier-${tierOf(v.level).id}`);
  const tabs = el("div", "profile-tabs");
  const body = el("div", "profile-body");
  const close = el("button", "profile-close", "x");
  close.title = "Close (or click outside)";
  const sides: Record<Side, HTMLElement | null> = { session: null, place: null };
  const buttons: Record<Side, HTMLButtonElement> = {
    session: el("button", "profile-tab", "Session"),
    place: el("button", "profile-tab", "Establishment"),
  };
  const turnTo = (side: Side) => {
    // Each side is built the first time it is shown.
    sides[side] ??= side === "session" ? sessionSide(v, project) : placeSide(v, villagers, index, () => turnTo("session"));
    body.replaceChildren(sides[side]!);
    body.scrollTop = 0;
    for (const key of ["session", "place"] as Side[]) buttons[key].classList.toggle("on", key === side);
  };
  buttons.session.addEventListener("click", () => turnTo("session"));
  buttons.place.addEventListener("click", () => turnTo("place"));
  tabs.append(buttons.session, buttons.place, close);
  box.append(tabs, body);
  veil.append(box);

  const onKey = (e: KeyboardEvent) => e.key === "Escape" && shut();
  const shut = () => {
    veil.remove();
    window.removeEventListener("keydown", onKey);
    open = null;
  };
  veil.addEventListener("pointerdown", (e) => e.target === veil && shut());
  close.addEventListener("click", shut);
  window.addEventListener("keydown", onKey);
  open = { close: shut };
  document.body.append(veil);
  turnTo(show);
}
