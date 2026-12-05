// Undervisited Radar: Rank the Next Roblox Breakout.
//
// Offline, deterministic, stdlib-only. Reads one JSON snapshot of Roblox
// game records from stdin (or from the first *.in / *.json file under
// $MAKEFUN_INPUT_DIR, default /input) and writes a ranked shortlist of
// game ids, one per line, to stdout (and to the matching .out file under
// $MAKEFUN_OUTPUT_DIR, default /output, when that directory exists).
//
// Snapshot shape (camelCase or snake_case field names are accepted):
//   a JSON array of games, or an object holding the array under games /
//   snapshot / data / records / entries, or a map from id to game.
// Each game carries: id, name, creator, totalVisits, favorites,
// avgSessionLength, daysSinceRelease and dailyVisits (daily visits for
// the last two weeks, oldest first).
//
// Ranking idea
// ------------
// A game breaks out when it passes 100,000 total visits within the next
// month, and only games below 25,000 total visits may be listed. The
// naive signals (mean daily visits, or the biggest single day) are
// fooled by one viral spike, so the forecast is built on the SUSTAINED
// rate: the median of the most recent 7 days. A game is listed only
// when its sustained rate, damped by its week-over-week trend, would
// still carry it to 100k in 30 days; when at least half of the recent
// 7 days individually clear the daily rate the gap requires (it is up
// on most days, not one day); and when it is not collapsing versus the
// prior week. Ranking is by projected headroom, weighted by how
// consistently the game clears its required rate, with small
// engagement multipliers from the favorites rate and the average
// session length. When nothing passes the gates the output is empty:
// a quiet week, or a week where every spike is a one-day wonder, earns
// no picks rather than guesses.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TARGET_TOTAL = 100000;
const ELIGIBLE_MAX_TOTAL = 25000;
const HORIZON_DAYS = 30;
const MAX_PICKS = 10;

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function pickField(o: Record<string, unknown>, names: string[]): unknown {
  for (const n of names) {
    const v = o[n];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

function dailySeries(v: unknown): number[] | null {
  if (Array.isArray(v)) {
    const out: number[] = [];
    for (const x of v) {
      const n = num(x);
      if (n !== null && n >= 0) out.push(n);
    }
    return out.length > 0 ? out : null;
  }
  if (v !== null && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    const keys = Object.keys(rec);
    // Day keys are usually numeric ("1".."14"): sort them numerically so
    // day 10 does not land before day 2 (lexicographic order would put
    // the most-recent-7 window on the wrong days). Non-numeric keys keep
    // plain lexicographic order.
    const allNumeric = keys.length > 0 && keys.every((k) => k.trim() !== "" && Number.isFinite(Number(k)));
    const sorted = allNumeric
      ? keys.slice().sort((a, b) => Number(a) - Number(b))
      : keys.sort();
    const out: number[] = [];
    for (const k of sorted) {
      const n = num(rec[k]);
      if (n !== null && n >= 0) out.push(n);
    }
    return out.length > 0 ? out : null;
  }
  return null;
}

function median(xs: number[]): number {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

interface Game {
  id: string;
  total: number;
  favorites: number | null;
  sessionMinutes: number | null;
  ageDays: number | null;
  daily: number[] | null;
}

function toGame(raw: unknown, fallbackId?: string): Game | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const idRaw = pickField(o, ["id", "gameId", "game_id", "universeId", "universe_id", "placeId", "place_id"]);
  let id: string | null = null;
  if (idRaw !== undefined && idRaw !== null && String(idRaw).trim() !== "") id = String(idRaw);
  else if (fallbackId !== undefined && fallbackId !== "") id = fallbackId;
  if (id === null) return null;

  const total = num(pickField(o, ["totalVisits", "total_visits", "visits", "total", "visitCount", "visit_count"]));
  if (total === null || total < 0) return null;

  const favorites = num(pickField(o, ["favorites", "favourites", "favoriteCount", "favorite_count", "favs", "favCount"]));
  const sessionRaw = num(pickField(o, [
    "avgSessionLength", "averageSessionLength", "average_session_length",
    "avg_session_length", "sessionLength", "session_length",
    "avgSessionMinutes", "averageSessionMinutes",
  ]));
  // Units are ambiguous (seconds vs minutes): > 60 is read as seconds.
  const sessionMinutes =
    sessionRaw === null ? null : sessionRaw > 60 ? sessionRaw / 60 : sessionRaw;
  const ageDays = num(pickField(o, [
    "daysSinceRelease", "days_since_release", "ageDays", "age_days", "daysOld", "age",
  ]));
  const daily = dailySeries(pickField(o, [
    "dailyVisits", "daily_visits", "visitsLast14Days", "last14Days", "last_14_days",
    "dailyVisitsLast14Days", "daily", "history", "visitsByDay", "dailyVisits14",
  ]));
  return { id, total, favorites, sessionMinutes, ageDays, daily };
}

function collectGames(parsed: unknown): Game[] {
  const games: Game[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown, fallbackId?: string): void => {
    const g = toGame(raw, fallbackId);
    if (g !== null && !seen.has(g.id)) {
      seen.add(g.id);
      games.push(g);
    }
  };
  if (Array.isArray(parsed)) {
    for (const item of parsed) add(item);
    return games;
  }
  if (parsed !== null && typeof parsed === "object") {
    const o = parsed as Record<string, unknown>;
    for (const key of ["games", "snapshot", "data", "records", "entries", "results", "items"]) {
      if (Array.isArray(o[key])) {
        for (const item of o[key] as unknown[]) add(item);
        return games;
      }
    }
    // Map from id to record.
    let mapped = 0;
    for (const k of Object.keys(o).sort()) {
      const before = games.length;
      add(o[k], k);
      if (games.length > before) mapped++;
    }
    if (mapped > 0) return games;
  }
  return games;
}

function parseSnapshot(text: string): Game[] {
  const clean = text.replace(/^\uFEFF/, "").trim();
  if (clean === "") return [];
  try {
    return collectGames(JSON.parse(clean));
  } catch {
    // Newline-delimited JSON fallback: one game object per line.
    const games: Game[] = [];
    const seen = new Set<string>();
    for (const line of clean.split(/\r?\n/)) {
      const t = line.trim();
      if (t === "") continue;
      try {
        const g = toGame(JSON.parse(t));
        if (g !== null && !seen.has(g.id)) {
          seen.add(g.id);
          games.push(g);
        }
      } catch {
        // Skip the unparseable line.
      }
    }
    return games;
  }
}

interface Scored {
  id: string;
  score: number;
  sustained: number;
  total: number;
}

function scoreGame(g: Game): Scored | null {
  // Rule: only games below 25,000 total visits may appear.
  if (g.total >= ELIGIBLE_MAX_TOTAL) return null;

  // Sustained daily rate. With a daily series, use the median of the
  // most recent 7 days (a single spike cannot inflate a median). Without
  // one, fall back to the lifetime average, but demand a wider margin.
  let sustained: number;
  let recent: number[] = [];
  let prior: number[] | null = null;
  let hasSeries = false;
  if (g.daily !== null && g.daily.length > 0) {
    hasSeries = true;
    const series = g.daily.slice(-14);
    recent = series.slice(-7);
    prior = series.length > 7 ? series.slice(0, series.length - 7) : null;
    sustained = median(recent);
  } else {
    const age = g.ageDays !== null && g.ageDays > 0 ? g.ageDays : 1;
    sustained = g.total / age;
  }

  const gap = TARGET_TOTAL - g.total;
  const requiredDaily = gap / HORIZON_DAYS;
  if (!(requiredDaily > 0)) return null;

  // Gate 1: the sustained rate alone must bridge the gap.
  if (sustained < requiredDaily) return null;

  // Trend: recent-week median vs prior-week median (neutral when there
  // is no prior week). Damped so a hot week cannot extrapolate wildly
  // and a cooling game is marked down.
  let trend = 1;
  if (prior !== null && prior.length > 0) {
    const priorMed = median(prior);
    if (priorMed > 0) trend = median(recent) / priorMed;
  }
  const dampedTrend = clamp(trend, 0.5, 1.15);

  // Gate 2: the damped projection must still reach the target.
  const projected = g.total + HORIZON_DAYS * sustained * dampedTrend;
  const margin = hasSeries ? 1.0 : 1.15;
  if (projected < TARGET_TOTAL * margin) return null;

  // Gate 3: not collapsing week over week.
  if (trend < 0.7) return null;

  // Gate 4 (series only): the required rate must be cleared on most
  // recent days, not carried by one spike.
  let consistency = 1;
  if (hasSeries && recent.length > 0) {
    let daysAbove = 0;
    for (const d of recent) if (d >= requiredDaily) daysAbove++;
    consistency = daysAbove / recent.length;
    // At least half the recent days must clear the required rate, but the
    // bar can never exceed the number of days observed: with a 1-day
    // series the old Math.max(2, ...) demanded 2 days above the rate and
    // made the gate impossible to pass. For 3+ days this is unchanged
    // (ceil(n/2), at least 2).
    const need = Math.min(recent.length, Math.max(1, Math.ceil(recent.length / 2)));
    if (daysAbove < need) return null;
  }

  // Engagement multipliers (small, so a missing field cannot sink a
  // strong growth story; every game without the field gets the same
  // neutral value and ranking is unaffected).
  let engagement = 1;
  if (g.favorites !== null && g.total > 0) {
    const favRate = clamp(g.favorites / g.total, 0, 0.2);
    engagement = 0.85 + 0.15 * Math.min(favRate / 0.05, 1);
  }
  let sessionFactor = 1;
  if (g.sessionMinutes !== null && g.sessionMinutes > 0) {
    sessionFactor = 0.7 + 0.3 * clamp(g.sessionMinutes / 8, 0, 1);
  }

  const headroom = projected / TARGET_TOTAL;
  const score =
    headroom *
    (0.5 + 0.5 * consistency) *
    engagement *
    sessionFactor *
    Math.min(trend, 1.2);

  return { id: g.id, score, sustained, total: g.total };
}

function readStdinIfPiped(): string | null {
  if (process.stdin.isTTY) return null;
  try {
    const buf = readFileSync(0, "utf-8");
    return buf.trim() === "" ? null : buf;
  } catch {
    return null;
  }
}

function readInputFile(): { text: string; base: string } | null {
  const dir = process.env.MAKEFUN_INPUT_DIR || "/input";
  try {
    if (!existsSync(dir)) return null;
    const names = readdirSync(dir)
      .filter((n) => n.endsWith(".in") || n.endsWith(".json"))
      .sort();
    if (names.length === 0) return null;
    const name = names[0];
    const text = readFileSync(join(dir, name), "utf-8");
    if (text.trim() === "") return null;
    const base = name.endsWith(".in") ? name.slice(0, -3) : name.replace(/\.json$/, "");
    return { text, base };
  } catch {
    return null;
  }
}

function main(): void {
  let text: string | null = null;
  let outBase = "";
  const fromStdin = readStdinIfPiped();
  if (fromStdin !== null) {
    text = fromStdin;
  } else {
    const fromFile = readInputFile();
    if (fromFile !== null) {
      text = fromFile.text;
      outBase = fromFile.base;
    }
  }

  let ids: string[] = [];
  if (text !== null) {
    const games = parseSnapshot(text);
    const scored: Scored[] = [];
    for (const g of games) {
      const s = scoreGame(g);
      if (s !== null) scored.push(s);
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.sustained !== a.sustained) return b.sustained - a.sustained;
      if (b.total !== a.total) return b.total - a.total;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    ids = scored.slice(0, MAX_PICKS).map((s) => s.id);
  }

  const out = ids.length > 0 ? ids.join("\n") + "\n" : "";
  process.stdout.write(out);

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  try {
    if (existsSync(outDir)) {
      const fileName = outBase === "" ? ".out" : outBase + ".out";
      writeFileSync(join(outDir, fileName), out, { mode: 0o644 });
    }
  } catch {
    // Stdout already carries the answer; a missing /output is not fatal.
  }
}

main();
