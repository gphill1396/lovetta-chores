/* Lovetta chores — one-file React/TypeScript app for Grant and Cass.
 *
 * Static site on GitHub Pages. Shared state lives as JSON in the private
 * lovetta-chores-data repo, read and written with the GitHub contents API.
 * See CLAUDE.md for the data model and conventions.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import seedHouse from "../seed/house.json";
import seedSettings from "../seed/settings.json";
import seedLog from "../seed/log.json";
import seedProjects from "../seed/projects.json";
import seedLists from "../seed/lists.json";
import seedPlans from "../seed/plans.json";
import seedActivity from "../seed/activity.json";

/* ================================================================== types */

type Person = "grant" | "cass";
type Owner = Person | "both";
type Freq = "weekly" | "monthly" | "seasonal";
type Zone = "A" | "B" | "shared";
type Size = "S" | "M" | "L" | "XL";

interface Room { id: string; name: string; area: string; zone: Zone; fixedOwner: Owner; pinned?: boolean }
interface Chore {
  id: string;
  title: string;
  room: string;
  freq: Freq;
  prn?: boolean;
  months?: number[];
  owner?: Owner;
  note?: string;
  /** Agreed "done means…" standard (Fair Play's minimum standard of care). */
  standard?: string;
  standardBy?: Person;
  standardAt?: string;
  /** Legacy 1 quick / 2 medium / 3 big. Superseded by `size`; read via choreSize(). */
  effort?: 1 | 2 | 3;
  size?: Size;
  /** Split a room's chores between you: overrides the room's side / keep-rooms owner. */
  zone?: Zone;
  fixedOwner?: Owner;
}
interface House { version: number; rooms: Room[]; chores: Chore[] }
interface Settings {
  version: number;
  mode: "rotate" | "fixed";
  rotation: { anchorWeek: string; anchorMonth: string; zoneAStarts: Person };
  colors?: Partial<Record<Person, string>>;
  lastCheckin?: { at: string; by: Person; week: string };
  lastMonthCheckin?: { at: string; by: Person; month: string };
  /** Rough minutes per weekday (index 0 = Sunday) each person has for house stuff. */
  budgets?: Partial<Record<Person, number[]>>;
}
interface DoneMark { by: Person; at: string }
interface Log { version: number; done: Record<string, DoneMark> }
type Status = "todo" | "doing" | "done";
interface Project {
  id: string; task: string; category: string; priority: number; effort: number; lead: Owner; status: Status;
  start?: string; cost?: string; notes?: string; links?: string; doneAt?: string; doneBy?: Person;
  /** Legacy weekKey from the first check-in version; read via projWeek(). */
  focus?: string;
  /** Planning: specific days (an XL job can span several), a week, a month. */
  days?: string[];
  week?: string;
  month?: string;
  /** "Worked on it" entries for big projects. */
  sessions?: { by: Person; at: string; day: string }[];
  /** S/M/L/XL. Falls back to the sheet's 1–5 effort (1 = hardest); read via projectSize(). */
  size?: Size;
}
interface Projects { version: number; projects: Project[] }
interface ListItem { id: string; text: string; done: boolean; by?: Person; at?: string }
interface List { id: string; name: string; items: ListItem[] }
interface Lists { version: number; lists: List[] }
/** Per chore-instance plan, keyed "<period>|<choreId>" like the log. */
interface Plan {
  day?: string;                 // yyyy-mm-dd it's planned for
  dayBy?: Person;
  owner?: Person;               // covering for this period only (a trade)
  skip?: { by: Person; reason: string; at: string };
}
interface Plans { version: number; items: Record<string, Plan> }
type RefType = "chore" | "project" | "item";
interface Ref { type: RefType; id: string; title: string; period?: string; list?: string }
type Kind = "note" | "request" | "kudos" | "nudge" | "skip" | "standard" | "took" | "checkin";
interface Activity {
  id: string; at: string; by: Person; kind: Kind;
  ref?: Ref; text?: string; to?: Person;
  status?: "open" | "accepted" | "declined"; permanent?: boolean; answeredAt?: string; editedAt?: string;
}
interface ActivityFile { version: number; items: Activity[] }

interface Data {
  house: House; settings: Settings; log: Log; projects: Projects; lists: Lists; plans: Plans; activity: ActivityFile;
}
type FileName = keyof Data;
const FILES: FileName[] = ["house", "settings", "log", "projects", "lists", "plans", "activity"];
const SEED: Data = {
  house: seedHouse as House, settings: seedSettings as Settings, log: seedLog as Log,
  projects: seedProjects as Projects, lists: seedLists as Lists, plans: seedPlans as Plans,
  activity: seedActivity as ActivityFile,
};

interface Config { me?: Person; mode?: "github" | "local"; repo: string; branch: string; token: string }

/* ================================================================ people */

const NAME: Record<Owner, string> = { grant: "Grant", cass: "Cass", both: "Together" };
const other = (p: Person): Person => (p === "grant" ? "cass" : "grant");
const ink = (o: Owner) => `var(--${o})`;
const isFor = (owner: Owner, p: Person) => owner === p || owner === "both";

const INKS = [
  { id: "blue", name: "Blue", light: "#2457A6", dark: "#8FB3EE" },
  { id: "oxblood", name: "Oxblood", light: "#8A2433", dark: "#E8949F" },
  { id: "forest", name: "Forest", light: "#2E6B45", dark: "#8FCBA2" },
  { id: "plum", name: "Plum", light: "#6B3A8E", dark: "#C8A3E6" },
  { id: "teal", name: "Teal", light: "#17707A", dark: "#7FCFD6" },
  { id: "rust", name: "Rust", light: "#A04A12", dark: "#F0A36B" },
  { id: "rose", name: "Rose", light: "#B0466C", dark: "#F2A0BC" },
];
const DEFAULT_INK: Record<Person, string> = { grant: "blue", cass: "oxblood" };

/* =============================================================== storage */

const lsGet = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
/** Same, but says whether it worked. */
const lsKeep = (k: string, v: string): boolean => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
const lsDel = (k: string) => { try { localStorage.removeItem(k); } catch { /* private mode */ } };
const lsJson = <T,>(k: string): T | null => { try { return JSON.parse(lsGet(k) ?? "null"); } catch { return null; } };

const CONFIG_KEY = "lc:config";
const DEFAULT_CONFIG: Config = { repo: "gphill1396/lovetta-chores-data", branch: "main", token: "" };
function loadConfig(): Config {
  try { const raw = lsGet(CONFIG_KEY); return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG }; }
  catch { return { ...DEFAULT_CONFIG }; }
}
const saveConfig = (c: Config) => lsSet(CONFIG_KEY, JSON.stringify(c));
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/* ---------------------------------------------------------------- changes
 * Every change is turned into a short list of edits ("set this field", "add this item"), so it can wait on
 * the phone while there's no signal, survive a restart, and be applied on top of whatever the other phone
 * saved in the meantime without touching anything else. */

/** A step into the data: a key, or `{is}` for the list item whose id (or day, for work sessions) matches. */
type Step = string | { by: "id" | "day"; is: string };
type Edit =
  | { op: "set"; path: Step[]; v: unknown; was?: unknown; fresh?: boolean } // fresh: there was nothing here before
  | { op: "del"; path: Step[]; was?: any }
  | { op: "add"; path: Step[]; v: any; by: "id" | "day"; at?: number } // at: place in the list, else the end
  | { op: "days"; path: Step[]; add: string[]; del: string[] };
interface Change { id: string; name: FileName; message: string; edits: Edit[] }
/** Each data file remembers the last changes saved into it, so one that did save, but whose answer got lost, isn't
 *  applied a second time over something newer. */
function applyOnce<T>(d: T, c: Change): T {
  const f = d as T & { applied?: string[] };
  if (f.applied?.includes(c.id)) return d;
  const before = JSON.stringify(d);
  applyEdits(d, c.edits, c.name, true);
  if (JSON.stringify(d) !== before) f.applied = [...(f.applied ?? []), c.id].slice(-200);
  return d;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function keyedBy(a: unknown[], b: unknown[]): "id" | "day" | null {
  const all = [...a, ...b];
  if (!all.length) return null;
  for (const k of ["id", "day"] as const) if (all.every((x) => isObj(x) && typeof x[k] === "string")) return k;
  return null;
}
/** What changed between two versions of the same file. */
function diff(a: unknown, b: unknown, path: Step[] = []): Edit[] {
  if (same(a, b)) return [];
  if (Array.isArray(a) && Array.isArray(b)) {
    const by = keyedBy(a, b);
    if (by) {
      const A = new Map(a.map((x: any) => [x[by] as string, x])), B = new Map(b.map((x: any) => [x[by] as string, x]));
      return [
        ...a.filter((x: any) => !B.has(x[by])).map((x: any): Edit => ({ op: "del", path: [...path, { by, is: x[by] }], was: x })),
        ...b.flatMap((x: any, i): Edit[] => A.has(x[by]) ? diff(A.get(x[by]), x, [...path, { by, is: x[by] }]) : [{ op: "add", path, v: x, by, at: i < b.length - 1 ? i : undefined }]),
      ];
    }
    if ([...a, ...b].length && [...a, ...b].every((x) => typeof x === "string")) {
      return [{ op: "days", path, add: b.filter((x) => !a.includes(x)), del: a.filter((x) => !b.includes(x)) }];
    }
    return [{ op: "set", path, v: b }];
  }
  if (isObj(a) && isObj(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k): Edit[] => {
      const x = a[k], y = b[k], at = [...path, k];
      if (y === undefined && Array.isArray(x) && !x.length) return [];
      // A list the app drops once it's empty: take out what was in it, not what the other phone added since.
      if (y === undefined && Array.isArray(x) && x.length && (keyedBy(x, []) || x.every((z) => typeof z === "string"))) return diff(x, [], at);
      if (y === undefined) return x === undefined ? [] : [{ op: "del", path: at, was: x }];
      if (x === undefined) return isObj(y) ? diff({}, y, at) : Array.isArray(y) ? diff([], y, at) : [{ op: "set", path: at, v: y, fresh: true }];
      return diff(x, y, at);
    });
  }
  return [{ op: "set", path, v: b, was: typeof a === "object" ? undefined : a }];
}
/** The last version of anything deleted, as the data repo had it, so undo brings back what was really there. */
const lastRemoved = new Map<string, any>();
const asRemoved = <T extends { id: string }>(x: T): T => clone(lastRemoved.get(x.id) ?? x);
/** Applies edits to `d` in place. Anything about an item the other phone has deleted is skipped. */
function applyEdits<T>(d: T, edits: Edit[], name: FileName, saving = false): T {
  // Taking back a work day that turns out to be the other person's: leave the project's status alone too.
  const theirDay = new Set<string>();
  if (name === "projects") for (const e of edits) {
    const last = e.path[e.path.length - 1], proj = e.path[1];
    if (e.op !== "del" || typeof last === "string" || last.by !== "day" || typeof proj === "string") continue;
    const y = (d as any).projects?.find((x: any) => x?.id === proj.is)?.sessions?.find((x: any) => x?.day === last.is);
    if (y && y.at !== e.was?.at) theirDay.add(proj.is);
  }
  for (const e of edits) {
    const last = e.path[e.path.length - 1];
    let at: any = d, parent: any, key: Step | undefined;
    const walk = e.op === "set" || e.op === "del" ? e.path.slice(0, -1) : e.path;
    walk.forEach((step, i) => {
      if (at === undefined) return;
      parent = at; key = step;
      if (typeof step !== "string") { at = Array.isArray(at) ? at.find((x: any) => x?.[step.by] === step.is) : undefined; return; }
      if (at[step] === undefined) {
        if (e.op === "del") { at = undefined; return; }
        const next = i + 1 < walk.length ? walk[i + 1] : e.op === "set" ? last : null;
        at[step] = next !== null && typeof next === "string" ? {} : [];
      }
      at = at[step];
    });
    if (at === undefined || at === null) continue;
    if (e.op === "set") {
      // Whoever checked a chore off first keeps the credit.
      if (name === "log" && e.fresh && at[last as string] !== undefined) continue;
      if (name === "projects" && last === "status") {
        if (e.was === "todo" && e.v === "doing" && at.status !== "todo") continue; // the other person already moved it on
        if (e.was === "doing" && e.v === "todo" && theirDay.has(at.id)) continue;
      }
      at[last as string] = e.v;
    } else if (e.op === "del") {
      if (typeof last !== "string") { 
        const i = Array.isArray(at) ? at.findIndex((x: any) => x?.[last.by] === last.is) : -1;
        if (i < 0) continue;
        if (name === "lists" && e.was?.done && at[i].done === false) continue;    // unchecked since: it's needed again
        if (last.by === "day" && e.was && at[i].at !== e.was.at) continue;        // the other person's work day
        if (saving) lastRemoved.set(last.is, clone(at[i]));
        at.splice(i, 1);
        if (last.by === "day" && !at.length && typeof key === "string") delete parent[key];
      }
      else if (name === "log" && at[last] !== undefined && !same(at[last], e.was)) continue; // someone else's check mark
      else if (name === "plans" && isObj(at[last]) && isObj(e.was)) {
        // Take out only what this phone saw; the other one may have added a day, a skip or an "I'll do it" since.
        const now = at[last], was = e.was as Record<string, unknown>;
        for (const k of Object.keys(was)) if (same(now[k], was[k])) delete now[k];
        if (!now.day && last !== "skip") delete now.dayBy;
        if (!Object.keys(now).length) delete at[last];
      }
      else delete at[last];
    } else if (Array.isArray(at)) {
      if (e.op === "add") { if (!at.some((x: any) => x?.[e.by] === e.v[e.by])) at.splice(Math.min(e.at ?? at.length, at.length), 0, e.v); }
      else { const next = [...new Set([...at.filter((x: string) => !e.del.includes(x)), ...e.add])].sort(); at.splice(0, at.length, ...next); if (!next.length && typeof key === "string") delete parent[key]; }
    }
  }
  return d;
}
/** Puts the fields that differ between `was` and `now` (a form before and after) onto `x`. */
function mergeForm<T extends object>(x: T, was: T, now: T) {
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)]) as Set<keyof T>) {
    if (same(was[k], now[k])) continue;
    if (now[k] === undefined) delete x[k]; else x[k] = clone(now[k]);
  }
}

interface Store {
  kind: "github" | "local";
  load<K extends FileName>(name: K, fresh?: boolean): Promise<Data[K]>;
  save<K extends FileName>(name: K, mutate: (d: Data[K]) => Data[K], message: string): Promise<Data[K]>;
}

class LocalStore implements Store {
  kind = "local" as const;
  async load<K extends FileName>(name: K): Promise<Data[K]> {
    const raw = lsGet("lc:data:" + name);
    return raw ? JSON.parse(raw) : clone(SEED[name]);
  }
  async save<K extends FileName>(name: K, mutate: (d: Data[K]) => Data[K]): Promise<Data[K]> {
    const next = mutate(await this.load(name));
    lsSet("lc:data:" + name, JSON.stringify(next));
    return next;
  }
}

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

function b64encode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b: string): string {
  const bin = atob(b.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** data/<name>.json in the data repo. Writes re-read and re-apply the
 *  mutation on a sha conflict, so every mutation must be an idempotent set. */
class GitHubStore implements Store {
  kind = "github" as const;
  private sha: Partial<Record<FileName, string>> = {};
  private etag: Partial<Record<FileName, string>> = {};
  private cache: Partial<Data> = {};
  private puts: Partial<Record<FileName, number>> = {};
  /** Versions this phone replaced moments ago. GitHub can still answer with one of them for a little while. */
  private replaced = new Map<string, number>();
  constructor(private cfg: Config) {}
  private url(name: FileName) {
    const ref = this.cfg.branch ? `?ref=${encodeURIComponent(this.cfg.branch)}` : "";
    return `https://api.github.com/repos/${this.cfg.repo}/contents/data/${name}.json${ref}`;
  }
  private headers(extra: Record<string, string> = {}) {
    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.cfg.token.trim()}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...extra,
    };
  }
  async load<K extends FileName>(name: K, fresh = false, tries = 0): Promise<Data[K]> {
    const puts = this.puts[name] ?? 0;
    const h: Record<string, string> = {};
    if (!fresh && this.etag[name] && this.cache[name]) h["If-None-Match"] = this.etag[name]!;
    const res = await ask(this.url(name), { headers: this.headers(h), cache: "no-store" });
    if (res.status === 304) return this.cache[name] as Data[K];
    if (res.status === 404) {
      // The file was here a moment ago, so this is GitHub or the token, not a missing file. Never write starter data over it.
      if (this.sha[name]) throw await httpError(res);
      const seeded = clone(SEED[name]);
      try { await this.put(name, seeded, `Set up ${name}.json`); }
      catch (e) {
        // The other phone created it a moment ago, or the repo was busy; read it again.
        if (e instanceof HttpError && (e.status === 409 || e.status === 422) && tries < 5) { await pause(150 * (tries + 1)); return this.load(name, true, tries + 1); }
        throw e;
      }
      return seeded;
    }
    if (!res.ok) throw await httpError(res);
    const body = await res.json();
    const data = JSON.parse(b64decode(body.content)) as Data[K];
    // A save finished while this was on its way, so what it says is already out of date.
    if (puts !== (this.puts[name] ?? 0)) return this.cache[name] as Data[K];
    if (!fresh && this.cache[name] && body.sha !== this.sha[name] && Date.now() - (this.replaced.get(name + body.sha) ?? 0) < 15_000) return this.cache[name] as Data[K];
    this.sha[name] = body.sha;
    const et = res.headers.get("ETag");
    if (et) this.etag[name] = et;
    (this.cache as any)[name] = data;
    return data;
  }
  private async put<K extends FileName>(name: K, data: Data[K], message: string) {
    const body: Record<string, unknown> = { message, content: b64encode(JSON.stringify(data, null, 1) + "\n") };
    if (this.sha[name]) body.sha = this.sha[name];
    if (this.cfg.branch) body.branch = this.cfg.branch;
    const res = await ask(this.url(name).split("?")[0], {
      method: "PUT", headers: this.headers({ "Content-Type": "application/json" }), body: JSON.stringify(body),
    });
    if (!res.ok) throw await httpError(res);
    const out = await res.json();
    if (this.sha[name]) this.replaced.set(name + this.sha[name], Date.now());
    this.sha[name] = out.content.sha;
    delete this.etag[name];
    (this.cache as any)[name] = data;
    this.puts[name] = (this.puts[name] ?? 0) + 1;
  }
  async save<K extends FileName>(name: K, mutate: (d: Data[K]) => Data[K], message: string): Promise<Data[K]> {
    let lastErr: unknown;
    let cached = !!this.cache[name];
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 1) await pause(200 * attempt);
      let current = cached ? (this.cache[name] as Data[K]) : await this.load(name, true);
      let next = mutate(clone(current));
      // Already there (say the last try did save, but the answer got lost)? Make sure, then skip the extra commit.
      if (cached && same(next, current)) { current = await this.load(name, true); next = mutate(clone(current)); }
      cached = false;
      if (same(next, current)) return current;
      try { await this.put(name, next, message); return next; }
      catch (e) {
        lastErr = e;
        if (e instanceof HttpError && (e.status === 409 || e.status === 422)) continue;
        throw e;
      }
    }
    throw lastErr;
  }
}

/** fetch with a time limit, so one request that never answers can't hold up every later save. */
async function ask(url: string, init: RequestInit): Promise<Response> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 20_000);
  try {
    const res = await fetch(url, { ...init, signal: stop.signal });
    const body = res.status === 304 || res.status === 204 ? null : await res.text();
    return new Response(body, { status: res.status, headers: res.headers });
  } catch (e) { throw e instanceof TypeError ? e : new TypeError("No answer"); }
  finally { clearTimeout(timer); }
}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function httpError(res: Response): Promise<HttpError> {
  let detail = "";
  try { detail = (await res.json()).message || ""; } catch { /* ignore */ }
  const hint =
    res.status === 401 ? "GitHub didn't accept the token. Paste a new one in Settings → Sync." :
    res.status === 403 ? "The token can't write to the data repo. It needs Contents: read and write." :
    res.status === 404 ? "Couldn't find the data repo. Check the repo name and that the token includes it." :
    `GitHub returned ${res.status}${detail ? `: ${detail}` : ""}. Try again in a minute.`;
  return new HttpError(res.status, hint);
}

/* ================================================================ dates */

const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
function mondayOf(d: Date): Date { return addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7)); }
const weekDays = (d: Date) => Array.from({ length: 7 }, (_, i) => addDays(mondayOf(d), i));
const weekIndex = (d: Date) => { const m = mondayOf(d); return Math.round(Date.UTC(m.getFullYear(), m.getMonth(), m.getDate()) / (7 * 864e5)); };
const monthIndex = (d: Date) => d.getFullYear() * 12 + d.getMonth();
const weekKey = (d: Date) => "W" + dayKey(mondayOf(d));
const monthKey = (d: Date) => `M${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const periodKey = (freq: Freq, d: Date) => (freq === "weekly" ? weekKey(d) : monthKey(d));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const fmtShort = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
function when(iso: string, now: Date): string {
  const d = new Date(iso);
  const diff = Math.round((parseDay(dayKey(now)).getTime() - parseDay(dayKey(d)).getTime()) / 864e5);
  const t = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (diff === 0) return `today ${t}`;
  if (diff === 1) return `yesterday ${t}`;
  if (diff < 7) return DAYS[d.getDay()];
  return fmtShort(d);
}
function periodStart(key: string): Date | null {
  if (key.startsWith("W")) return parseDay(key.slice(1));
  if (key.startsWith("M")) { const [y, m] = key.slice(1).split("-").map(Number); return new Date(y, m - 1, 1); }
  return null;
}

/* ============================================================ ownership */

function rotationSide(settings: Settings, freq: Freq, now: Date): Person {
  const r = settings.rotation;
  const diff = freq === "weekly"
    ? weekIndex(now) - weekIndex(parseDay(r.anchorWeek))
    : monthIndex(now) - monthIndex(parseDay(r.anchorMonth + "-01"));
  return ((diff % 2) + 2) % 2 === 0 ? r.zoneAStarts : other(r.zoneAStarts);
}
function roomOwner(room: Room | undefined, settings: Settings, freq: Freq, now: Date): Owner {
  if (!room) return "both";
  if (room.pinned || settings.mode === "fixed") return room.fixedOwner;
  if (room.zone === "shared") return "both";
  const a = rotationSide(settings, freq, now);
  return room.zone === "A" ? a : other(a);
}
function baseOwner(c: Chore, rooms: Map<string, Room>, settings: Settings, now: Date): Owner {
  if (c.owner) return c.owner;
  const room = rooms.get(c.room);
  if (!room || (!c.zone && !c.fixedOwner)) return roomOwner(room, settings, c.freq, now);
  return roomOwner({ ...room, zone: c.zone ?? room.zone, fixedOwner: c.fixedOwner ?? room.fixedOwner }, settings, c.freq, now);
}
/** Seasonal chores need months; weekly/monthly chores can optionally be limited to some months (mowing). */
const isDue = (c: Chore, now: Date) => c.months?.length ? c.months.includes(now.getMonth() + 1) : c.freq !== "seasonal";
function monthRange(ms: number[]): string {
  const sorted = [...ms].sort((a, b) => a - b);
  const contiguous = sorted.every((m, i) => i === 0 || m === sorted[i - 1] + 1);
  return contiguous && sorted.length > 2 ? `${MONTHS[sorted[0] - 1]}–${MONTHS[sorted[sorted.length - 1] - 1]}` : sorted.map((m) => MONTHS[m - 1]).join(", ");
}
const SIZES: Size[] = ["S", "M", "L", "XL"];
const SIZE_WEIGHT: Record<Size, number> = { S: 1, M: 2, L: 4, XL: 8 };
const SIZE_HINT: Record<Size, string> = { S: "15 min or less", M: "15 to 60 min", L: "1 to 4 hours", XL: "A day or a weekend" };
const choreSize = (c: Chore): Size => c.size ?? (c.effort === 1 ? "S" : c.effort === 3 ? "L" : "M");
const projectSize = (p: Project): Size => p.size ?? (p.effort >= 5 ? "S" : p.effort === 4 ? "M" : p.effort === 3 ? "L" : "XL");
const effortFromSize: Record<Size, number> = { S: 5, M: 4, L: 3, XL: 2 };
type Fit = "any" | Size;
const FITS: { value: Fit; label: string }[] = [
  { value: "any", label: "Any" }, { value: "S", label: "15 min" }, { value: "M", label: "1 hr" },
  { value: "L", label: "Afternoon" }, { value: "XL", label: "Weekend" },
];
const fits = (size: Size, fit: Fit) => fit === "any" || SIZE_WEIGHT[size] <= SIZE_WEIGHT[fit];
function sizeTally(sizes: Size[]): string {
  return SIZES.filter((z) => sizes.includes(z)).map((z) => `${sizes.filter((x) => x === z).length} ${z}`).join(", ");
}

const SIZE_MIN: Record<Size, number> = { S: 15, M: 40, L: 150, XL: 360 };
/** Defaults, Sun..Sat. Grant's follow his routine (Thursday is Miamisburg + lessons + DGH, Wednesday is D&D). */
const DEFAULT_BUDGET: Record<Person, number[]> = { grant: [90, 60, 60, 30, 0, 60, 180], cass: [120, 45, 45, 15, 45, 45, 180] };
const BUDGET_OPTIONS = [0, 15, 30, 45, 60, 90, 120, 180, 240, 360];
const budgetOf = (s: Settings, p: Person) => s.budgets?.[p] ?? DEFAULT_BUDGET[p];
const budgetFor = (s: Settings, p: Person, day: string) => budgetOf(s, p)[parseDay(day).getDay()] ?? 0;
function fmtMin(m: number): string {
  const r = Math.round(m);
  if (r < 60) return `${r}m`;
  const h = Math.floor(r / 60), mm = r % 60;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}
const projWeek = (p: Project) => p.week ?? p.focus;
const isBig = (z: Size) => z === "L" || z === "XL";
const dayLabel = (day: string, now: Date) => (day === dayKey(now) ? "Today" : DAYS[parseDay(day).getDay()]);
const monthName = (mk: string) => MONTHS_LONG[Number(mk.slice(6, 8)) - 1] ?? "";

/** Where a project sits in time, relative to `now`. Unfinished plans roll forward, never vanish. */
interface ProjInfo {
  open: boolean; thisWeek: boolean; thisMonth: boolean; carriedWeek: boolean; carriedMonth: boolean;
  daysThisWeek: string[]; future: string[]; overdueDay?: string;
}
function projInfo(p: Project, now: Date): ProjInfo {
  const today = dayKey(now), wk = weekKey(now), mk = monthKey(now);
  const ws = dayKey(mondayOf(now)), we = dayKey(addDays(mondayOf(now), 6));
  const days = p.days ?? [];
  const daysThisWeek = days.filter((d) => d >= ws && d <= we);
  const future = days.filter((d) => d >= today);
  const open = p.status !== "done";
  const w = projWeek(p);
  const stale = future.length === 0 && daysThisWeek.length === 0;
  const carriedWeek = open && stale && ((!!w && w < wk) || days.some((d) => d < ws));
  const thisWeek = open && (w === wk || daysThisWeek.length > 0 || carriedWeek);
  const carriedMonth = open && !thisWeek && future.length === 0 && !!p.month && p.month < mk;
  const thisMonth = open && (p.month === mk || thisWeek || carriedMonth || days.some((d) => d >= today && `M${d.slice(0, 7)}` === mk));
  const past = daysThisWeek.filter((d) => d < today).sort();
  const overdueDay = open && future.length === 0 && past.length ? past[past.length - 1] : undefined;
  return { open, thisWeek, thisMonth, carriedWeek, carriedMonth, daysThisWeek, future, overdueDay };
}

/** Minutes planned per day per person: chores with a day plus projects spread over their days. */
type Loads = Map<string, Record<Person, number>>;
function computeLoads(data: Data, inst: (c: Chore, at?: Date) => Inst): Loads {
  const loads: Loads = new Map();
  const chores = new Map(data.house.chores.map((c) => [c.id, c]));
  const add = (day: string, o: Owner, m: number) => {
    const cur = loads.get(day) ?? { grant: 0, cass: 0 };
    if (o !== "cass") cur.grant += m;
    if (o !== "grant") cur.cass += m;
    loads.set(day, cur);
  };
  for (const [k, plan] of Object.entries(data.plans.items)) {
    if (!plan.day || plan.skip) continue;
    const c = chores.get(k.split("|")[1]);
    if (!c) continue;
    const i = inst(c, parseDay(plan.day));
    if (i.key !== k) continue;
    add(plan.day, i.owner, SIZE_MIN[choreSize(c)]);
  }
  for (const p of data.projects.projects) {
    const days = p.days ?? [];
    if (!days.length) continue;
    const per = SIZE_MIN[projectSize(p)] / days.length;
    for (const d of days) add(d, p.lead, per);
  }
  return loads;
}
const loadOf = (loads: Loads, day: string, p: Person) => loads.get(day)?.[p] ?? 0;

/** Everything about one chore for one period (this week / this month). */
interface Inst {
  c: Chore; key: string; period: string; owner: Owner; covering: boolean;
  mark?: DoneMark; plan?: Plan; skipped: boolean;
}

/* ================================================================ hooks */

const uid = (p: string) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

type SyncState = "idle" | "saving" | "error" | "offline";

function useData(store: Store | null, repo: string) {
  /** What the data repo says, and the changes on this phone it doesn't have yet. The screen shows both together. */
  const [base, setBaseState] = useState<Data | null>(null);
  const [waiting, setWaitingState] = useState<Change[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncState>("idle");
  const baseRef = useRef<Data | null>(null);
  const waitingRef = useRef<Change[]>([]);
  const stored = useRef(true);      // false while the phone refuses to store the list
  const kept = useRef(new Set<string>()); // changes that made it into storage; the rest live only in this tab
  const dropped = useRef(new Set<string>()); // saved or undone here, though a full phone may still have them stored
  const flushing = useRef(false);
  const changes = useRef(0);        // goes up with every change, so a slower, older answer can be ignored
  const me = useMemo(() => uid("t"), []);
  const boxKey = `lc:waiting:${store?.kind === "local" ? "local" : repo}`, leaseKey = `${boxKey}:sending`;

  const setBase = useCallback((d: Data | null) => { baseRef.current = d; setBaseState(d); }, []);
  // The waiting list lives in storage, not in this tab: every open tab adds to and sends from the same one.
  const readBox = useCallback((): Change[] => {
    const list = lsJson<Change[]>(boxKey), ok = Array.isArray(list) ? list.filter((c) => c && c.id && Array.isArray(c.edits) && !dropped.current.has(c.id)) : [];
    return stored.current ? ok : [...ok, ...waitingRef.current.filter((c) => !kept.current.has(c.id))];
  }, [boxKey]);
  const writeBox = useCallback((list: Change[]) => {
    const ids = new Set(list.map((c) => c.id));
    readBox().forEach((c) => { if (!ids.has(c.id)) dropped.current.add(c.id); });
    waitingRef.current = list;
    stored.current = lsKeep(boxKey, JSON.stringify(list));
    if (stored.current) kept.current = ids;
    setWaitingState(list);
  }, [boxKey, readBox]);
  const fold = useCallback((c: Change) => {
    const d = baseRef.current;
    if (d) setBase({ ...d, [c.name]: applyEdits(clone(d[c.name]), c.edits, c.name) });
  }, [setBase]);

  const fail = useCallback((e: unknown) => {
    const n = waitingRef.current.length, offline = e instanceof TypeError;
    const kept = n ? ` ${n === 1 ? "1 change is" : `${n} changes are`} waiting on this phone and will save by ${n === 1 ? "itself" : "themselves"}${offline ? " when you're back online" : " once this is sorted"}.` : "";
    setError((offline ? "Can't reach GitHub. Check your connection, then tap Try again." : (e as Error).message) + kept);
    setSync(offline ? "offline" : n ? "error" : "offline");
  }, []);

  /** Only one tab sends at a time. The claim runs out on its own if that tab is closed halfway. */
  const claim = useCallback(async () => {
    const cur = lsJson<{ id: string; until: number }>(leaseKey), now = Date.now();
    if (cur && cur.id !== me && cur.until > now && cur.until < now + 120_000) return false;
    const mine = JSON.stringify({ id: me, until: now + 60_000 });
    if (cur?.id === me) { lsKeep(leaseKey, mine); return true; }
    if (!lsKeep(leaseKey, mine)) return true; // no storage means no other tab shares this list
    await pause(30);
    return lsJson<{ id: string }>(leaseKey)?.id === me;
  }, [leaseKey, me]);
  const release = useCallback(() => { if (lsJson<{ id: string }>(leaseKey)?.id === me) lsDel(leaseKey); }, [leaseKey, me]);

  /** Matches this tab to the stored list. What left the list was saved by another tab, so it's in the data repo now. */
  const catchUp = useCallback(() => {
    const now = readBox(), left = new Set(now.map((c) => c.id));
    const gone = waitingRef.current.filter((c) => !left.has(c.id));
    if (!gone.length && now.length === waitingRef.current.length) return;
    changes.current++;
    gone.forEach(fold);
    if (stored.current) { waitingRef.current = now; kept.current = left; setWaitingState(now); } else writeBox(now);
    if (!now.length && !flushing.current) { setSync("idle"); setError(null); }
  }, [readBox, writeBox, fold]);

  const reload = useCallback(async (): Promise<void> => {
    if (!store) return;
    const at = changes.current;
    try {
      const parts = await Promise.all(FILES.map((f) => store.load(f)));
      if (at !== changes.current && baseRef.current) return flushing.current ? undefined : reload();
      setBase(Object.fromEntries(FILES.map((f, i) => [f, parts[i]])) as unknown as Data);
      if (!waitingRef.current.length) { setError(null); if (!flushing.current) setSync("idle"); }
    } catch (e) { fail(e); }
  }, [store, setBase, fail]);

  const flush = useCallback(async () => {
    if (!store || flushing.current) return;
    if (!readBox().length) { setSync((x) => (x === "saving" ? "idle" : x)); return; }
    flushing.current = true;
    const refused = new Set<FileName>();
    let problem: unknown = null;
    try {
      for (;;) {
        const c = readBox().find((x) => !refused.has(x.name));
        if (!c) break;
        setSync("saving");
        if (!await claim()) { window.setTimeout(() => flushRef.current(), 5000); return; }
        let saved: Data[FileName];
        try { saved = await store.save(c.name, (d) => applyOnce(d, c), c.message); }
        catch (e) {
          if (!(e instanceof HttpError)) throw e;
          // GitHub refused this file. Its changes keep their order and wait; the other files carry on.
          refused.add(c.name);
          problem = e;
          continue;
        }
        changes.current++;
        if (baseRef.current) setBase({ ...baseRef.current, [c.name]: saved });
        writeBox(readBox().filter((x) => x.id !== c.id));
      }
      if (problem) fail(problem);
      else { setSync("idle"); setError(null); }
    } catch (e) { fail(e); }
    finally { flushing.current = false; release(); }
  }, [store, readBox, writeBox, claim, release, setBase, fail]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    setBase(null);
    setError(null);
    stored.current = true;
    waitingRef.current = readBox();
    setWaitingState(waitingRef.current);
    reload().then(() => flush());
    if (!store || store.kind !== "github") return;
    const tick = () => { if (document.visibilityState === "visible") { catchUp(); flush().then(reload); } };
    const onHide = () => { if (document.visibilityState !== "visible") release(); };
    const onStorage = (e: StorageEvent) => { if (e.key === boxKey) catchUp(); };
    const id = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("focus", tick);
    window.addEventListener("online", tick);
    window.addEventListener("pagehide", release);
    window.addEventListener("pageshow", tick);
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("focus", tick);
      window.removeEventListener("online", tick);
      window.removeEventListener("pagehide", release);
      window.removeEventListener("pageshow", tick);
      window.removeEventListener("storage", onStorage);
    };
  }, [store, boxKey, reload, flush, release, readBox, catchUp, setBase]);

  const data = useMemo<Data | null>(() => (base ? withChanges(base, waiting) : null), [base, waiting]);

  const mutate = useCallback(async <K extends FileName>(name: K, fn: (d: Data[K]) => Data[K], message: string) => {
    if (!store || !baseRef.current) return;
    const before = withChanges(baseRef.current, readBox())[name];
    const edits = diff(before, JSON.parse(JSON.stringify(fn(clone(before)))));
    if (!edits.length) return;
    // A day always travels with who picked it, even if the name is the same as before.
    if (name === "plans") for (const e of [...edits]) if (e.op === "set" && e.path[2] === "day" && !edits.some((x) => x.path[1] === e.path[1] && x.path[2] === "dayBy")) {
      const by = (fn(clone(before)) as Plans).items[e.path[1] as string]?.dayBy;
      if (by) edits.push({ op: "set", path: ["items", e.path[1], "dayBy"], v: by });
    }
    changes.current++;
    writeBox([...readBox(), { id: uid("w"), name, message, edits }]);
    setSync("saving");
    await flush();
  }, [store, readBox, writeBox, flush]);

  const retry = useCallback(() => { setError(null); flush().then(reload); }, [flush, reload]);
  return { data, error, sync, waiting: waiting.length, retry, mutate, clearError: () => setError(null) };
}
function withChanges(base: Data, waiting: Change[]): Data {
  if (!waiting.length) return base;
  const out = { ...base } as Record<FileName, any>;
  const touched = new Set<FileName>();
  for (const c of waiting) {
    if (!touched.has(c.name)) { out[c.name] = clone(out[c.name]); touched.add(c.name); }
    applyEdits(out[c.name], c.edits, c.name);
  }
  return out as Data;
}
type Mutate = ReturnType<typeof useData>["mutate"];

function useDark() {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const [dark, setDark] = useState(!!q?.matches);
  useEffect(() => {
    if (!q) return;
    const f = () => setDark(q.matches);
    q.addEventListener?.("change", f);
    return () => q.removeEventListener?.("change", f);
  }, [q]);
  return dark;
}

const nowIso = () => new Date().toISOString();

/* ============================================================== context */

interface ToastAction { label: string; run: () => void }
interface Toast { id: number; text: string; undo?: () => void; action?: ToastAction }

interface Ctx {
  data: Data; me: Person; now: Date; rooms: Map<string, Room>; mutate: Mutate;
  inst: (c: Chore, at?: Date) => Inst;
  act: ReturnType<typeof makeActions>;
  toast: (text: string, undo?: () => void, action?: ToastAction) => void;
  loads: Loads;
  openChore: (c: Chore) => void;
  openProject: (id: string) => void;
  openPlan: (it: Item) => void;
  openInbox: () => void;
  openCheckin: () => void;
  openMonthCheckin: () => void;
  goTab: (t: Tab) => void;
}
const AppCtx = createContext<Ctx>(null as unknown as Ctx);
const useApp = () => useContext(AppCtx);

/* ============================================================== actions */

function addActivity(item: Activity) {
  return (d: ActivityFile): ActivityFile => {
    if (d.items.some((x) => x.id === item.id)) return d;
    const cutoff = Date.now() - 180 * 864e5;
    d.items = [...d.items, item]
      .filter((x) => new Date(x.at).getTime() > cutoff || x.status === "open")
      .slice(-600);
    return d;
  };
}
function prunePlans(d: Plans) {
  const cutoff = Date.now() - 120 * 864e5;
  for (const k of Object.keys(d.items)) {
    const s = periodStart(k.split("|")[0]);
    if (s && s.getTime() < cutoff) delete d.items[k];
  }
  return d;
}

function makeActions(data: Data, me: Person, mutate: Mutate, toast: Ctx["toast"]) {
  const N = NAME[me];
  const setPlan = (key: string, patch: (p: Plan) => void, msg: string) =>
    mutate("plans", (d) => {
      const p = d.items[key] ?? {};
      patch(p);
      if (!p.day && !p.owner && !p.skip) delete d.items[key]; else d.items[key] = p;
      return prunePlans(d);
    }, msg);
  /** Undoing something the other person was told about takes the message back too. */
  const unsay = (id: string, title: string) =>
    mutate("activity", (d) => ({ ...d, items: d.items.filter((x) => x.id !== id) }), `${N} took back an update about "${title}"`);
  const act = {
    setDone(i: Inst, on: boolean, silent = false) {
      const prev = data.log.done[i.key], at = nowIso();
      const cutoff = Date.now() - 400 * 864e5;
      mutate("log", (d) => {
        if (on) d.done[i.key] = d.done[i.key] ?? { by: me, at }; else delete d.done[i.key];
        for (const k of Object.keys(d.done)) {
          const s = periodStart(k.split("|")[0]);
          if (s && s.getTime() < cutoff) delete d.done[k];
        }
        return d;
      }, `${N} ${on ? "checked off" : "unchecked"} "${i.c.title}"`);
      if (!silent) toast(on ? `Checked off ${i.c.title}` : `Unchecked ${i.c.title}`, () =>
        mutate("log", (d) => { if (prev) d.done[i.key] = prev; else if (d.done[i.key]?.by === me && d.done[i.key].at === at) delete d.done[i.key]; return d; }, `${N} undid a change to "${i.c.title}"`));
    },
    planDay(i: Inst, day: string | null) {
      const prev = i.plan?.day, prevBy = i.plan?.dayBy;
      setPlan(i.key, (p) => { if (day) { p.day = day; p.dayBy = me; } else { delete p.day; delete p.dayBy; } },
        day ? `${N} planned "${i.c.title}" for ${DAYS_LONG[parseDay(day).getDay()]}` : `${N} unplanned "${i.c.title}"`);
      toast(day ? `${i.c.title} is on ${DAYS_LONG[parseDay(day).getDay()]}` : `${i.c.title} has no day now`, () =>
        setPlan(i.key, (p) => { if (prev) p.day = prev; else delete p.day; if (prev && prevBy) p.dayBy = prevBy; else delete p.dayBy; }, `${N} undid planning "${i.c.title}"`));
    },
    skip(i: Inst, reason: string | null) {
      const prev = i.plan?.skip, told = reason && i.owner !== me ? uid("a") : null;
      setPlan(i.key, (p) => { if (reason) p.skip = { by: me, reason, at: nowIso() }; else delete p.skip; },
        reason ? `${N} skipped "${i.c.title}": ${reason}` : `${N} un-skipped "${i.c.title}"`);
      if (reason && told) {
        mutate("activity", addActivity({ id: told, at: nowIso(), by: me, kind: "skip", ref: { type: "chore", id: i.c.id, title: i.c.title, period: i.period }, text: reason, to: other(me) }), `${N} skipped "${i.c.title}"`);
      }
      toast(reason ? `Skipped ${i.c.title} for now` : `${i.c.title} is back on the list`, () => {
        setPlan(i.key, (p) => { if (prev) p.skip = prev; else delete p.skip; }, `${N} undid skipping "${i.c.title}"`);
        if (told) unsay(told, i.c.title);
      });
    },
    take(i: Inst) {
      const prev = i.plan?.owner, told = uid("a");
      setPlan(i.key, (p) => { p.owner = me; }, `${N} took "${i.c.title}"`);
      mutate("activity", addActivity({ id: told, at: nowIso(), by: me, kind: "took", ref: { type: "chore", id: i.c.id, title: i.c.title, period: i.period }, to: other(me) }), `${N} took "${i.c.title}"`);
      toast(`${i.c.title} is yours this time`, () => {
        setPlan(i.key, (p) => { if (prev) p.owner = prev; else delete p.owner; }, `${N} gave back "${i.c.title}"`);
        unsay(told, i.c.title);
      });
    },
    request(i: Inst, note: string, permanent: boolean) {
      mutate("activity", addActivity({
        id: uid("a"), at: nowIso(), by: me, kind: "request", to: other(me), status: "open", permanent,
        ref: { type: "chore", id: i.c.id, title: i.c.title, period: i.period }, text: note.trim() || undefined,
      }), `${N} asked ${NAME[other(me)]} to take "${i.c.title}"`);
      toast(`Asked ${NAME[other(me)]} to take ${i.c.title}`);
    },
    answer(a: Activity, accept: boolean) {
      mutate("activity", (d) => {
        const x = d.items.find((y) => y.id === a.id);
        if (x && x.status === "open") { x.status = accept ? "accepted" : "declined"; x.answeredAt = nowIso(); }
        return d;
      }, `${N} ${accept ? "took" : "passed on"} "${a.ref?.title}"`);
      if (accept && a.ref?.type === "project") {
        mutate("projects", (d) => { const x = d.projects.find((y) => y.id === a.ref!.id); if (x) x.lead = me; return d; },
          `${N} now leads "${a.ref.title}"`);
      }
      if (accept && a.ref?.type === "chore") {
        if (a.permanent) {
          mutate("house", (d) => { const c = d.chores.find((y) => y.id === a.ref!.id); if (c) c.owner = me; return d; },
            `"${a.ref.title}" is ${N}'s from now on`);
        } else if (a.ref.period) {
          setPlan(`${a.ref.period}|${a.ref.id}`, (p) => { p.owner = me; }, `${N} is covering "${a.ref.title}"`);
        }
      }
      toast(accept ? `${a.ref?.title} is yours ${a.permanent || a.ref?.type === "project" ? "from now on" : "this time"}` : `Let ${NAME[a.by]} know you can't`);
    },
    cancelRequest(a: Activity) {
      mutate("activity", (d) => ({ ...d, items: d.items.filter((x) => x.id !== a.id) }), `${N} withdrew a request`);
      toast("Request withdrawn");
    },
    nudge(i: Inst) {
      const id = uid("a");
      mutate("activity", addActivity({ id, at: nowIso(), by: me, kind: "nudge", to: other(me), ref: { type: "chore", id: i.c.id, title: i.c.title, period: i.period } }),
        `${N} sent a reminder about "${i.c.title}"`);
      toast(`Reminded ${NAME[other(me)]} about ${i.c.title}`, () =>
        mutate("activity", (d) => ({ ...d, items: d.items.filter((x) => x.id !== id) }), `${N} took back a reminder`));
    },
    kudos(ref: Ref, to: Person, text?: string) {
      mutate("activity", addActivity({ id: uid("a"), at: nowIso(), by: me, kind: "kudos", to, ref, text }),
        `${N} thanked ${NAME[to]} for "${ref.title}"`);
      toast(`Thanks sent to ${NAME[to]}`);
    },
    note(ref: Ref, text: string) {
      const t = text.trim();
      if (!t) return;
      mutate("activity", addActivity({ id: uid("a"), at: nowIso(), by: me, kind: "note", to: other(me), ref, text: t }),
        `${N} left a note on "${ref.title}"`);
    },
    deleteNote(a: Activity) {
      mutate("activity", (d) => ({ ...d, items: d.items.filter((x) => x.id !== a.id) }), `${N} deleted a note`);
    },
    setStandard(c: Chore, text: string) {
      const t = text.trim();
      mutate("house", (d) => {
        const x = d.chores.find((y) => y.id === c.id);
        if (x) { if (t) { x.standard = t; x.standardBy = me; x.standardAt = nowIso(); } else { delete x.standard; delete x.standardBy; delete x.standardAt; } }
        return d;
      }, `${N} updated what done means for "${c.title}"`);
      if (t) mutate("activity", addActivity({ id: uid("a"), at: nowIso(), by: me, kind: "standard", to: other(me), ref: { type: "chore", id: c.id, title: c.title }, text: t }),
        `${N} updated what done means for "${c.title}"`);
      toast("Saved what done means");
    },
    setSize(c: Chore, z: Size) {
      mutate("house", (d) => { const x = d.chores.find((y) => y.id === c.id); if (x) { x.size = z; delete x.effort; } return d; },
        `${N} sized "${c.title}" ${z}`);
    },
    editNote(a: Activity, text: string) {
      const t = text.trim();
      if (!t) return;
      mutate("activity", (d) => { const x = d.items.find((y) => y.id === a.id); if (x) { x.text = t; x.editedAt = nowIso(); } return d; },
        `${N} edited a note on "${a.ref?.title}"`);
      toast("Note updated");
    },
    /** was = the chore as the form opened it. Only what was edited is saved. Same for rooms and projects. */
    saveChore(c: Chore, was: Chore) {
      const isNew = !data.house.chores.some((x) => x.id === c.id);
      mutate("house", (d) => { const x = d.chores.find((y) => y.id === c.id); if (x) mergeForm(x, was, c); else if (isNew) d.chores.push(c); return d; },
        `${N} ${isNew ? "added" : "edited"} chore "${c.title}"`);
      toast(isNew ? `Added ${c.title}` : `Saved ${c.title}`);
    },
    removeChore(c: Chore) {
      const snapshot = clone(c);
      const idx = data.house.chores.findIndex((x) => x.id === c.id);
      mutate("house", (d) => ({ ...d, chores: d.chores.filter((x) => x.id !== c.id) }), `${N} removed chore "${c.title}"`);
      toast(`Removed ${c.title}`, () => mutate("house", (d) => {
        if (!d.chores.some((x) => x.id === snapshot.id)) d.chores.splice(Math.max(0, idx), 0, asRemoved(snapshot));
        return d;
      }, `${N} restored chore "${c.title}"`));
    },
    saveRoom(r: Room, was: Room) {
      const isNew = !data.house.rooms.some((x) => x.id === r.id);
      mutate("house", (d) => { const x = d.rooms.find((y) => y.id === r.id); if (x) mergeForm(x, was, r); else if (isNew) d.rooms.push(r); return d; },
        `${N} ${isNew ? "added" : "edited"} room ${r.name}`);
    },
    removeRoom(r: Room) {
      mutate("house", (d) => ({ ...d, rooms: d.rooms.filter((x) => x.id !== r.id) }), `${N} removed room ${r.name}`);
    },
    saveProject(p: Project, was: Project) {
      const isNew = !data.projects.projects.some((x) => x.id === p.id);
      mutate("projects", (d) => { const x = d.projects.find((y) => y.id === p.id); if (x) mergeForm(x, was, p); else if (isNew) d.projects.unshift(p); return d; },
        `${N} ${isNew ? "added" : "updated"} project "${p.task}"`);
      toast(isNew ? `Added ${p.task}` : `Saved ${p.task}`);
    },
    removeProject(p: Project) {
      const snapshot = clone(p);
      mutate("projects", (d) => ({ ...d, projects: d.projects.filter((x) => x.id !== p.id) }), `${N} deleted project "${p.task}"`);
      toast(`Deleted ${p.task}`, () => mutate("projects", (d) => {
        if (!d.projects.some((x) => x.id === snapshot.id)) d.projects.unshift(asRemoved(snapshot));
        return d;
      }, `${N} restored project "${p.task}"`));
    },
    projectStatus(p: Project, status: Status) {
      const prev = { status: p.status, doneAt: p.doneAt, doneBy: p.doneBy };
      mutate("projects", (d) => {
        const x = d.projects.find((y) => y.id === p.id);
        if (x) { x.status = status; if (status === "done") { x.doneAt = nowIso(); x.doneBy = me; } else { delete x.doneAt; delete x.doneBy; } }
        return d;
      }, `${N} marked "${p.task}" ${STATUS[status].toLowerCase()}`);
      toast(status === "done" ? `Finished ${p.task}` : `${p.task} is ${STATUS[status].toLowerCase()}`, () =>
        mutate("projects", (d) => { const x = d.projects.find((y) => y.id === p.id); if (x) Object.assign(x, prev); return d; }, `${N} undid a change to "${p.task}"`));
    },
    planProject(p: Project, patch: { days?: string[]; week?: string | null; month?: string | null }, text: string) {
      const prev = { days: p.days, week: p.week, month: p.month, focus: p.focus };
      mutate("projects", (d) => {
        const x = d.projects.find((y) => y.id === p.id);
        if (!x) return d;
        if (patch.days !== undefined) { if (patch.days.length) x.days = [...new Set(patch.days)].sort(); else delete x.days; }
        if (patch.week !== undefined) { if (patch.week) x.week = patch.week; else delete x.week; delete x.focus; }
        if (patch.month !== undefined) { if (patch.month) x.month = patch.month; else delete x.month; }
        return d;
      }, `${N} planned "${p.task}": ${text}`);
      toast(`${p.task}: ${text}`, () => mutate("projects", (d) => {
        const x = d.projects.find((y) => y.id === p.id);
        if (!x) return d;
        if (patch.days !== undefined) {
          const was = prev.days ?? [], days = (x.days ?? []).filter((y) => was.includes(y) || !patch.days!.includes(y)).concat(was.filter((y) => !patch.days!.includes(y)));
          if (days.length) x.days = [...new Set(days)].sort(); else delete x.days;
        }
        for (const k of ["week", "month", "focus"] as const) {
          if (patch[k === "focus" ? "week" : k] === undefined) continue;
          if (prev[k] === undefined) delete x[k]; else x[k] = prev[k];
        }
        return d;
      }, `${N} undid planning "${p.task}"`));
    },
    session(p: Project, day: string, on: boolean) {
      const removed = clone((p.sessions ?? []).filter((y) => y.day === day)), status = p.status, at = nowIso();
      mutate("projects", (d) => {
        const x = d.projects.find((y) => y.id === p.id);
        if (!x) return d;
        const list = (x.sessions ?? []).filter((y) => y.day !== day);
        if (on) { list.push({ by: me, at, day }); if (x.status === "todo") x.status = "doing"; }
        if (list.length) x.sessions = list; else delete x.sessions;
        return d;
      }, on ? `${N} worked on "${p.task}"` : `${N} removed a work day from "${p.task}"`);
      const undo = () => mutate("projects", (d) => {
        const x = d.projects.find((y) => y.id === p.id);
        if (!x) return d;
        // Take back only this tap: work the other person logged stays.
        const list = (x.sessions ?? []).filter((y) => !(on && y.by === me && y.at === at));
        if (!on) for (const y of removed) if (!list.some((z) => z.day === y.day)) list.push(y);
        if (list.length) x.sessions = list; else delete x.sessions;
        if (on && x.status === "doing") x.status = status;
        return d;
      }, `${N} undid a work day on "${p.task}"`);
      if (on) toast(`Logged work on ${p.task}`, undo, { label: "It's finished", run: () => act.projectStatus({ ...p, status: "doing" }, "done") });
      else toast(`Removed that work day`, undo);
    },
    checkProject(p: Project, day: string, isChecked: boolean) {
      if (p.status === "done") { act.projectStatus(p, "todo"); return; }
      if (!isBig(projectSize(p))) { act.projectStatus(p, "done"); return; }
      act.session(p, day, !isChecked);
    },
    takeProject(p: Project) {
      const prev = p.lead, told = uid("a");
      mutate("projects", (d) => { const x = d.projects.find((y) => y.id === p.id); if (x) x.lead = me; return d; }, `${N} took the lead on "${p.task}"`);
      mutate("activity", addActivity({ id: told, at: nowIso(), by: me, kind: "took", to: other(me), ref: { type: "project", id: p.id, title: p.task } }), `${N} took "${p.task}"`);
      toast(`You lead ${p.task} now`, () => {
        mutate("projects", (d) => { const x = d.projects.find((y) => y.id === p.id); if (x) x.lead = prev; return d; }, `${N} gave back "${p.task}"`);
        unsay(told, p.task);
      });
    },
    requestProject(p: Project, note: string) {
      mutate("activity", addActivity({
        id: uid("a"), at: nowIso(), by: me, kind: "request", to: other(me), status: "open", permanent: true,
        ref: { type: "project", id: p.id, title: p.task }, text: note.trim() || undefined,
      }), `${N} asked ${NAME[other(me)]} to take "${p.task}"`);
      toast(`Asked ${NAME[other(me)]} to take ${p.task}`);
    },
    setBudget(dow: number, minutes: number) {
      mutate("settings", (d) => {
        const cur = [...(d.budgets?.[me] ?? DEFAULT_BUDGET[me])];
        cur[dow] = minutes;
        return { ...d, budgets: { ...d.budgets, [me]: cur } };
      }, `${N} set ${DAYS_LONG[dow]} time to ${fmtMin(minutes)}`);
    },
    settings(fn: (s: Settings) => Settings, msg: string) { mutate("settings", fn, `${N} ${msg}`); },
    lockSplit(now: Date) {
      const owners = new Map(data.house.rooms.map((r) => [r.id, roomOwner(r, data.settings, "weekly", now)]));
      const rooms = new Map(data.house.rooms.map((r) => [r.id, r]));
      const split = new Map(data.house.chores.filter((c) => c.zone && !c.owner).map((c) => [c.id, baseOwner(c, rooms, data.settings, now)]));
      mutate("house", (d) => {
        d.rooms.forEach((r) => { const o = owners.get(r.id); if (o) r.fixedOwner = o; });
        d.chores.forEach((c) => { const o = split.get(c.id); if (o) c.fixedOwner = o; });
        return d;
      }, `${N} kept this week's room split`);
      mutate("settings", (d) => ({ ...d, mode: "fixed" }), `${N} switched to keeping rooms`);
      toast("Rooms will stay put until you switch back");
    },
    setFixed(room: Room, o: Owner) {
      mutate("house", (d) => { const r = d.rooms.find((x) => x.id === room.id); if (r) r.fixedOwner = o; return d; }, `${N} gave ${room.name} to ${NAME[o]}`);
    },
    monthCheckin(month: string, summary: string) {
      mutate("settings", (d) => ({ ...d, lastMonthCheckin: { at: nowIso(), by: me, month } }), `${N} finished the monthly check-in`);
      mutate("activity", addActivity({ id: "mcheckin-" + month, at: nowIso(), by: me, kind: "checkin", to: other(me), text: summary }), `${N} finished the monthly check-in`);
      toast("Month planned. Nice.");
    },
    checkin(week: string, summary: string) {
      mutate("settings", (d) => ({ ...d, lastCheckin: { at: nowIso(), by: me, week } }), `${N} finished the weekly check-in`);
      mutate("activity", addActivity({ id: "checkin-" + week, at: nowIso(), by: me, kind: "checkin", to: other(me), text: summary }), `${N} finished the weekly check-in`);
      toast("Check-in done. Have a good week!");
    },
  };
  return act;
}

/* ========================================================== small parts */

function Check({ on, color, dashed }: { on: boolean; color: string; dashed?: boolean }) {
  return (
    <svg className="check" viewBox="0 0 28 28" aria-hidden="true">
      <rect className={dashed ? "check-box check-box-dashed" : "check-box"} x="3" y="3" width="22" height="22" rx="4" />
      {on && <path className="check-mark" style={{ stroke: color }} d="M6.5 14.6c2 1.3 3.7 3.4 5.3 5.9 2.9-5.6 7.1-10.7 12.6-14.3" />}
    </svg>
  );
}

function OwnerMark({ owner, size = "md" }: { owner: Owner; size?: "sm" | "md" }) {
  return (
    <span className={`owner owner-${size}`} style={{ color: ink(owner) }} title={NAME[owner]} aria-label={NAME[owner]}>
      {owner === "both" ? "G+C" : NAME[owner][0]}
    </span>
  );
}

function Segmented<T extends string | number>({ value, options, onChange, label, small }: {
  value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string; small?: boolean;
}) {
  return (
    <div className={small ? "seg seg-small" : "seg"} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={value === o.value}
          className={value === o.value ? "seg-on" : ""} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

function Sheet({ title, onClose, children, wide, action }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; action?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="sheet-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={wide ? "sheet sheet-tall" : "sheet"} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="sheet-head">
          <h2>{title}</h2>
          <span className="sheet-actions">
            {action}
            <button type="button" className="btn-quiet" onClick={onClose}>Close</button>
          </span>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

function Bars({ rows }: { rows: { p: Person; done: number; total: number }[] }) {
  return (
    <div className="progress">
      {rows.map(({ p, done, total }) => (
        <div key={p} className="progress-row">
          <span className="progress-name">{NAME[p]}</span>
          <span className="progress-track"><span className="progress-fill" style={{ width: total ? `${(done / total) * 100}%` : "0%", background: ink(p) }} /></span>
          <span className="progress-num">{done} of {total}</span>
        </div>
      ))}
    </div>
  );
}

/** Effort balance this month: everything weighted by size (S1 M2 L4 XL8). */
function useBalance(at: Date) {
  const { data, rooms } = useApp();
  return useMemo(() => {
    const pts = { grant: 0, cass: 0 };
    const byId = new Map(data.house.chores.map((c) => [c.id, c]));
    const m = at.getMonth(), y = at.getFullYear();
    for (const [k, mark] of Object.entries(data.log.done)) {
      const d = new Date(mark.at);
      if (d.getMonth() !== m || d.getFullYear() !== y) continue;
      const c = byId.get(k.split("|")[1]);
      pts[mark.by] += c ? SIZE_WEIGHT[choreSize(c)] : 2;
    }
    for (const p of data.projects.projects) {
      if (p.status !== "done" || !p.doneAt || !p.doneBy) continue;
      const d = new Date(p.doneAt);
      if (d.getMonth() === m && d.getFullYear() === y) pts[p.doneBy] += SIZE_WEIGHT[projectSize(p)];
    }
    return pts;
  }, [data, rooms, at]);
}

function Balance({ at, label }: { at: Date; label?: string }) {
  const pts = useBalance(at);
  const total = pts.grant + pts.cass;
  return (
    <div className="balance">
      <div className="balance-label">
        <span>{label ?? `Effort in ${MONTHS_LONG[at.getMonth()]}`}</span>
        <span className="soft">{total ? `Grant ${pts.grant}, Cass ${pts.cass}` : "Nothing yet"}</span>
      </div>
      <div className="balance-bar" aria-hidden="true">
        {total > 0 ? (
          <>
            <span style={{ flex: pts.grant, background: ink("grant") }} />
            <span style={{ flex: pts.cass, background: ink("cass") }} />
          </>
        ) : <span style={{ flex: 1, background: "var(--rule)" }} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ task row */

function notesFor(data: Data, type: RefType, id: string) {
  return data.activity.items.filter((a) => a.kind === "note" && a.ref?.type === type && a.ref.id === id);
}

function SizeTag({ size }: { size: Size }) {
  return <span className={`size size-${size}`} title={SIZE_HINT[size]}>{size}</span>;
}

/** A chore or a project, as it appears on a plan. */
interface Item {
  kind: "chore" | "project"; key: string; title: string; size: Size; owner: Owner; source: string;
  done: boolean; by?: Person; at?: string; day?: string;
  prn?: boolean; skipped?: string; covering?: boolean; tag?: string;
  inst?: Inst; project?: Project;
}
function choreItem(i: Inst, rooms: Map<string, Room>): Item {
  return {
    kind: "chore", key: i.key, title: i.c.title, size: choreSize(i.c), owner: i.owner, source: rooms.get(i.c.room)?.name ?? "",
    done: !!i.mark, by: i.mark?.by, at: i.mark?.at, day: i.plan?.day, prn: i.c.prn, skipped: i.plan?.skip?.reason,
    covering: i.covering, inst: i,
  };
}
function projectItem(p: Project, now: Date, day?: string): Item {
  const fin = p.status === "done";
  const s = day ? p.sessions?.find((x) => x.day === day) : undefined;
  const info = projInfo(p, now);
  return {
    kind: "project", key: `p|${p.id}|${day ?? ""}`, title: p.task, size: projectSize(p), owner: p.lead, source: p.category,
    done: fin || !!s, by: fin ? p.doneBy : s?.by, at: fin ? p.doneAt : s?.at, day, project: p,
    tag: info.carriedWeek ? "From last week" : info.carriedMonth && p.month ? `From ${monthName(p.month)}` : undefined,
  };
}
function planLabel(it: Item, now: Date): { text: string; late?: boolean } | null {
  const today = dayKey(now);
  if (it.kind === "chore") {
    const d = it.inst?.plan?.day;
    if (!d) return null;
    return d < today ? { text: `Planned ${DAYS[parseDay(d).getDay()]}`, late: true } : { text: d === today ? "Today" : DAYS_LONG[parseDay(d).getDay()] };
  }
  const p = it.project!;
  const info = projInfo(p, now);
  if (info.future.length) {
    const shown = info.future.slice(0, 3).map((d) => (d === today ? "Today" : parseDay(d) <= addDays(mondayOf(now), 6) ? DAYS[parseDay(d).getDay()] : fmtShort(parseDay(d))));
    return { text: shown.join(", ") + (info.future.length > 3 ? "…" : "") };
  }
  if (info.overdueDay) return { text: `Planned ${DAYS[parseDay(info.overdueDay).getDay()]}`, late: true };
  if (info.thisWeek) return { text: "This week" };
  if (info.thisMonth) return { text: `In ${MONTHS_LONG[now.getMonth()]}` };
  return null;
}

function ItemRow({ it, showSource, showOwner, showPlan, plan }: { it: Item; showSource?: boolean; showOwner?: boolean; showPlan?: boolean; plan?: boolean }) {
  const { act, openChore, openProject, openPlan, now, data, me } = useApp();
  const id = it.kind === "chore" ? it.inst!.c.id : it.project!.id;
  const notes = notesFor(data, it.kind, id).length;
  const meta: React.ReactNode[] = [<SizeTag key="z" size={it.size} />];
  if (showSource) meta.push(<span key="r">{it.kind === "project" ? `Project: ${it.source}` : it.source}</span>);
  if (showPlan && !it.done) { const pl = planLabel(it, now); if (pl) meta.push(<span key="d" className={pl.late ? "late" : undefined}>{pl.text}</span>); }
  if (it.tag && !it.done) meta.push(<span key="t" className="late">{it.tag}</span>);
  if (it.prn) meta.push(<span key="p">as needed</span>);
  if (it.covering) meta.push(<span key="cv" style={{ color: ink(it.owner) }}>{it.owner === me ? "You're covering" : `${NAME[it.owner]} is covering`}</span>);
  if (it.skipped) meta.push(<span key="s">Skipped: {it.skipped}</span>);
  if (it.done && it.by && it.at) {
    const worked = it.kind === "project" && it.project!.status !== "done";
    meta.push(<span key="b" className="task-by" style={{ color: ink(it.by) }}>{NAME[it.by]}{worked ? " worked on it" : ""}, {when(it.at, now)}</span>);
  }
  if (it.kind === "project" && it.project!.status !== "done" && (it.project!.sessions?.length ?? 0) > 0 && !it.done) {
    const n = it.project!.sessions!.length;
    meta.push(<span key="w">Worked on {n} {n === 1 ? "day" : "days"}</span>);
  }
  if (notes) meta.push(<span key="n">{notes} {notes === 1 ? "note" : "notes"}</span>);
  const toggle = () => (it.kind === "chore" ? act.setDone(it.inst!, !it.done) : act.checkProject(it.project!, it.day ?? dayKey(now), it.done));
  const label = it.kind === "project" && isBig(it.size) && it.project!.status !== "done"
    ? (it.done ? `Remove work logged on ${it.title}` : `Log work on ${it.title}`)
    : it.done ? `Uncheck ${it.title}` : `Check off ${it.title}`;
  return (
    <li className={`task${it.done ? " task-done" : ""}${it.skipped ? " task-skipped" : ""}${it.kind === "project" ? " task-project" : ""}`}>
      <button type="button" className="task-check" aria-pressed={it.done} aria-label={label} onClick={toggle}>
        <Check on={it.done} color={it.by ? ink(it.by) : "currentColor"} dashed={it.prn} />
      </button>
      <button type="button" className="task-open" onClick={() => (it.kind === "chore" ? openChore(it.inst!.c) : openProject(it.project!.id))}>
        <span className="task-title">{it.title}</span>
        {meta.length > 0 && <span className="task-meta">{meta}</span>}
      </button>
      {showOwner && <span className="task-owner"><OwnerMark owner={it.owner} size="sm" /></span>}
      {plan && !it.done && <span className="task-plan"><button type="button" className="btn-small" onClick={() => openPlan(it)} aria-label={`Plan ${it.title}`}>Plan</button></span>}
    </li>
  );
}

/** A day button that shows how full that day already is for whoever owns the item. */
function DayChip({ day, on, owner, onClick, suggested }: { day: string; on: boolean; owner: Owner; onClick: () => void; suggested?: boolean }) {
  const { data, loads, now, me } = useApp();
  const who: Person = owner === "both" ? me : owner;
  const budget = budgetFor(data.settings, who, day);
  const load = loadOf(loads, day, who);
  const state = budget === 0 ? (load > 0 ? "over" : "none") : load > budget ? "over" : load > budget * 0.6 ? "busy" : "light";
  const pct = budget ? Math.min(100, (load / budget) * 100) : load ? 100 : 0;
  const d = parseDay(day);
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={`chip day-chip day-${state}${on ? " chip-on" : ""}${suggested ? " day-suggested" : ""}`}
      aria-label={`${DAYS_LONG[d.getDay()]} ${fmtShort(d)}: ${fmtMin(load)} planned for ${NAME[who]}, about ${fmtMin(budget)} free${suggested ? ", lightest day" : ""}`}>
      <span className="day-name">{dayLabel(day, now)}</span>
      <span className="day-date">{d.getDate()}</span>
      <span className="day-meter" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
    </button>
  );
}
function lightestDay(days: string[], who: Person, data: Data, loads: Loads): string | undefined {
  let best: string | undefined, room = 0;
  for (const d of days) {
    const r = budgetFor(data.settings, who, d) - loadOf(loads, d, who);
    if (r > room) { room = r; best = d; }
  }
  return best;
}
function groupByWeek(days: string[], now: Date) {
  const groups: { label: string; days: string[] }[] = [];
  for (const d of days) {
    const wk = weekKey(parseDay(d));
    const label = wk === weekKey(now) ? "This week" : wk === weekKey(addDays(now, 7)) ? "Next week" : `Week of ${fmtShort(mondayOf(parseDay(d)))}`;
    const g = groups[groups.length - 1];
    if (g && g.label === label) g.days.push(d); else groups.push({ label, days: [d] });
  }
  return groups;
}

/** Pick a day (chores) or days / week / month (projects). Shared by the plan sheet, chore card and project card. */
function PlanControls({ it }: { it: Item }) {
  const { act, now, data, loads, me } = useApp();
  const today = dayKey(now);
  const who: Person = it.owner === "both" ? me : it.owner;
  const legend = <p className="soft small">Bars show how full each day is for {who === me ? "you" : NAME[who]}. The outlined day has the most room.</p>;
  if (it.kind === "chore") {
    const i = it.inst!;
    let days: string[];
    if (i.c.freq === "weekly") days = weekDays(now).map(dayKey).filter((d) => d >= today);
    else {
      days = [];
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      for (let d = parseDay(today); d <= end; d = addDays(d, 1)) days.push(dayKey(d));
    }
    const sug = lightestDay(days.slice(0, 7), who, data, loads);
    return (
      <div className="plan-controls">
        {groupByWeek(days, now).map((g) => (
          <div key={g.label} className="plan-week">
            <span className="plan-week-label">{g.label}</span>
            <div className="chips">
              {g.days.map((d) => <DayChip key={d} day={d} owner={it.owner} on={i.plan?.day === d} suggested={d === sug && i.plan?.day !== d}
                onClick={() => act.planDay(i, i.plan?.day === d ? null : d)} />)}
            </div>
          </div>
        ))}
        {i.plan?.day && <button type="button" className="chip chip-new" onClick={() => act.planDay(i, null)}>No day</button>}
        {legend}
      </div>
    );
  }
  const p = it.project!;
  const days = [...weekDays(now).map(dayKey).filter((d) => d >= today), ...weekDays(addDays(now, 7)).map(dayKey)];
  const sug = lightestDay(days, who, data, loads);
  const cur = p.days ?? [];
  const wk = weekKey(now), mk = monthKey(now);
  const toggleDay = (d: string) => {
    const on = cur.includes(d);
    act.planProject(p, { days: on ? cur.filter((x) => x !== d) : [...cur, d] }, on ? `off ${DAYS_LONG[parseDay(d).getDay()]}` : `on ${DAYS_LONG[parseDay(d).getDay()]}`);
  };
  const planned = cur.length || projWeek(p) || p.month;
  return (
    <div className="plan-controls">
      {groupByWeek(days, now).map((g) => (
        <div key={g.label} className="plan-week">
          <span className="plan-week-label">{g.label}</span>
          <div className="chips">
            {g.days.map((d) => <DayChip key={d} day={d} owner={it.owner} on={cur.includes(d)} suggested={d === sug && !cur.includes(d)} onClick={() => toggleDay(d)} />)}
          </div>
        </div>
      ))}
      {isBig(projectSize(p)) && <p className="soft small">Big jobs can go on more than one day.</p>}
      <div className="chips">
        <button type="button" aria-pressed={projWeek(p) === wk} className={projWeek(p) === wk ? "chip chip-on" : "chip"}
          onClick={() => act.planProject(p, { week: projWeek(p) === wk ? null : wk }, projWeek(p) === wk ? "off this week" : "this week, any day")}>This week, any day</button>
        <button type="button" aria-pressed={p.month === mk} className={p.month === mk ? "chip chip-on" : "chip"}
          onClick={() => act.planProject(p, { month: p.month === mk ? null : mk }, p.month === mk ? `off ${MONTHS_LONG[now.getMonth()]}` : `sometime in ${MONTHS_LONG[now.getMonth()]}`)}>
          Sometime in {MONTHS_LONG[now.getMonth()]}
        </button>
        {planned && <button type="button" className="chip chip-new" onClick={() => act.planProject(p, { days: [], week: null, month: null }, "not planned")}>Clear plan</button>}
      </div>
      {legend}
    </div>
  );
}

function PlanSheet({ kind, id, onClose }: { kind: "chore" | "project"; id: string; onClose: () => void }) {
  const { data, inst, rooms, now } = useApp();
  const c = kind === "chore" ? data.house.chores.find((x) => x.id === id) : undefined;
  const p = kind === "project" ? data.projects.projects.find((x) => x.id === id) : undefined;
  useEffect(() => { if (!c && !p) onClose(); }, [c, p, onClose]);
  const it = c ? choreItem(inst(c), rooms) : p ? projectItem(p, now) : null;
  if (!it) return null;
  return (
    <Sheet title={`Plan: ${it.title}`} onClose={onClose}>
      <div className="chore-sheet">
        <p className="soft"><SizeTag size={it.size} /> {SIZE_HINT[it.size]}. {it.owner === "both" ? "You do it together." : `${NAME[it.owner]}'s.`}</p>
        <PlanControls it={it} />
        <div className="form-actions"><button type="button" className="btn-primary" onClick={onClose}>Done</button></div>
      </div>
    </Sheet>
  );
}

/** Each person's planned time per day against their usual free time. */
function WeekLoadGrid({ start }: { start: Date }) {
  const { data, loads } = useApp();
  const days = weekDays(start).map(dayKey);
  return (
    <div className="wlg" role="table" aria-label="Planned time per day">
      <div className="wlg-row" role="row">
        <span role="columnheader" />
        {days.map((d) => <span key={d} role="columnheader" className="wlg-head">{DAYS[parseDay(d).getDay()]}</span>)}
      </div>
      {(["grant", "cass"] as Person[]).map((p) => {
        const total = days.reduce((n, d) => n + loadOf(loads, d, p), 0);
        const budget = days.reduce((n, d) => n + budgetFor(data.settings, p, d), 0);
        return (
          <React.Fragment key={p}>
            <div className="wlg-row" role="row">
              <span role="rowheader" className="wlg-name" style={{ color: ink(p) }}>{NAME[p][0]}</span>
              {days.map((d) => {
                const l = loadOf(loads, d, p), b = budgetFor(data.settings, p, d);
                const st = l === 0 ? "none" : b === 0 || l > b ? "over" : l > b * 0.6 ? "busy" : "light";
                return <span key={d} role="cell" className={`wlg-cell wlg-${st}`} title={`${fmtMin(l)} of about ${fmtMin(b)}`}>{l ? fmtMin(l) : "·"}</span>;
              })}
            </div>
            <p className="wlg-total small soft"><b style={{ color: ink(p) }}>{NAME[p]}</b>: {fmtMin(total)} planned of about {fmtMin(budget)} free{total > budget ? ". That's more than usual." : "."}</p>
          </React.Fragment>
        );
      })}
    </div>
  );
}

function FitPicker({ value, onChange }: { value: Fit; onChange: (f: Fit) => void }) {
  return (
    <div className="fit">
      <span className="fit-label">I have</span>
      <Segmented small label="I have" value={value} onChange={onChange} options={FITS} />
    </div>
  );
}
function useFit(key: string): [Fit, (f: Fit) => void] {
  const [fit, setFit] = useState<Fit>(() => { const v = lsGet(key) as Fit; return FITS.some((f) => f.value === v) ? v : "any"; });
  return [fit, (f) => { setFit(f); lsSet(key, f); }];
}

/* ================================================================ Today */

function RequestCard({ a }: { a: Activity }) {
  const { act, me, now } = useApp();
  const mine = a.by === me;
  return (
    <div className="request" style={{ borderColor: ink(a.by) }}>
      <p className="request-text">
        {mine
          ? <>You asked {NAME[a.to!]} to take <b>{a.ref?.title}</b> {a.permanent ? "from now on" : "this time"}.</>
          : <><b style={{ color: ink(a.by) }}>{NAME[a.by]}</b> asked you to take <b>{a.ref?.title}</b> {a.permanent ? "from now on" : "this time"}.</>}
      </p>
      {a.text && <p className="quote">“{a.text}”</p>}
      <p className="soft small">{when(a.at, now)}</p>
      {a.status === "open" ? (
        mine ? (
          <div className="form-actions"><button type="button" className="btn-quiet" onClick={() => act.cancelRequest(a)}>Withdraw</button></div>
        ) : (
          <div className="form-actions">
            <button type="button" className="btn-quiet" onClick={() => act.answer(a, false)}>Can't this time</button>
            <button type="button" className="btn-primary" onClick={() => act.answer(a, true)}>I'll take it</button>
          </div>
        )
      ) : (
        <p className="small"><b>{a.status === "accepted" ? `${NAME[a.to!]} took it` : `${NAME[a.to!]} can't this time`}</b></p>
      )}
    </div>
  );
}

function TodayView() {
  const { data, me, now, inst, rooms, loads, act, openInbox, openCheckin, openMonthCheckin, goTab } = useApp();
  const today = dayKey(now);
  const [fit, setFit] = useFit("lc:fit");
  const [skipN, setSkipN] = useState(0);
  const [showDone, setShowDone] = useState(false);
  const chores = data.house.chores.filter((c) => isDue(c, now)).map((c) => inst(c));
  const mineC = chores.filter((i) => isFor(i.owner, me));
  const mineP = data.projects.projects.filter((p) => isFor(p.lead, me));
  const bySize = (a: Item, b: Item) => SIZE_WEIGHT[a.size] - SIZE_WEIGHT[b.size];

  const todayItems: Item[] = [
    ...mineC.filter((i) => i.plan?.day === today && !i.skipped).map((i) => choreItem(i, rooms)),
    ...mineP.filter((p) => p.days?.includes(today) && (p.status !== "done" || (p.doneAt && dayKey(new Date(p.doneAt)) === today)))
      .map((p) => projectItem(p, now, today)),
  ];
  const earlier: Item[] = [
    ...mineC.filter((i) => !i.mark && !i.skipped && i.plan?.day && i.plan.day < today).map((i) => choreItem(i, rooms)),
    ...mineP.filter((p) => projInfo(p, now).overdueDay).map((p) => projectItem(p, now)),
  ];
  const candidates: Item[] = [
    ...mineP.filter((p) => { const f = projInfo(p, now); return f.thisWeek && !f.future.length && !f.overdueDay; }).map((p) => projectItem(p, now)),
    ...mineC.filter((i) => !i.mark && !i.skipped && !i.c.prn && !i.plan?.day && i.c.freq === "weekly").map((i) => choreItem(i, rooms)).sort(bySize),
    ...mineC.filter((i) => !i.mark && !i.skipped && !i.c.prn && !i.plan?.day && i.c.freq !== "weekly").map((i) => choreItem(i, rooms)).sort(bySize),
    ...mineP.filter((p) => { const f = projInfo(p, now); return f.thisMonth && !f.thisWeek && !f.future.length; }).map((p) => projectItem(p, now)),
  ];
  const fitList = fit === "any" ? [] : [
    ...candidates,
    ...mineP.filter((p) => p.status !== "done" && !projInfo(p, now).thisMonth).sort((a, b) => a.priority - b.priority).map((p) => projectItem(p, now)),
  ].filter((x) => fits(x.size, fit)).slice(0, 6);
  const pending = todayItems.filter((x) => !x.done);
  const next = candidates.length ? candidates[skipN % candidates.length] : undefined;
  const shownKeys = new Set(todayItems.map((x) => (x.kind === "chore" ? x.key : x.project!.id)));
  const doneToday: Item[] = [
    ...chores.filter((i) => i.mark && i.mark.by === me && dayKey(new Date(i.mark.at)) === today && !shownKeys.has(i.key)).map((i) => choreItem(i, rooms)),
    ...data.projects.projects.filter((p) => !shownKeys.has(p.id) && (p.sessions?.some((x) => x.day === today && x.by === me) || (p.status === "done" && p.doneBy === me && !!p.doneAt && dayKey(new Date(p.doneAt)) === today)))
      .map((p) => projectItem(p, now, today)),
  ];
  const requests = data.activity.items.filter((a) => a.kind === "request" && a.status === "open" && a.to === me);
  const unread = useUnread();
  const planned = loadOf(loads, today, me);
  const budget = budgetFor(data.settings, me, today);
  const todo = pending.length + earlier.length;

  const doToday = (it: Item) => {
    if (it.kind === "chore") act.planDay(it.inst!, today);
    else act.planProject(it.project!, { days: [...(it.project!.days ?? []), today] }, "today");
  };

  return (
    <section>
      <header className="board-head">
        <h1 className="marker">{DAYS_LONG[now.getDay()]}, {fmtShort(now)}</h1>
        <p className="soft">
          {todo ? `${todo} to do today.` : doneToday.length || todayItems.length ? "You're done for today." : "Nothing planned for today."}
          {planned > 0 && <> About {fmtMin(planned)} planned; you usually have {fmtMin(budget)}.</>}
          {planned > budget && <span className="late"> That's more than usual.</span>}
        </p>
        <FitPicker value={fit} onChange={setFit} />
      </header>

      {unread.length > 0 && (
        <button type="button" className="since" onClick={openInbox}>
          <b>Since you last looked</b>
          <span>{summarizeUnread(unread)}</span>
          <span className="since-go">Open inbox</span>
        </button>
      )}
      {requests.map((a) => <RequestCard key={a.id} a={a} />)}
      {monthCheckinDue(data, now) && (
        <button type="button" className="since since-checkin" onClick={openMonthCheckin}>
          <b>Plan {MONTHS_LONG[now.getMonth()]}</b>
          <span>A few minutes together: how last month went, what's due, and which projects to take on.</span>
          <span className="since-go">Start month check-in</span>
        </button>
      )}
      {checkinDue(data, now) && (
        <button type="button" className="since since-checkin" onClick={openCheckin}>
          <b>Weekly check-in</b>
          <span>Five minutes together: how last week went, and what goes on which day.</span>
          <span className="since-go">Start check-in</span>
        </button>
      )}

      {fit !== "any" && (
        <div className="room">
          <div className="room-head"><h3>Fits in {SIZE_HINT[fit].toLowerCase()}</h3></div>
          {fitList.length === 0
            ? <p className="empty-box">Nothing that small on your plate. Nice.</p>
            : <ul className="tasks">{fitList.map((x) => <ItemRow key={x.key} it={x} showSource showPlan plan />)}</ul>}
        </div>
      )}

      {earlier.length > 0 && (
        <div className="room">
          <div className="room-head"><h3>Still to do from earlier</h3></div>
          <ul className="tasks">{earlier.map((x) => <ItemRow key={x.key} it={x} showSource showPlan plan />)}</ul>
        </div>
      )}

      <div className="room">
        <div className="room-head"><h3>Today</h3></div>
        {todayItems.length === 0
          ? <p className="empty-box">Nothing on today's list.</p>
          : <ul className="tasks">{todayItems.map((x) => <ItemRow key={x.key} it={x} showSource />)}</ul>}
      </div>

      {pending.length === 0 && fit === "any" && next && (
        <div className="next-up">
          <span className="next-label">{todayItems.length ? "All done for today 🎉 If you have time:" : "Next up"}</span>
          <ul className="tasks"><ItemRow it={next} showSource showPlan /></ul>
          <div className="form-actions">
            <button type="button" className="btn-quiet" onClick={() => goTab("plan")}>Plan the week</button>
            {candidates.length > 1 && <button type="button" className="btn-quiet" onClick={() => setSkipN(skipN + 1)}>Something else</button>}
            <button type="button" className="btn-primary" onClick={() => doToday(next)}>Do it today</button>
          </div>
        </div>
      )}
      {pending.length === 0 && fit === "any" && !next && todayItems.length > 0 && <p className="empty">All done for today, and nothing else is waiting. 🎉</p>}

      {doneToday.length > 0 && (
        <div className="room room-quiet">
          <button type="button" className="room-toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            <span>Also done today</span><span className="count">{doneToday.length}</span>
          </button>
          {showDone && <ul className="tasks">{doneToday.map((x) => <ItemRow key={x.key} it={x} showSource />)}</ul>}
        </div>
      )}
    </section>
  );
}

/* ============================================================ Plan tab */

type Filter = "me" | "them" | "all";

function PlanView() {
  const [view, setView] = useState<"week" | "month">(() => (lsGet("lc:planview") === "month" ? "month" : "week"));
  useEffect(() => lsSet("lc:planview", view), [view]);
  return (
    <>
      <div className="subnav">
        <Segmented label="Plan by" value={view} onChange={setView} options={[{ value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
      </div>
      {view === "week" ? <WeekView /> : <MonthView />}
    </>
  );
}

function dayItems(day: string, data: Data, inst: Ctx["inst"], rooms: Map<string, Room>, now: Date): Item[] {
  const date = parseDay(day);
  const chores = data.house.chores.filter((c) => isDue(c, date)).map((c) => inst(c, date)).filter((i) => i.plan?.day === day && !i.skipped);
  const projects = data.projects.projects.filter((p) => p.days?.includes(day) && (p.status !== "done" || (p.doneAt && dayKey(new Date(p.doneAt)) <= day) || p.sessions?.some((x) => x.day === day)));
  return [...chores.map((i) => choreItem(i, rooms)), ...projects.map((p) => projectItem(p, now, day))];
}

function LaneLoad({ day }: { day: string }) {
  const { data, loads, me } = useApp();
  return (
    <span className="lane-load">
      {([me, other(me)] as Person[]).map((p) => {
        const l = loadOf(loads, day, p), b = budgetFor(data.settings, p, day);
        return (
          <span key={p} className={l > b ? "over" : undefined} title={`${NAME[p]}: ${fmtMin(l)} planned of about ${fmtMin(b)}`}>
            <b style={{ color: ink(p) }}>{NAME[p][0]}</b> {fmtMin(l)}/{fmtMin(b)}
          </span>
        );
      })}
    </span>
  );
}

function WeekView() {
  const { data, me, now, inst, rooms, openCheckin } = useApp();
  const [filter, setFilter] = useState<Filter>(() => (lsGet("lc:weekfilter") as Filter) || "me");
  const [showTray, setShowTray] = useState(false);
  useEffect(() => lsSet("lc:weekfilter", filter), [filter]);
  const days = weekDays(now).map(dayKey);
  const today = dayKey(now);
  const who = filter === "me" ? me : filter === "them" ? other(me) : null;
  const keep = (x: Item) => !who || isFor(x.owner, who);
  const all = data.house.chores.filter((c) => isDue(c, now)).map((c) => inst(c));
  const weekly = all.filter((i) => i.c.freq === "weekly" && !i.c.prn && !i.skipped);
  const rows = ([me, other(me)] as Person[]).map((p) => {
    const mine = weekly.filter((i) => isFor(i.owner, p));
    return { p, done: mine.filter((i) => i.mark).length, total: mine.length };
  });
  const tray: Item[] = [
    ...data.projects.projects.filter((p) => { const f = projInfo(p, now); return f.thisWeek && !f.future.length; }).map((p) => projectItem(p, now)),
    ...weekly.filter((i) => !i.plan?.day && !i.mark).map((i) => choreItem(i, rooms)),
  ].filter(keep);
  return (
    <section>
      <header className="board-head">
        <h1 className="marker">Week of {fmtShort(parseDay(days[0]))}</h1>
        <p className="soft">Chores and projects, day by day. Each day shows planned time against how much you usually have.</p>
        <Bars rows={rows} />
        <Balance at={now} />
        <Segmented label="Show" value={filter} onChange={setFilter} options={[
          { value: "me", label: "Mine" }, { value: "them", label: NAME[other(me)] }, { value: "all", label: "Both of us" },
        ]} />
        {tray.length > 0 && (
          <button type="button" className="link-btn tray-jump" onClick={() => { setShowTray(true); setTimeout(() => document.querySelector(".room-tray")?.scrollIntoView({ behavior: "smooth", block: "start" }), 30); }}>
            {tray.length} {tray.length === 1 ? "thing needs" : "things need"} a day
          </button>
        )}
      </header>
      {days.map((k) => {
        const items = dayItems(k, data, inst, rooms, now).filter(keep);
        return (
          <div key={k} className={`room lane${k === today ? " lane-today" : ""}${k < today ? " lane-past" : ""}`}>
            <div className="room-head">
              <h3>{DAYS_LONG[parseDay(k).getDay()]} <span className="soft lane-date">{fmtShort(parseDay(k))}</span></h3>
              <LaneLoad day={k} />
            </div>
            {items.length === 0
              ? <p className="lane-empty">{k < today ? "Nothing was planned." : "Open"}</p>
              : <ul className="tasks">{items.map((x) => <ItemRow key={x.key} it={x} showSource showOwner={filter === "all"} plan={k >= today} />)}</ul>}
          </div>
        );
      })}
      <div className="room room-tray">
        <button type="button" className="room-toggle" aria-expanded={showTray} onClick={() => setShowTray(!showTray)}>
          <span>This week, no day yet</span><span className="count">{tray.length}</span>
        </button>
        {showTray && (tray.length === 0
          ? <p className="empty-box">Everything this week has a day. Nice planning.</p>
          : <ul className="tasks">{tray.map((x) => <ItemRow key={x.key} it={x} showSource showOwner={filter === "all"} showPlan plan />)}</ul>)}
      </div>
      <button type="button" className="btn-add" onClick={openCheckin}>Weekly check-in</button>
    </section>
  );
}

function MonthView() {
  const { data, me, now, inst, rooms, loads, openMonthCheckin } = useApp();
  const today = dayKey(now);
  const [sel, setSel] = useState(today);
  const [showDone, setShowDone] = useState(false);
  const [showDue, setShowDue] = useState(false);
  const [dueWho, setDueWho] = useState<Filter>("me");
  const y = now.getFullYear(), m = now.getMonth();
  const first = new Date(y, m, 1), last = new Date(y, m + 1, 0);
  const lead = (first.getDay() + 6) % 7;
  const cells: (string | null)[] = [...Array(lead).fill(null)];
  for (let d = first; d <= last; d = addDays(d, 1)) cells.push(dayKey(d));
  const weeks: Date[] = [];
  for (let w = mondayOf(first); w <= last; w = addDays(w, 7)) weeks.push(w);
  const dueAll = data.house.chores.filter((c) => c.freq !== "weekly" && isDue(c, now)).map((c) => choreItem(inst(c), rooms));
  const due = dueAll.filter((x) => dueWho === "all" || isFor(x.owner, dueWho === "me" ? me : other(me)));
  const dueOpen = due.filter((x) => !x.done && !x.skipped), dueDone = due.filter((x) => x.done || x.skipped);
  const monthProjects = data.projects.projects.filter((p) => projInfo(p, now).thisMonth || (p.status === "done" && p.doneAt && monthKey(new Date(p.doneAt)) === monthKey(now)));
  const selItems = dayItems(sel, data, inst, rooms, now);

  return (
    <section>
      <header className="board-head">
        <h1 className="marker">{MONTHS_LONG[m]}</h1>
        <p className="soft">Tap a day to see what's on it. Bars show how full the day is for each of you.</p>
        <button type="button" className="btn-quiet" onClick={openMonthCheckin}>Plan the month</button>
      </header>
      <div className="cal" role="grid" aria-label={`${MONTHS_LONG[m]} calendar`}>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="cal-head" role="columnheader">{d[0]}</span>)}
        {cells.map((d, n) => d === null ? <span key={`b${n}`} /> : (
          <button key={d} type="button" role="gridcell" aria-selected={d === sel}
            className={`cal-day${d === today ? " cal-today" : ""}${d === sel ? " cal-sel" : ""}${d < today ? " cal-past" : ""}`}
            onClick={() => setSel(d)} aria-label={`${fmtShort(parseDay(d))}: Grant ${fmtMin(loadOf(loads, d, "grant"))}, Cass ${fmtMin(loadOf(loads, d, "cass"))}`}>
            <span className="cal-num">{parseDay(d).getDate()}</span>
            {(["grant", "cass"] as Person[]).map((p) => {
              const l = loadOf(loads, d, p), b = budgetFor(data.settings, p, d);
              return <span key={p} className={`cal-bar${l > b ? " cal-over" : ""}`}><span style={{ width: `${l ? Math.max(12, Math.min(100, b ? (l / b) * 100 : 100)) : 0}%`, background: ink(p) }} /></span>;
            })}
          </button>
        ))}
      </div>

      <div className="room">
        <div className="room-head"><h3>{DAYS_LONG[parseDay(sel).getDay()]}, {fmtShort(parseDay(sel))}</h3><LaneLoad day={sel} /></div>
        {selItems.length === 0
          ? <p className="empty-box">Nothing planned. Use Plan on any chore or project to put it here.</p>
          : <ul className="tasks">{selItems.map((x) => <ItemRow key={x.key} it={x} showSource showOwner plan={sel >= today} />)}</ul>}
      </div>

      <div className="room">
        <div className="room-head"><h3>Week by week</h3></div>
        <ul className="ahead">
          {weeks.map((w) => {
            const ds = weekDays(w).map(dayKey);
            return (
              <li key={dayKey(w)} className="week-load">
                <span>Week of {fmtShort(w)}</span>
                <span className="lane-load">
                  {([me, other(me)] as Person[]).map((p) => {
                    const l = ds.reduce((n, d) => n + loadOf(loads, d, p), 0), b = ds.reduce((n, d) => n + budgetFor(data.settings, p, d), 0);
                    return <span key={p} className={l > b ? "over" : undefined}><b style={{ color: ink(p) }}>{NAME[p][0]}</b> {fmtMin(l)}/{fmtMin(b)}</span>;
                  })}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="room">
        <div className="room-head"><h3>Projects this month</h3><span className="count">{monthProjects.filter((p) => p.status !== "done").length}</span></div>
        {monthProjects.length === 0
          ? <div className="empty-box"><p>No projects picked for {MONTHS_LONG[m]} yet.</p><button type="button" className="btn-quiet" onClick={openMonthCheckin}>Pick some</button></div>
          : <ul className="tasks">{monthProjects.map((p) => <ItemRow key={p.id} it={projectItem(p, now)} showSource showOwner showPlan plan />)}</ul>}
      </div>

      <div className="room">
        <button type="button" className="room-toggle" aria-expanded={showDue} onClick={() => setShowDue(!showDue)}>
          <span>Chores due this month</span><span className="count">{dueOpen.length} left</span>
        </button>
        {showDue && (
          <div className="room-pad"><Segmented small label="Whose chores" value={dueWho} onChange={setDueWho} options={[
            { value: "me", label: "Mine" }, { value: "them", label: NAME[other(me)] }, { value: "all", label: "Both" },
          ]} /></div>
        )}
        {showDue && (dueOpen.length === 0 ? <p className="empty-box">All of these are done.</p>
          : <ul className="tasks">{dueOpen.map((x) => <ItemRow key={x.key} it={x} showSource showOwner={dueWho === "all"} showPlan plan />)}</ul>)}
        {showDue && dueDone.length > 0 && (
          <>
            <button type="button" className="room-toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
              <span>Done or skipped</span><span className="count">{dueDone.length}</span>
            </button>
            {showDone && <ul className="tasks">{dueDone.map((x) => <ItemRow key={x.key} it={x} showSource showOwner />)}</ul>}
          </>
        )}
      </div>
    </section>
  );
}

/* ============================================================ House tab */

function HouseView() {
  const [view, setView] = useState<"chores" | "projects">(() => (lsGet("lc:house") === "projects" ? "projects" : "chores"));
  useEffect(() => lsSet("lc:house", view), [view]);
  return (
    <>
      <div className="subnav">
        <Segmented label="House" value={view} onChange={setView} options={[{ value: "chores", label: "Chores" }, { value: "projects", label: "Projects" }]} />
      </div>
      {view === "chores" ? <ChoresView /> : <ProjectsView />}
    </>
  );
}

/* ============================================================ Chores tab */

function ChoresView() {
  const { data, me, now, inst, rooms } = useApp();
  const [freq, setFreq] = useState<Freq>(() => (lsGet("lc:freq") as Freq) || "weekly");
  const [filter, setFilter] = useState<Filter>(() => (lsGet("lc:filter") as Filter) || "me");
  useEffect(() => { lsSet("lc:freq", freq); lsSet("lc:filter", filter); }, [freq, filter]);
  const who = filter === "me" ? me : filter === "them" ? other(me) : null;
  const month = now.getMonth() + 1;

  const list = data.house.chores.filter((c) => c.freq === freq && isDue(c, now)).map((c) => inst(c));
  const rowsP = ([me, other(me)] as Person[]).map((p) => {
    const mine = list.filter((i) => !i.c.prn && !i.skipped && isFor(i.owner, p));
    return { p, done: mine.filter((i) => i.mark).length, total: mine.length };
  });
  const groups = data.house.rooms.map((r) => ({
    room: r,
    owner: roomOwner(r, data.settings, freq, now),
    items: list.filter((i) => i.c.room === r.id && (!who || isFor(i.owner, who))),
  })).filter((g) => g.items.length);

  const upcoming = freq === "seasonal" ? [1, 2, 3].map((k) => {
    const d = new Date(now.getFullYear(), now.getMonth() + k, 1);
    return { d, items: data.house.chores.filter((c) => c.freq === "seasonal" && c.months?.includes(d.getMonth() + 1) && !c.months?.includes(month)) };
  }) : [];

  const heading = freq === "weekly" ? `Week of ${fmtShort(mondayOf(now))}` : freq === "monthly" ? MONTHS_LONG[now.getMonth()] : `${MONTHS_LONG[now.getMonth()]} upkeep`;
  return (
    <section>
      <header className="board-head">
        <Segmented label="How often" value={freq} onChange={setFreq} options={[
          { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }, { value: "seasonal", label: "Seasonal" },
        ]} />
        <h1 className="marker">{heading}</h1>
        <p className="soft">Everything in the house, by room. Tap Plan to put a chore on a day.</p>
        <p className="soft">{data.settings.mode === "rotate"
          ? freq === "weekly" ? "Rooms trade sides every Monday." : "Rooms trade sides on the 1st."
          : "Everyone keeps their rooms."}</p>
        <Bars rows={rowsP} />
        <Segmented label="Show chores for" value={filter} onChange={setFilter} options={[
          { value: "me", label: "Mine" }, { value: "them", label: NAME[other(me)] }, { value: "all", label: "Everyone" },
        ]} />
      </header>
      {groups.length === 0 && <p className="empty">Nothing here right now. Add chores in Settings → Rooms and chores.</p>}
      {groups.map((g) => (
        <div key={g.room.id} className="room">
          <div className="room-head"><h3>{g.room.name}</h3><OwnerMark owner={g.owner} /></div>
          <ul className="tasks">{g.items.map((i) => <ItemRow key={i.key} it={choreItem(i, rooms)} showPlan showOwner={i.owner !== g.owner} plan />)}</ul>
        </div>
      ))}
      {upcoming.map(({ d, items }) => items.length > 0 && (
        <div key={d.getMonth()} className="room room-ahead">
          <div className="room-head"><h3>Coming in {MONTHS_LONG[d.getMonth()]}</h3></div>
          <ul className="ahead">{items.map((c) => <li key={c.id}><span>{c.title}</span><span className="soft">{rooms.get(c.room)?.name}</span></li>)}</ul>
        </div>
      ))}
    </section>
  );
}

/* ========================================================= Chore sheet */

const SKIP_REASONS = ["Not needed this time", "We're away", "Doing it next week", "Done another way"];

function Notes({ refObj }: { refObj: Ref }) {
  const { data, act, me, now } = useApp();
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const notes = notesFor(data, refObj.type, refObj.id);
  return (
    <div className="notes">
      <h4>Notes</h4>
      {notes.length === 0 && <p className="soft small">No notes yet. Leave one for {NAME[other(me)]}.</p>}
      <ul className="note-list">
        {notes.map((n) => (
          <li key={n.id} className="note" style={{ borderColor: ink(n.by) }}>
            <span className="note-by" style={{ color: ink(n.by) }}>{NAME[n.by]}, {when(n.at, now)}{n.editedAt ? " (edited)" : ""}</span>
            {editing === n.id ? (
              <form className="add-row" onSubmit={(e) => { e.preventDefault(); act.editNote(n, draft); setEditing(null); }}>
                <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Edit note" />
                <button type="button" className="btn-quiet" onClick={() => setEditing(null)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={!draft.trim()}>Save</button>
              </form>
            ) : <span className="note-text">{n.text}</span>}
            {n.by === me && editing !== n.id && (
              <span className="note-actions">
                <button type="button" className="link-btn" onClick={() => { setDraft(n.text ?? ""); setEditing(n.id); }}>Edit</button>
                <button type="button" className="link-btn" onClick={() => act.deleteNote(n)}>Delete</button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <form className="add-row" onSubmit={(e) => { e.preventDefault(); act.note(refObj, text); setText(""); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note" aria-label="Add a note" />
        <button type="submit" className="btn-primary" disabled={!text.trim()}>Post</button>
      </form>
    </div>
  );
}

function ChoreSheet({ choreId, onClose, onEdit }: { choreId: string; onClose: () => void; onEdit: (c: Chore) => void }) {
  const { data, me, now, act, inst, rooms } = useApp();
  const c = data.house.chores.find((x) => x.id === choreId);
  useEffect(() => { if (!c) onClose(); }, [c, onClose]);
  const [mode, setMode] = useState<"none" | "ask" | "skip" | "standard">("none");
  const [askNote, setAskNote] = useState("");
  const [askPerm, setAskPerm] = useState(false);
  const [skipText, setSkipText] = useState("");
  const [std, setStd] = useState(c?.standard ?? "");
  if (!c) return null;
  const i = inst(c);
  const them = other(me);
  const theirs = i.owner === them;
  const today = dayKey(now);
  const pending = data.activity.items.find((a) => a.kind === "request" && a.status === "open" && a.ref?.id === c.id && a.ref.period === i.period);
  const thanked = i.mark && data.activity.items.some((a) => a.kind === "kudos" && a.by === me && a.ref?.id === c.id && a.ref.period === i.period);
  const span = c.months?.length ? monthRange(c.months) : "";
  const freqLabel = c.freq === "weekly" ? `Every week${span ? `, ${span}` : ""}` : c.freq === "monthly" ? `Every month${span ? `, ${span}` : ""}` : `In ${span}`;

  return (
    <Sheet title={c.title} onClose={onClose} action={<button type="button" className="btn-quiet" onClick={() => onEdit(c)}>Edit</button>}>
      <div className="chore-sheet">
        <p className="soft">{rooms.get(c.room)?.name}. {freqLabel}{c.prn ? ", as needed" : ""}.</p>
        <p className="who-line">
          <OwnerMark owner={i.owner} size="sm" />
          <span>{i.owner === "both" ? "Both of you" : i.owner === me ? "Yours" : `${NAME[i.owner]}'s`} {c.freq === "weekly" ? "this week" : "this month"}{i.covering ? " (covering)" : ""}.</span>
        </p>

        {i.mark ? (
          <div className="done-line" style={{ borderColor: ink(i.mark.by) }}>
            <span><b style={{ color: ink(i.mark.by) }}>{i.mark.by === me ? "You" : NAME[i.mark.by]}</b> finished it {when(i.mark.at, now)}.</span>
            <div className="form-actions">
              {i.mark.by !== me && (thanked
                ? <span className="soft">You said thanks</span>
                : <button type="button" className="btn-quiet" onClick={() => act.kudos({ type: "chore", id: c.id, title: c.title, period: i.period }, i.mark!.by)}>Say thanks</button>)}
              <button type="button" className="btn-quiet" onClick={() => act.setDone(i, false)}>Not done after all</button>
            </div>
          </div>
        ) : i.skipped ? (
          <div className="done-line">
            <span>{i.plan!.skip!.by === me ? "You" : NAME[i.plan!.skip!.by]} skipped it: {i.plan!.skip!.reason}.</span>
            <div className="form-actions"><button type="button" className="btn-quiet" onClick={() => act.skip(i, null)}>Put it back on the list</button></div>
          </div>
        ) : (
          <button type="button" className="btn-primary btn-big" onClick={() => { act.setDone(i, true); onClose(); }}>Mark done</button>
        )}

        {!i.mark && !i.skipped && (
          <div className="block">
            <h4>When</h4>
            <PlanControls it={choreItem(i, rooms)} />
            {i.plan?.day && i.plan.dayBy && i.plan.dayBy !== me && <p className="soft small">{NAME[i.plan.dayBy]} picked the day.</p>}
          </div>
        )}

        <div className="block">
          <h4>Done means…</h4>
          {mode === "standard" ? (
            <form className="form" onSubmit={(e) => { e.preventDefault(); act.setStandard(c, std); setMode("none"); }}>
              <textarea rows={3} value={std} onChange={(e) => setStd(e.target.value)} aria-label="Done means"
                placeholder="e.g. Counters cleared and wiped, stove top degreased, sink empty." autoFocus />
              <div className="form-actions">
                <button type="button" className="btn-quiet" onClick={() => { setStd(c.standard ?? ""); setMode("none"); }}>Cancel</button>
                <button type="submit" className="btn-primary">Save</button>
              </div>
            </form>
          ) : c.standard ? (
            <>
              <p className="standard">{c.standard}</p>
              <p className="soft small">
                {c.standardBy ? `Last changed by ${NAME[c.standardBy]}${c.standardAt ? `, ${when(c.standardAt, now)}` : ""}. ` : ""}
                <button type="button" className="link-btn" onClick={() => setMode("standard")}>Edit</button>
              </p>
            </>
          ) : (
            <button type="button" className="btn-quiet" onClick={() => setMode("standard")}>Agree on what done looks like</button>
          )}
        </div>

        <div className="block">
          <h4>Size</h4>
          <Segmented small label="Size" value={choreSize(c)} onChange={(z) => act.setSize(c, z)}
            options={SIZES.map((z) => ({ value: z, label: z }))} />
          <p className="soft small">{SIZE_HINT[choreSize(c)]}</p>
        </div>

        {!i.mark && (
          <div className="block">
            <h4>Share the load</h4>
            {pending ? <RequestCard a={pending} /> : mode === "ask" ? (
              <form className="form" onSubmit={(e) => { e.preventDefault(); act.request(i, askNote, askPerm); setMode("none"); setAskNote(""); }}>
                <label>Note for {NAME[them]} (optional)
                  <input value={askNote} onChange={(e) => setAskNote(e.target.value)} placeholder="Swamped Thursday, can you grab this?" />
                </label>
                <Segmented small label="For how long" value={askPerm ? "perm" : "once"} onChange={(v) => setAskPerm(v === "perm")}
                  options={[{ value: "once", label: c.freq === "weekly" ? "Just this week" : "Just this month" }, { value: "perm", label: "From now on" }]} />
                <div className="form-actions">
                  <button type="button" className="btn-quiet" onClick={() => setMode("none")}>Cancel</button>
                  <button type="submit" className="btn-primary">Send to {NAME[them]}</button>
                </div>
              </form>
            ) : mode === "skip" ? (
              <div className="form">
                <div className="chips">
                  {SKIP_REASONS.map((r) => <button key={r} type="button" className="chip" onClick={() => { act.skip(i, r); setMode("none"); }}>{r}</button>)}
                </div>
                <form className="add-row" onSubmit={(e) => { e.preventDefault(); if (skipText.trim()) { act.skip(i, skipText.trim()); setMode("none"); } }}>
                  <input value={skipText} onChange={(e) => setSkipText(e.target.value)} placeholder="Or type a reason" aria-label="Skip reason" />
                  <button type="submit" className="btn-primary" disabled={!skipText.trim()}>Skip</button>
                </form>
                <button type="button" className="btn-quiet" onClick={() => setMode("none")}>Cancel</button>
              </div>
            ) : (
              <div className="action-list">
                {theirs ? (
                  <>
                    <button type="button" className="btn-quiet" onClick={() => act.take(i)}>I'll do it this time</button>
                    <button type="button" className="btn-quiet" onClick={() => act.nudge(i)}>Send {NAME[them]} a reminder</button>
                  </>
                ) : (
                  <button type="button" className="btn-quiet" onClick={() => setMode("ask")}>Ask {NAME[them]} to take it</button>
                )}
                {!i.skipped && <button type="button" className="btn-quiet" onClick={() => setMode("skip")}>Skip {c.freq === "weekly" ? "this week" : "this month"}</button>}
              </div>
            )}
          </div>
        )}

        <Notes refObj={{ type: "chore", id: c.id, title: c.title }} />

      </div>
    </Sheet>
  );
}

/* ================================================================ Inbox */

const SEEN_KEY = (p: Person) => `lc:seen:${p}`;

interface FeedItem { id: string; at: string; by: Person; node: React.ReactNode; a?: Activity; isRequest?: boolean }

function useFeed(): FeedItem[] {
  const { data, me, now } = useApp();
  return useMemo(() => {
    const byId = new Map(data.house.chores.map((c) => [c.id, c]));
    const items: FeedItem[] = [];
    const cutoff = now.getTime() - 21 * 864e5;
    for (const a of data.activity.items) {
      if (new Date(a.at).getTime() < cutoff && a.status !== "open") continue;
      const who = <b style={{ color: ink(a.by) }}>{a.by === me ? "You" : NAME[a.by]}</b>;
      const t = <b>{a.ref?.title}</b>;
      let node: React.ReactNode = null;
      switch (a.kind) {
        case "note": node = <>{who} left a note on {t}: <span className="quote">“{a.text}”</span></>; break;
        case "kudos": node = <>{who} said thanks for {t} 💛</>; break;
        case "nudge": node = <>{who} sent a reminder about {t}.</>; break;
        case "skip": node = <>{who} skipped {t}: {a.text}.</>; break;
        case "standard": node = <>{who} changed what done means for {t}: <span className="quote">“{a.text}”</span></>; break;
        case "took": node = <>{who} took {t} this time.</>; break;
        case "checkin": node = <>{who} finished the {a.id.startsWith("mcheckin-") ? "monthly" : "weekly"} check-in. <span className="soft">{a.text}</span></>; break;
        case "request": node = null; break;
      }
      items.push({ id: a.id, at: a.answeredAt && a.kind === "request" ? a.answeredAt : a.at, by: a.kind === "request" && a.answeredAt ? a.to! : a.by, node, a, isRequest: a.kind === "request" });
    }
    for (const [k, mark] of Object.entries(data.log.done)) {
      if (new Date(mark.at).getTime() < cutoff) continue;
      const c = byId.get(k.split("|")[1]);
      if (!c) continue;
      items.push({
        id: "done:" + k, at: mark.at, by: mark.by,
        node: <>{<b style={{ color: ink(mark.by) }}>{mark.by === me ? "You" : NAME[mark.by]}</b>} finished <b>{c.title}</b>.</>,
        a: { id: "done:" + k, at: mark.at, by: mark.by, kind: "kudos", ref: { type: "chore", id: c.id, title: c.title, period: k.split("|")[0] } },
      });
    }
    for (const p of data.projects.projects) {
      for (const x of p.sessions ?? []) {
        if (new Date(x.at).getTime() < cutoff) continue;
        items.push({ id: `sess:${p.id}:${x.day}`, at: x.at, by: x.by, node: <>{<b style={{ color: ink(x.by) }}>{x.by === me ? "You" : NAME[x.by]}</b>} worked on <b>{p.task}</b>.</> });
      }
      if (p.status === "done" && p.doneAt && p.doneBy && new Date(p.doneAt).getTime() >= cutoff) {
        items.push({ id: "proj:" + p.id, at: p.doneAt, by: p.doneBy, node: <>{<b style={{ color: ink(p.doneBy) }}>{p.doneBy === me ? "You" : NAME[p.doneBy]}</b>} finished the project <b>{p.task}</b>.</>,
          a: { id: "proj:" + p.id, at: p.doneAt, by: p.doneBy, kind: "kudos", ref: { type: "project", id: p.id, title: p.task } } });
      }
    }
    return items.sort((x, y) => y.at.localeCompare(x.at));
  }, [data, me, now]);
}

/** What this person has seen. `before` is the old "looked at" time; since then each item is remembered by itself,
 *  so an update that arrives late (the other phone had no signal) still shows as new. */
interface Seen { before: string; ids: string[] }
const seenId = (f: FeedItem) => `${f.id}@${f.at}`;
const SEEN_IDS_KEY = (p: Person) => `lc:seenids:${p}`;
function readSeen(me: Person): Seen {
  const s = lsJson<Seen>(SEEN_IDS_KEY(me));
  return s && Array.isArray(s.ids) ? { before: s.before ?? "", ids: s.ids } : { before: lsGet(SEEN_KEY(me)) ?? "", ids: [] };
}
const isNew = (f: FeedItem, me: Person, seen: Seen) => f.by !== me && f.at > seen.before && !seen.ids.includes(seenId(f));

function useUnread() {
  const feed = useFeed();
  const { me } = useApp();
  const [seen, setSeenState] = useState(() => readSeen(me));
  useEffect(() => {
    const f = () => setSeenState(readSeen(me));
    f();
    window.addEventListener("lc:seen", f);
    return () => window.removeEventListener("lc:seen", f);
  }, [me]);
  return feed.filter((f) => isNew(f, me, seen) && !(f.isRequest && f.a?.status === "open" && f.a.to !== me));
}
function markSeen(me: Person, feed: FeedItem[]) {
  lsSet(SEEN_IDS_KEY(me), JSON.stringify({ before: readSeen(me).before, ids: feed.filter((f) => f.by !== me).map(seenId) }));
  lsSet(SEEN_KEY(me), nowIso()); // still kept for older versions of the app
  window.dispatchEvent(new Event("lc:seen"));
}
function summarizeUnread(items: FeedItem[]): string {
  const req = items.filter((i) => i.isRequest && i.a?.status === "open").length;
  const notes = items.filter((i) => i.a?.kind === "note").length;
  const done = items.filter((i) => i.id.startsWith("done:") || i.id.startsWith("proj:")).length;
  const thanks = items.filter((i) => i.a?.kind === "kudos" && !i.id.includes(":")).length;
  const parts = [
    req && `${req} ${req === 1 ? "request" : "requests"}`,
    notes && `${notes} ${notes === 1 ? "note" : "notes"}`,
    thanks && `${thanks} thank-you${thanks === 1 ? "" : "s"}`,
    done && `${done} finished`,
  ].filter(Boolean) as string[];
  const rest = items.length - req - notes - done - thanks;
  if (rest > 0) parts.push(`${rest} other ${rest === 1 ? "update" : "updates"}`);
  return parts.join(", ") + ".";
}

function InboxSheet({ onClose }: { onClose: () => void }) {
  const { me, now, act, data, openChore } = useApp();
  const feed = useFeed();
  const [seen] = useState(() => readSeen(me));
  const shown = useRef(feed);
  shown.current = feed;
  useEffect(() => () => markSeen(me, shown.current), [me]);
  const openRequests = feed.filter((f) => f.isRequest && f.a?.status === "open");
  const rest = feed.filter((f) => !(f.isRequest && f.a?.status === "open"));
  const thankedKeys = new Set(data.activity.items.filter((a) => a.kind === "kudos" && a.by === me).map((a) => `${a.ref?.type}:${a.ref?.id}:${a.ref?.period ?? ""}`));

  return (
    <Sheet title="Inbox" onClose={onClose}>
      {openRequests.length > 0 && (
        <div className="block">
          <h4>Waiting on an answer</h4>
          {openRequests.map((f) => <RequestCard key={f.id} a={f.a!} />)}
        </div>
      )}
      {rest.length === 0 && openRequests.length === 0 && <p className="empty">Nothing here yet. Notes, requests and thank-yous will show up here.</p>}
      <ul className="feed">
        {rest.slice(0, 120).map((f) => {
          const unread = isNew(f, me, seen);
          const a = f.a;
          const canThank = a && f.by !== me && (f.id.startsWith("done:") || f.id.startsWith("proj:"));
          const thanked = canThank && thankedKeys.has(`${a!.ref?.type}:${a!.ref?.id}:${a!.ref?.period ?? ""}`);
          return (
            <li key={f.id} className={unread ? "feed-item feed-unread" : "feed-item"} style={{ borderColor: ink(f.by) }}>
              <div className="feed-text">
                {f.isRequest ? (
                  <>{<b style={{ color: ink(f.by) }}>{f.by === me ? "You" : NAME[f.by]}</b>} {a!.status === "accepted" ? "took" : "couldn't take"} <b>{a!.ref?.title}</b>{a!.status === "accepted" && a!.permanent ? " from now on" : ""}.</>
                ) : f.node}
              </div>
              <div className="feed-foot">
                <span className="soft small">{when(f.at, now)}</span>
                {a?.ref?.type === "chore" && data.house.chores.some((c) => c.id === a.ref!.id) && (
                  <button type="button" className="link-btn" onClick={() => { const c = data.house.chores.find((x) => x.id === a.ref!.id)!; onClose(); openChore(c); }}>Open</button>
                )}
                {canThank && (thanked ? <span className="soft small">Thanked</span>
                  : <button type="button" className="link-btn" onClick={() => act.kudos(a!.ref!, f.by)}>Say thanks</button>)}
              </div>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

/* ============================================================= Check-in */

function checkinDue(data: Data, now: Date) {
  const dow = now.getDay();
  if (![0, 1, 2].includes(dow)) return false;
  const planWeek = weekKey(dow === 0 ? addDays(now, 1) : now);
  if (data.settings.lastCheckin?.week === planWeek) return false;
  // Don't ask on day one: only once there's a week of history to review.
  const reviewWeek = weekKey(dow === 0 ? now : addDays(now, -7));
  return !!data.settings.lastCheckin || Object.keys(data.log.done).some((k) => k.startsWith(reviewWeek + "|"));
}

function CheckinSheet({ onClose }: { onClose: () => void }) {
  const { data, me, now, inst, act } = useApp();
  const [step, setStep] = useState(0);
  const [pq, setPq] = useState("");
  const [pfit, setPfit] = useState<Fit>("any");
  const [showAll, setShowAll] = useState(false);
  const sunday = now.getDay() === 0;
  const reviewDate = sunday ? now : addDays(now, -7);
  const planDate = sunday ? addDays(now, 1) : now;
  const planWeek = weekKey(planDate);
  const review = data.house.chores.filter((c) => c.freq === "weekly" && !c.prn && isDue(c, reviewDate)).map((c) => inst(c, reviewDate));
  const per = (["grant", "cass"] as Person[]).map((p) => {
    const mine = review.filter((i) => isFor(i.owner, p) && !i.skipped);
    const slipped = mine.filter((i) => !i.mark);
    return { p, done: mine.length - slipped.length, total: mine.length, slipped };
  });
  const doneByThem = review.filter((i) => i.mark?.by === other(me)).length;
  const openReqs = data.activity.items.filter((a) => a.kind === "request" && a.status === "open");
  const openProjects = data.projects.projects.filter((p) => p.status !== "done")
    .sort((a, b) => a.priority - b.priority || SIZE_WEIGHT[projectSize(a)] - SIZE_WEIGHT[projectSize(b)]);
  const load = (["grant", "cass"] as Person[]).map((p) => {
    const chores = data.house.chores.filter((c) => c.freq === "weekly" && !c.prn && isDue(c, planDate))
      .map((c) => inst(c, planDate)).filter((i) => isFor(i.owner, p));
    const chorePts = chores.reduce((n, i) => n + SIZE_WEIGHT[choreSize(i.c)], 0);
    const proj = openProjects.filter((x) => projWeek(x) === planWeek && isFor(x.lead, p));
    const projPts = proj.reduce((n, x) => n + SIZE_WEIGHT[projectSize(x)], 0);
    return { p, chorePts, proj, projPts, total: chorePts + projPts };
  });
  const [lo, hi] = [...load].sort((a, b) => a.total - b.total);
  const lopsided = lo.total > 0 && hi.total >= lo.total * 1.5;
  const picked = openProjects.filter((p) => projWeek(p) === planWeek || (p.days ?? []).some((d) => weekKey(parseDay(d)) === planWeek));
  const planDays = weekDays(planDate).map(dayKey);
  const toSchedule = openProjects.filter((p) => { const f = projInfo(p, planDate); return f.thisMonth || f.thisWeek || projWeek(p) === planWeek; });
  const steps = ["How last week went", "Open requests", "Who does what", "Plan the week"];
  const rotating = data.house.rooms.filter((r) => !r.pinned && r.zone !== "shared");

  const finish = () => {
    const s = per.map((x) => `${NAME[x.p]} ${x.done} of ${x.total}`).join(", ");
    act.checkin(planWeek, `Last week: ${s}.${picked.length ? ` Projects: ${picked.map((p) => p.task).join("; ")}.` : ""}`);
    onClose();
  };

  return (
    <Sheet title="Weekly check-in" onClose={onClose} wide>
      <ol className="stepper" aria-label="Steps">
        {steps.map((s, k) => <li key={s} className={k === step ? "step-on" : k < step ? "step-done" : ""}>{s}</li>)}
      </ol>
      <div className="checkin">
        {step === 0 && (
          <>
            <h3>Week of {fmtShort(mondayOf(reviewDate))}</h3>
            <Bars rows={per} />
            <Balance at={reviewDate} label={`Effort so far in ${MONTHS_LONG[reviewDate.getMonth()]}`} />
            {per.map(({ p, slipped }) => slipped.length > 0 && (
              <div key={p} className="block">
                <h4>{p === me ? "You" : NAME[p]} didn't get to</h4>
                <p className="soft">{slipped.map((i) => i.c.title).join(", ")}.</p>
              </div>
            ))}
            {per.every((x) => x.slipped.length === 0) && <p>Everything got done. 🎉</p>}
            {doneByThem > 0 && (
              <button type="button" className="btn-quiet" onClick={() => act.kudos({ type: "chore", id: "week", title: `${doneByThem} chores last week`, period: weekKey(reviewDate) }, other(me))}>
                Thank {NAME[other(me)]} for {doneByThem} chores
              </button>
            )}
          </>
        )}
        {step === 1 && (
          <>
            {openReqs.length === 0 ? <p>No open requests. All square.</p> : openReqs.map((a) => <RequestCard key={a.id} a={a} />)}
          </>
        )}
        {step === 2 && (
          <>
            <p>{data.settings.mode === "rotate" ? "You're taking turns. This week:" : "You're keeping rooms:"}</p>
            {(["grant", "cass"] as Person[]).map((p) => (
              <p key={p} className="side"><OwnerMark owner={p} size="sm" />
                <span>{rotating.filter((r) => roomOwner(r, data.settings, "weekly", planDate) === p).map((r) => r.name).join(", ") || "Nothing"}</span></p>
            ))}
            <div className="form-actions">
              {data.settings.mode === "rotate" ? (
                <>
                  <button type="button" className="btn-quiet" onClick={() => act.settings((d) => ({ ...d, rotation: { ...d.rotation, zoneAStarts: other(d.rotation.zoneAStarts) } }), "swapped sides")}>Swap sides</button>
                  <button type="button" className="btn-quiet" onClick={() => act.lockSplit(planDate)}>Keep this split</button>
                </>
              ) : (
                <button type="button" className="btn-quiet" onClick={() => act.settings((d) => ({ ...d, mode: "rotate" }), "switched to taking turns")}>Go back to taking turns</button>
              )}
            </div>
          </>
        )}
        {step === 3 && (
          <>
            <p className="soft">Put this week's projects on days. They'll show on Today when their day comes.</p>
            <WeekLoadGrid start={planDate} />
            {lopsided && <p className="small late">{NAME[hi.p]}'s week is a lot heavier. Swap a project, or hand off a chore.</p>}
            <h4>Picked for this week or {MONTHS_LONG[planDate.getMonth()]}</h4>
            {toSchedule.length === 0 && <p className="soft small">Nothing picked yet. Add projects below.</p>}
            <ul className="pick-list">
              {toSchedule.map((p) => {
                const f = projInfo(p, planDate);
                return (
                  <li key={p.id} className="cp-row">
                    <div className="cp-head">
                      <span className="pick-text"><span>{p.task}</span>
                        <span className="soft small"><SizeTag size={projectSize(p)} /> {p.category}{f.carriedWeek ? ", from last week" : f.carriedMonth && p.month ? `, from ${monthName(p.month)}` : ""}</span></span>
                      <OwnerMark owner={p.lead} size="sm" />
                    </div>
                    <div className="chips">
                      {planDays.map((d) => {
                        const on = !!p.days?.includes(d);
                        return <DayChip key={d} day={d} owner={p.lead} on={on}
                          onClick={() => act.planProject(p, { days: on ? (p.days ?? []).filter((x) => x !== d) : [...(p.days ?? []), d] }, on ? `off ${DAYS_LONG[parseDay(d).getDay()]}` : `on ${DAYS_LONG[parseDay(d).getDay()]}`)} />;
                      })}
                    </div>
                  </li>
                );
              })}
            </ul>
            <h4>Add projects to this week</h4>
            <input className="search" type="search" placeholder="Search projects" value={pq} onChange={(e) => setPq(e.target.value)} aria-label="Search projects to pick" />
            <FitPicker value={pfit} onChange={setPfit} />
            {(() => {
              const matches = [...openProjects].sort((a, b) => Number(projWeek(b) === planWeek) - Number(projWeek(a) === planWeek)).filter((p) => projWeek(p) === planWeek || ((!pq || `${p.task} ${p.category}`.toLowerCase().includes(pq.toLowerCase())) && fits(projectSize(p), pfit)));
              const shown = showAll || pq ? matches : matches.slice(0, 25);
              return (<>
            <ul className="pick-list">
              {shown.map((p) => {
                const on = projWeek(p) === planWeek;
                return (
                  <li key={p.id}>
                    <button type="button" aria-pressed={on} className={on ? "pick pick-on" : "pick"} onClick={() => act.planProject(p, { week: on ? null : planWeek }, on ? "off this week" : "this week")}>
                      <Check on={on} color={ink(p.lead === "both" ? me : p.lead)} />
                      <span className="pick-text"><span>{p.task}</span><span className="soft small"><SizeTag size={projectSize(p)} /> {p.category}, {PRIORITY[p.priority].toLowerCase()} priority</span></span>
                      <OwnerMark owner={p.lead} size="sm" />
                    </button>
                  </li>
                );
              })}
            </ul>
            {shown.length < matches.length && (
              <button type="button" className="btn-quiet" onClick={() => setShowAll(true)}>Show all {matches.length} open projects</button>
            )}
              </>);
            })()}
          </>
        )}
      </div>
      <div className="form-actions sheet-foot">
        {step > 0 && <button type="button" className="btn-quiet" onClick={() => setStep(step - 1)}>Back</button>}
        {step < steps.length - 1
          ? <button type="button" className="btn-primary" onClick={() => setStep(step + 1)}>Next</button>
          : <button type="button" className="btn-primary" onClick={finish}>Finish check-in</button>}
      </div>
    </Sheet>
  );
}

function monthCheckinDue(data: Data, now: Date) {
  if (now.getDate() > 7) return false;
  const mk = monthKey(now);
  if (data.settings.lastMonthCheckin?.month === mk) return false;
  const pmk = monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  return !!data.settings.lastMonthCheckin || Object.values(data.log.done).some((x) => monthKey(new Date(x.at)) === pmk);
}

function MonthCheckinSheet({ onClose }: { onClose: () => void }) {
  const { data, me, now, inst, rooms, act } = useApp();
  const [step, setStep] = useState(0);
  const [pq, setPq] = useState("");
  const [pfit, setPfit] = useState<Fit>("any");
  const [showAll, setShowAll] = useState(false);
  const mk = monthKey(now);
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const pmk = monthKey(prev);
  const byId = new Map(data.house.chores.map((c) => [c.id, c]));
  const stats = (["grant", "cass"] as Person[]).map((p) => {
    const chores = Object.entries(data.log.done).filter(([k, x]) => x.by === p && monthKey(new Date(x.at)) === pmk && byId.has(k.split("|")[1])).length;
    const projects = data.projects.projects.filter((x) => x.status === "done" && x.doneBy === p && x.doneAt && monthKey(new Date(x.doneAt)) === pmk);
    return { p, chores, projects };
  });
  const due = data.house.chores.filter((c) => c.freq !== "weekly" && isDue(c, now)).map((c) => choreItem(inst(c), rooms));
  const open = data.projects.projects.filter((p) => p.status !== "done").sort((a, b) => a.priority - b.priority || SIZE_WEIGHT[projectSize(a)] - SIZE_WEIGHT[projectSize(b)]);
  const picked = open.filter((p) => projInfo(p, now).thisMonth);
  const days: string[] = [];
  for (let d = parseDay(dayKey(now)), end = new Date(now.getFullYear(), now.getMonth() + 1, 0); d <= end; d = addDays(d, 1)) days.push(dayKey(d));
  const load = (["grant", "cass"] as Person[]).map((p) => {
    const mine = picked.filter((x) => isFor(x.lead, p));
    const mins = mine.reduce((n, x) => n + SIZE_MIN[projectSize(x)], 0);
    const free = days.reduce((n, d) => n + budgetFor(data.settings, p, d), 0);
    return { p, mine, mins, free };
  });
  const steps = ["How last month went", "Due this month", "Projects for the month"];
  const finish = () => {
    act.monthCheckin(mk, `${MONTHS_LONG[now.getMonth()]} projects: ${picked.map((p) => p.task).join("; ") || "none yet"}.`);
    onClose();
  };
  return (
    <Sheet title={`Plan ${MONTHS_LONG[now.getMonth()]}`} onClose={onClose} wide>
      <ol className="stepper" aria-label="Steps">
        {steps.map((t, k) => <li key={t} className={k === step ? "step-on" : k < step ? "step-done" : ""}>{t}</li>)}
      </ol>
      <div className="checkin">
        {step === 0 && (
          <>
            <h3>{MONTHS_LONG[prev.getMonth()]}</h3>
            {stats.map(({ p, chores, projects }) => (
              <p key={p}><b style={{ color: ink(p) }}>{p === me ? "You" : NAME[p]}</b>: {chores} chores{projects.length ? `, and finished ${projects.map((x) => x.task).join(", ")}` : ""}.</p>
            ))}
            <Balance at={prev} label={`Effort in ${MONTHS_LONG[prev.getMonth()]}`} />
          </>
        )}
        {step === 1 && (
          <>
            <p className="soft">Monthly and seasonal chores due in {MONTHS_LONG[now.getMonth()]}. Tap Plan to put one on a day now, or leave it for the weekly check-ins.</p>
            <ul className="tasks tasks-card">{due.map((x) => <ItemRow key={x.key} it={x} showSource showOwner showPlan plan />)}</ul>
          </>
        )}
        {step === 2 && (
          <>
            <div className="load">
              {load.map((x) => (
                <div key={x.p} className="load-row">
                  <span className="progress-name" style={{ color: ink(x.p) }}>{NAME[x.p]}</span>
                  <span className="load-bar"><span style={{ width: `${x.free ? Math.min(100, (x.mins / x.free) * 100) : 0}%`, background: ink(x.p) }} /></span>
                  <span className="small soft">{x.mine.length ? `${sizeTally(x.mine.map(projectSize))}, about ${fmtMin(x.mins)}` : "No projects yet"} of roughly {fmtMin(x.free)} free this month</span>
                </div>
              ))}
            </div>
            <input className="search" type="search" placeholder="Search projects" value={pq} onChange={(e) => setPq(e.target.value)} aria-label="Search projects for the month" />
            <FitPicker value={pfit} onChange={setPfit} />
            {(() => {
              const isOn = (p: Project) => p.month === mk || projInfo(p, now).thisMonth;
              const matches = open.filter((p) => isOn(p) || ((!pq || `${p.task} ${p.category}`.toLowerCase().includes(pq.toLowerCase())) && fits(projectSize(p), pfit)))
                .sort((a, b) => Number(isOn(b)) - Number(isOn(a)));
              const shown = showAll || pq ? matches : matches.slice(0, 25);
              return (
                <>
                  <ul className="pick-list">
                    {shown.map((p) => {
                      const f = projInfo(p, now);
                      const on = p.month === mk || f.thisMonth;
                      return (
                        <li key={p.id}>
                          <button type="button" aria-pressed={on} className={on ? "pick pick-on" : "pick"}
                            onClick={() => act.planProject(p, { month: on ? null : mk, ...(on && projWeek(p) && projWeek(p)! < weekKey(now) ? { week: null } : {}) }, on ? `off ${MONTHS_LONG[now.getMonth()]}` : `sometime in ${MONTHS_LONG[now.getMonth()]}`)}>
                            <Check on={on} color={ink(p.lead === "both" ? me : p.lead)} />
                            <span className="pick-text"><span>{p.task}</span>
                              <span className="soft small"><SizeTag size={projectSize(p)} /> {p.category}, {PRIORITY[p.priority].toLowerCase()} priority{f.carriedMonth && p.month ? `, from ${monthName(p.month)}` : ""}</span></span>
                            <OwnerMark owner={p.lead} size="sm" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {shown.length < matches.length && <button type="button" className="btn-quiet" onClick={() => setShowAll(true)}>Show all {matches.length} open projects</button>}
                </>
              );
            })()}
          </>
        )}
      </div>
      <div className="form-actions sheet-foot">
        {step > 0 && <button type="button" className="btn-quiet" onClick={() => setStep(step - 1)}>Back</button>}
        {step < steps.length - 1
          ? <button type="button" className="btn-primary" onClick={() => setStep(step + 1)}>Next</button>
          : <button type="button" className="btn-primary" onClick={finish}>Finish</button>}
      </div>
    </Sheet>
  );
}

/* ============================================================= Projects */

const PRIORITY = ["", "Highest", "High", "Medium", "Low", "Lowest"];
const STATUS: Record<Status, string> = { todo: "To do", doing: "In progress", done: "Done" };

function ProjectsView() {
  const { data, me, now, openProject, openPlan } = useApp();
  const [lead, setLead] = useState<"all" | Owner>("all");
  const [view, setView] = useState<"planned" | "open" | "done">("open");
  const [sort, setSort] = useState<"priority" | "easy" | "category">("priority");
  const [draft, setDraft] = useState<Project | null>(null);
  const [q, setQ] = useState("");
  const [fit, setFit] = useFit("lc:pfit");
  const list = data.projects.projects
    .filter((p) => fits(projectSize(p), fit))
    .filter((p) => view === "done" ? p.status === "done" : view === "planned" ? projInfo(p, now).thisMonth : p.status !== "done")
    .filter((p) => lead === "all" || p.lead === lead)
    .filter((p) => !q || `${p.task} ${p.category} ${p.notes ?? ""}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => {
      if (view !== "done" && a.status !== b.status) return a.status === "doing" ? -1 : 1;
      const sz = SIZE_WEIGHT[projectSize(a)] - SIZE_WEIGHT[projectSize(b)];
      if (sort === "easy") return sz || a.priority - b.priority;
      if (sort === "category") return a.category.localeCompare(b.category) || a.priority - b.priority;
      return a.priority - b.priority || sz;
    });
  const openCount = data.projects.projects.filter((p) => p.status !== "done" && isFor(p.lead, me)).length;
  const plannedCount = data.projects.projects.filter((p) => projInfo(p, now).thisMonth).length;
  return (
    <section>
      <header className="board-head">
        <h1 className="marker">House projects</h1>
        <p className="soft">{openCount} open with your name on them. Tap Plan to put one on a day, a week or the month.</p>
        <Segmented label="Show" value={view} onChange={setView} options={[
          { value: "planned", label: `Planned${plannedCount ? ` (${plannedCount})` : ""}` }, { value: "open", label: "Open" }, { value: "done", label: "Done" },
        ]} />
        <Segmented label="Lead" value={lead} onChange={setLead} options={[
          { value: "all", label: "All" }, { value: "grant", label: "Grant" }, { value: "cass", label: "Cass" }, { value: "both", label: "Together" },
        ]} />
        <FitPicker value={fit} onChange={setFit} />
        <div className="toolbar">
          <input className="search" type="search" placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search projects" />
          <label className="select"><span className="sr">Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="priority">Priority first</option><option value="easy">Smallest first</option><option value="category">By room</option>
            </select>
          </label>
        </div>
      </header>
      <button type="button" className="btn-add" onClick={() => setDraft({ id: uid("p"), task: "", category: "General", priority: 3, effort: 4, size: "M", lead: me, status: "todo" })}>Add a project</button>
      {list.length === 0 && <p className="empty">{view === "done" ? "Nothing finished yet." : view === "planned" ? "Nothing planned yet. Tap Plan on a project, or use the monthly check-in." : "No open projects match."}</p>}
      <ul className="projects">
        {list.map((p) => {
          const notes = notesFor(data, "project", p.id).length;
          const it = projectItem(p, now);
          const pl = planLabel(it, now);
          return (
            <li key={p.id} className={`project prio-${p.priority}`}>
              <button type="button" className="project-main" onClick={() => openProject(p.id)}>
                <span className="project-title">{p.task}</span>
                <span className="project-meta">
                  <SizeTag size={projectSize(p)} /><span>{p.category}</span><span>{PRIORITY[p.priority]} priority</span>
                  {p.cost && <span>{p.cost}</span>}
                  {p.status === "doing" && <span className="tag-doing">In progress</span>}
                  {pl && p.status !== "done" && <span className={pl.late ? "late" : "tag-doing"}>{pl.text}</span>}
                  {it.tag && p.status !== "done" && <span className="late">{it.tag}</span>}
                  {notes > 0 && <span>{notes} {notes === 1 ? "note" : "notes"}</span>}
                  {p.status === "done" && p.doneBy && <span style={{ color: ink(p.doneBy) }}>{NAME[p.doneBy]}, {when(p.doneAt!, now)}</span>}
                </span>
              </button>
              <div className="project-side">
                <OwnerMark owner={p.lead} size="sm" />
                {p.status !== "done" && <button type="button" className="btn-small" onClick={() => openPlan(it)} aria-label={`Plan ${p.task}`}>Plan</button>}
              </div>
            </li>
          );
        })}
      </ul>
      {draft && <ProjectForm p={draft} isNew onClose={() => setDraft(null)} />}
    </section>
  );
}

/** A project's card: plan it, log work, finish it, hand it off, talk about it. Edit opens the form. */
function ProjectSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, act, now, me } = useApp();
  const p = data.projects.projects.find((x) => x.id === id);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [askNote, setAskNote] = useState("");
  useEffect(() => { if (!p) onClose(); }, [p, onClose]);
  if (!p) return null;
  if (editing) return <ProjectForm p={p} onClose={() => setEditing(false)} />;
  const z = projectSize(p);
  const today = dayKey(now);
  const workedToday = !!p.sessions?.some((x) => x.day === today);
  const them = other(me);
  const pending = data.activity.items.find((a) => a.kind === "request" && a.status === "open" && a.ref?.type === "project" && a.ref.id === p.id);
  const sessions = [...(p.sessions ?? [])].sort((a, b) => b.day.localeCompare(a.day));
  return (
    <Sheet title={p.task} onClose={onClose} action={<button type="button" className="btn-quiet" onClick={() => setEditing(true)}>Edit</button>}>
      <div className="chore-sheet">
        <p className="soft">
          <SizeTag size={z} /> {SIZE_HINT[z]}. {p.category}, {PRIORITY[p.priority].toLowerCase()} priority.{p.cost ? ` About ${p.cost}.` : ""}
        </p>
        <p className="who-line">
          <OwnerMark owner={p.lead} size="sm" />
          <span>{p.lead === "both" ? "You lead this together." : p.lead === me ? "You lead this." : `${NAME[p.lead]} leads this.`}</span>
        </p>
        {p.status === "done" ? (
          <div className="done-line" style={{ borderColor: p.doneBy ? ink(p.doneBy) : undefined }}>
            <span>{p.doneBy ? <><b style={{ color: ink(p.doneBy) }}>{p.doneBy === me ? "You" : NAME[p.doneBy]}</b> finished it {when(p.doneAt!, now)}.</> : "Finished."}</span>
            <div className="form-actions">
              {p.doneBy && p.doneBy !== me && <button type="button" className="btn-quiet" onClick={() => act.kudos({ type: "project", id: p.id, title: p.task }, p.doneBy!)}>Say thanks</button>}
              <button type="button" className="btn-quiet" onClick={() => act.projectStatus(p, "todo")}>Reopen</button>
            </div>
          </div>
        ) : isBig(z) ? (
          <div className="form-actions form-actions-start">
            <button type="button" className={workedToday ? "btn-quiet" : "btn-primary"} onClick={() => act.session(p, today, !workedToday)}>
              {workedToday ? "Worked on it today ✓" : "Worked on it today"}
            </button>
            <button type="button" className="btn-quiet" onClick={() => act.projectStatus(p, "done")}>Mark finished</button>
          </div>
        ) : (
          <button type="button" className="btn-primary btn-big" onClick={() => act.projectStatus(p, "done")}>Mark done</button>
        )}

        {p.status !== "done" && (
          <div className="block">
            <h4>When</h4>
            <PlanControls it={projectItem(p, now)} />
          </div>
        )}

        {sessions.length > 0 && (
          <div className="block">
            <h4>Work so far</h4>
            <ul className="ahead">
              {sessions.map((x) => <li key={x.day}><span>{DAYS_LONG[parseDay(x.day).getDay()]}, {fmtShort(parseDay(x.day))}</span><span style={{ color: ink(x.by) }}>{NAME[x.by]}</span></li>)}
            </ul>
          </div>
        )}

        {(p.notes || p.links) && (
          <div className="block">
            <h4>Details</h4>
            {p.notes && <p className="standard">{p.notes}</p>}
            {p.links && (/^https?:\/\//.test(p.links) ? <a href={p.links} target="_blank" rel="noreferrer">Open link</a> : <p className="soft">{p.links}</p>)}
          </div>
        )}

        {p.status !== "done" && p.lead !== "both" && (
          <div className="block">
            <h4>Share the load</h4>
            {pending ? <RequestCard a={pending} /> : p.lead === them ? (
              <div className="action-list"><button type="button" className="btn-quiet" onClick={() => act.takeProject(p)}>I'll lead this</button></div>
            ) : asking ? (
              <form className="form" onSubmit={(e) => { e.preventDefault(); act.requestProject(p, askNote); setAsking(false); setAskNote(""); }}>
                <label>Note for {NAME[them]} (optional)<input value={askNote} onChange={(e) => setAskNote(e.target.value)} /></label>
                <div className="form-actions">
                  <button type="button" className="btn-quiet" onClick={() => setAsking(false)}>Cancel</button>
                  <button type="submit" className="btn-primary">Send to {NAME[them]}</button>
                </div>
              </form>
            ) : (
              <div className="action-list"><button type="button" className="btn-quiet" onClick={() => setAsking(true)}>Ask {NAME[them]} to take it</button></div>
            )}
          </div>
        )}

        <Notes refObj={{ type: "project", id: p.id, title: p.task }} />
      </div>
    </Sheet>
  );
}

function ProjectForm({ p, isNew, onClose }: { p: Project; isNew?: boolean; onClose: () => void }) {
  const { data, act, me } = useApp();
  const [f, setF] = useState<Project>(p);
  const [was] = useState<Project>(p);
  const set = <K extends keyof Project>(k: K, v: Project[K]) => setF((x) => ({ ...x, [k]: v }));
  const categories = [...new Set(data.projects.projects.map((x) => x.category))].sort();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.task.trim()) return;
    const live = data.projects.projects.find((x) => x.id === p.id);
    const out: Project = {
      ...(live ?? f), task: f.task.trim(), category: f.category, priority: f.priority, effort: f.effort, size: f.size,
      lead: f.lead, status: f.status, cost: f.cost, notes: f.notes, links: f.links,
    };
    if (out.status === "done" && live?.status !== "done") { out.doneAt = nowIso(); out.doneBy = me; }
    act.saveProject(out, live ? { ...live, task: was.task, category: was.category, priority: was.priority, effort: was.effort, size: was.size,
      lead: was.lead, status: was.status, cost: was.cost, notes: was.notes, links: was.links } : was);
    onClose();
  };
  return (
    <Sheet title={isNew ? "New project" : "Edit project"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>What needs doing<input required value={f.task} onChange={(e) => set("task", e.target.value)} /></label>
        <label>Room or area<input list="cats" value={f.category} onChange={(e) => set("category", e.target.value)} />
          <datalist id="cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></label>
        <div className="form-row">
          <label>Priority<select value={f.priority} onChange={(e) => set("priority", Number(e.target.value))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{PRIORITY[n]}</option>)}</select></label>
          <label>Size<select value={projectSize(f)} onChange={(e) => { const z = e.target.value as Size; setF((x) => ({ ...x, size: z, effort: effortFromSize[z] })); }}>
            {SIZES.map((z) => <option key={z} value={z}>{z}: {SIZE_HINT[z]}</option>)}</select></label>
        </div>
        <div className="form-row">
          <label>Lead<select value={f.lead} onChange={(e) => set("lead", e.target.value as Owner)}><option value="grant">Grant</option><option value="cass">Cass</option><option value="both">Together</option></select></label>
          <label>Status<select value={f.status} onChange={(e) => set("status", e.target.value as Status)}>{(Object.keys(STATUS) as Status[]).map((st) => <option key={st} value={st}>{STATUS[st]}</option>)}</select></label>
        </div>
        <label>Estimated cost<input value={f.cost ?? ""} placeholder="$40–80" onChange={(e) => set("cost", e.target.value || undefined)} /></label>
        <label>Details<textarea rows={3} value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value || undefined)} /></label>
        <label>Links<input value={f.links ?? ""} placeholder="Product page, quote, how-to" onChange={(e) => set("links", e.target.value || undefined)} /></label>
        <div className="form-actions">
          {!isNew && <button type="button" className="btn-danger" onClick={() => { act.removeProject(p); onClose(); }}>Delete</button>}
          <button type="button" className="btn-quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary">{isNew ? "Add project" : "Save project"}</button>
        </div>
      </form>
    </Sheet>
  );
}

/* ================================================================ Lists */

function ListsView() {
  const { data, me, now, mutate, toast } = useApp();
  const [active, setActive] = useState(() => lsGet("lc:list") || data.lists.lists[0]?.id || "");
  const [text, setText] = useState("");
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const [name, setName] = useState("");
  const list = data.lists.lists.find((l) => l.id === active) ?? data.lists.lists[0];
  useEffect(() => { if (list) lsSet("lc:list", list.id); }, [list]);
  const N = NAME[me];
  const editList = (id: string, fn: (l: List) => void, msg: string) =>
    mutate("lists", (d) => { const l = d.lists.find((x) => x.id === id); if (l) fn(l); return d; }, msg);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || !list) return;
    const item: ListItem = { id: uid("i"), text: t, done: false, by: me, at: nowIso() };
    editList(list.id, (l) => { if (!l.items.some((x) => x.id === item.id)) l.items.push(item); }, `${N} added "${t}" to ${list.name}`);
    setText("");
  };
  const toggle = (i: ListItem) => {
    const prev = { done: i.done, by: i.by, at: i.at };
    editList(list!.id, (l) => { const x = l.items.find((y) => y.id === i.id); if (x) { x.done = !prev.done; x.by = me; x.at = nowIso(); } }, `${N} ${i.done ? "unchecked" : "checked"} "${i.text}"`);
    toast(i.done ? `Unchecked ${i.text}` : `Checked ${i.text}`, () =>
      editList(list!.id, (l) => { const x = l.items.find((y) => y.id === i.id); if (x) Object.assign(x, prev); }, `${N} undid "${i.text}"`));
  };
  const saveName = (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    if (naming === "new") {
      const id = uid("l");
      mutate("lists", (d) => { if (!d.lists.some((x) => x.id === id)) d.lists.push({ id, name: n, items: [] }); return d; }, `${N} made a list: ${n}`);
      setActive(id);
    } else if (list) editList(list.id, (l) => { l.name = n; }, `${N} renamed ${list.name} to ${n}`);
    setNaming(null);
  };
  const item = list?.items.find((x) => x.id === openItem);

  return (
    <section>
      <header className="board-head">
        <h1 className="marker">Lists</h1>
        <p className="soft">Restock, Lowe's runs, anything you want to share.</p>
        <div className="chips">
          {data.lists.lists.map((l) => (
            <button key={l.id} type="button" aria-pressed={l.id === list?.id} className={l.id === list?.id ? "chip chip-on" : "chip"} onClick={() => setActive(l.id)}>
              {l.name}<span className="chip-n">{l.items.filter((i) => !i.done).length}</span>
            </button>
          ))}
          <button type="button" className="chip chip-new" onClick={() => { setName(""); setNaming("new"); }}>New list</button>
        </div>
      </header>
      {naming && (
        <form className="add-row" onSubmit={saveName}>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={naming === "new" ? "Name the new list" : "New name"} aria-label="List name" />
          <button type="button" className="btn-quiet" onClick={() => setNaming(null)}>Cancel</button>
          <button type="submit" className="btn-primary">Save</button>
        </form>
      )}
      {list && (
        <>
          <form className="add-row" onSubmit={add}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Add to ${list.name}`} aria-label={`Add to ${list.name}`} />
            <button type="submit" className="btn-primary" disabled={!text.trim()}>Add</button>
          </form>
          {list.items.length === 0 && <p className="empty">This list is empty. Add the first thing above.</p>}
          <ul className="tasks tasks-card">
            {[...list.items].sort((a, b) => Number(a.done) - Number(b.done)).map((i) => {
              const notes = notesFor(data, "item", i.id).length;
              return (
                <li key={i.id} className={`task${i.done ? " task-done" : ""}`}>
                  <button type="button" className="task-check" aria-pressed={i.done} aria-label={i.done ? `Uncheck ${i.text}` : `Check ${i.text}`} onClick={() => toggle(i)}>
                    <Check on={i.done} color={i.done && i.by ? ink(i.by) : "currentColor"} />
                  </button>
                  <button type="button" className="task-open" onClick={() => setOpenItem(i.id)}>
                    <span className="task-title">{i.text}</span>
                    <span className="task-meta">
                      {i.by && i.at && <span style={{ color: ink(i.by) }}>{i.done ? "Got it: " : "Added by "}{NAME[i.by]}, {when(i.at, now)}</span>}
                      {notes > 0 && <span>{notes} {notes === 1 ? "note" : "notes"}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="list-actions">
            {list.items.some((i) => i.done) && (
              <button type="button" className="btn-quiet" onClick={() => {
                const removed = list.items.filter((i) => i.done);
                editList(list.id, (l) => { l.items = l.items.filter((i) => !i.done); }, `${N} cleared checked items from ${list.name}`);
                toast(`Cleared ${removed.length} checked`, () => editList(list.id, (l) => { for (const r of removed) if (!l.items.some((x) => x.id === r.id)) l.items.push(asRemoved(r)); }, `${N} restored checked items`));
              }}>Clear checked items</button>
            )}
            <button type="button" className="btn-quiet" onClick={() => { setName(list.name); setNaming("rename"); }}>Rename list</button>
            <button type="button" className="btn-quiet btn-quiet-danger" onClick={() => {
              const snapshot = clone(list);
              mutate("lists", (d) => ({ ...d, lists: d.lists.filter((l) => l.id !== list.id) }), `${N} deleted list ${list.name}`);
              setActive(data.lists.lists.find((l) => l.id !== list.id)?.id ?? "");
              toast(`Deleted ${list.name}`, () => mutate("lists", (d) => { if (!d.lists.some((l) => l.id === snapshot.id)) d.lists.push(asRemoved(snapshot)); return d; }, `${N} restored list ${snapshot.name}`));
            }}>Delete list</button>
          </div>
        </>
      )}
      {item && list && (
        <ItemSheet item={item} list={list} onClose={() => setOpenItem(null)}
          onSave={(t) => editList(list.id, (l) => { const x = l.items.find((y) => y.id === item.id); if (x) x.text = t; }, `${N} renamed "${item.text}" to "${t}"`)}
          onDelete={() => {
            const snapshot = clone(item);
            editList(list.id, (l) => { l.items = l.items.filter((x) => x.id !== item.id); }, `${N} removed "${item.text}"`);
            setOpenItem(null);
            toast(`Removed ${item.text}`, () => editList(list.id, (l) => { if (!l.items.some((x) => x.id === snapshot.id)) l.items.push(asRemoved(snapshot)); }, `${N} restored "${snapshot.text}"`));
          }} />
      )}
    </section>
  );
}

function ItemSheet({ item, list, onClose, onSave, onDelete }: { item: ListItem; list: List; onClose: () => void; onSave: (t: string) => void; onDelete: () => void }) {
  const [t, setT] = useState(item.text);
  return (
    <Sheet title={item.text} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (t.trim()) { onSave(t.trim()); onClose(); } }}>
        <label>Item<input value={t} onChange={(e) => setT(e.target.value)} /></label>
        <div className="form-actions">
          <button type="button" className="btn-danger" onClick={onDelete}>Remove</button>
          <button type="submit" className="btn-primary">Save</button>
        </div>
      </form>
      <Notes refObj={{ type: "item", id: item.id, title: item.text, list: list.id }} />
    </Sheet>
  );
}

/* ============================================================== Settings */

function SettingsSheet({ config, onConfig, onEdit, onClose, zoom, setZoom }: {
  config: Config; onConfig: (c: Config | null) => void; onEdit: () => void; onClose: () => void;
  zoom: string; setZoom: (z: string) => void;
}) {
  const { data, me, now, act } = useApp();
  const s = data.settings;
  const rotating = data.house.rooms.filter((r) => !r.pinned && r.zone !== "shared");
  const myInk = s.colors?.[me] ?? DEFAULT_INK[me];
  const theirInk = s.colors?.[other(me)] ?? DEFAULT_INK[other(me)];
  return (
    <Sheet title="Settings" onClose={onClose}>
      <div className="settings">
        <section>
          <h3>Who's using this phone</h3>
          <Segmented label="You are" value={me} onChange={(p) => onConfig({ ...config, me: p })}
            options={[{ value: "grant", label: "Grant" }, { value: "cass", label: "Cass" }]} />
        </section>
        <section>
          <h3>Your ink color</h3>
          <p className="soft">Your check marks, notes and initials use this color on both phones.</p>
          <div className="swatches" role="group" aria-label="Ink color">
            {INKS.map((c) => (
              <button key={c.id} type="button" aria-pressed={myInk === c.id} aria-label={c.name} title={c.id === theirInk ? `${c.name} (${NAME[other(me)]}'s)` : c.name}
                disabled={c.id === theirInk} className={myInk === c.id ? "swatch swatch-on" : "swatch"}
                style={{ background: c.light }} onClick={() => act.settings((d) => ({ ...d, colors: { ...d.colors, [me]: c.id } }), `picked ${c.name.toLowerCase()} ink`)} />
            ))}
          </div>
        </section>
        <section>
          <h3>Text size</h3>
          <Segmented label="Text size" value={zoom} onChange={setZoom}
            options={[{ value: "0.92", label: "Smaller" }, { value: "1", label: "Standard" }, { value: "1.12", label: "Larger" }]} />
        </section>
        <section>
          <h3>Who does which rooms</h3>
          <Segmented label="Room ownership" value={s.mode}
            onChange={(m) => act.settings((d) => ({ ...d, mode: m }), `switched to ${m === "rotate" ? "taking turns" : "keeping rooms"}`)}
            options={[{ value: "rotate", label: "Take turns" }, { value: "fixed", label: "Keep rooms" }]} />
          {s.mode === "rotate" ? (
            <>
              <p className="soft">Two sides of the house swap every Monday. Monthly and seasonal chores swap on the 1st. Offices stay put; the bedroom is shared.</p>
              {(["grant", "cass"] as Person[]).map((p) => (
                <p key={p} className="side"><OwnerMark owner={p} size="sm" /><span>This week: {rotating.filter((r) => roomOwner(r, s, "weekly", now) === p).map((r) => r.name).join(", ") || "nothing"}</span></p>
              ))}
              <div className="form-actions">
                <button type="button" className="btn-quiet" onClick={() => act.settings((d) => ({ ...d, rotation: { ...d.rotation, zoneAStarts: other(d.rotation.zoneAStarts) } }), "swapped sides")}>Swap sides</button>
                <button type="button" className="btn-primary" onClick={() => act.lockSplit(now)}>Keep this split</button>
              </div>
            </>
          ) : (
            <>
              <p className="soft">Everyone keeps the rooms below until you switch back to taking turns.</p>
              <ul className="owners">
                {data.house.rooms.map((r) => (
                  <li key={r.id}><span>{r.name}</span>
                    <select aria-label={`Owner of ${r.name}`} value={r.fixedOwner} onChange={(e) => act.setFixed(r, e.target.value as Owner)}>
                      <option value="grant">Grant</option><option value="cass">Cass</option><option value="both">Together</option>
                    </select>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <section>
          <h3>Your time for house stuff</h3>
          <p className="soft">Roughly how much time you usually have each day. The planner uses it to flag busy days and suggest lighter ones.</p>
          <ul className="budgets">
            {[1, 2, 3, 4, 5, 6, 0].map((dow) => (
              <li key={dow}>
                <span>{DAYS_LONG[dow]}</span>
                <select aria-label={`${DAYS_LONG[dow]} time`} value={budgetOf(s, me)[dow] ?? 0} onChange={(e) => act.setBudget(dow, Number(e.target.value))}>
                  {BUDGET_OPTIONS.map((m) => <option key={m} value={m}>{m === 0 ? "None" : fmtMin(m)}</option>)}
                </select>
              </li>
            ))}
          </ul>
          <p className="soft small">{NAME[other(me)]}: {[1, 2, 3, 4, 5, 6, 0].map((dow) => `${DAYS[dow]} ${fmtMin(budgetOf(s, other(me))[dow] ?? 0)}`).join(", ")}.</p>
        </section>
        <section>
          <h3>Rooms and chores</h3>
          <p className="soft">{data.house.rooms.length} rooms, {data.house.chores.length} chores.</p>
          <button type="button" className="btn-primary" onClick={onEdit}>Edit rooms and chores</button>
        </section>
        <section>
          <h3>Sync</h3>
          <p className="soft">{config.mode === "local" ? "Not syncing. Changes stay on this phone until you connect GitHub." : <>Saving to <b>{config.repo}</b>. Updates from the other phone show up within 30 seconds, or right away when you reopen the app.</>}</p>
          <div className="form-actions">
            <button type="button" className="btn-quiet" onClick={() => onConfig(null)}>{config.mode === "local" ? "Connect GitHub" : "Change token or repo"}</button>
          </div>
        </section>
      </div>
    </Sheet>
  );
}

/* ================================================================ Editor */

function Editor({ onClose, startChore }: { onClose: () => void; startChore?: Chore }) {
  const { data, me, act } = useApp();
  const [roomId, setRoomId] = useState(startChore?.room ?? data.house.rooms[0]?.id ?? "");
  const [editing, setEditing] = useState<Chore | null>(startChore ?? null);
  const [roomEdit, setRoomEdit] = useState<Room | null>(null);
  const room = data.house.rooms.find((r) => r.id === roomId);
  const chores = data.house.chores.filter((c) => c.room === roomId);

  if (editing) return <ChoreForm c={editing} rooms={data.house.rooms} isNew={!data.house.chores.some((x) => x.id === editing.id)}
    onSave={(c) => { act.saveChore(c, editing); setEditing(null); if (startChore) onClose(); }}
    onClose={() => { setEditing(null); if (startChore) onClose(); }}
    onDelete={(c) => { act.removeChore(c); setEditing(null); if (startChore) onClose(); }} />;
  if (roomEdit) return <RoomForm r={roomEdit} isNew={!data.house.rooms.some((x) => x.id === roomEdit.id)}
    areas={[...new Set(data.house.rooms.map((r) => r.area))]} hasChores={data.house.chores.some((c) => c.room === roomEdit.id)}
    onSave={(r) => { act.saveRoom(r, roomEdit); setRoomId(r.id); setRoomEdit(null); }} onClose={() => setRoomEdit(null)}
    onDelete={(r) => { act.removeRoom(r); setRoomId(data.house.rooms.find((x) => x.id !== r.id)?.id ?? ""); setRoomEdit(null); }} />;

  return (
    <Sheet title="Rooms and chores" onClose={onClose}>
      <div className="form">
        <label>Room
          <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>{data.house.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        </label>
        <div className="form-actions">
          {room && <button type="button" className="btn-quiet" onClick={() => setRoomEdit(room)}>Edit this room</button>}
          <button type="button" className="btn-quiet" onClick={() => setRoomEdit({ id: uid("r"), name: "", area: "Main floor", zone: "A", fixedOwner: me })}>Add a room</button>
        </div>
        {(["weekly", "monthly", "seasonal"] as Freq[]).map((f) => {
          const items = chores.filter((c) => c.freq === f);
          return (
            <div key={f} className="edit-group">
              <h4>{f === "weekly" ? "Weekly" : f === "monthly" ? "Monthly" : "Seasonal"}</h4>
              {items.length === 0 && <p className="soft">None yet.</p>}
              <ul className="edit-list">
                {items.map((c) => (
                  <li key={c.id}><button type="button" onClick={() => setEditing(c)}>
                    <span>{c.title}</span>
                    <span className="soft">{[c.prn && "as needed", c.months?.length && monthRange(c.months), c.owner && `always ${NAME[c.owner]}`, `size ${choreSize(c)}`].filter(Boolean).join("; ")}</span>
                  </button></li>
                ))}
              </ul>
            </div>
          );
        })}
        <button type="button" className="btn-add" onClick={() => setEditing({ id: uid("c"), title: "", room: roomId, freq: "weekly" })}>Add a chore to {room?.name ?? "this room"}</button>
      </div>
    </Sheet>
  );
}

function ChoreForm({ c, rooms, isNew, onSave, onDelete, onClose }: {
  c: Chore; rooms: Room[]; isNew: boolean; onSave: (c: Chore) => void; onDelete: (c: Chore) => void; onClose: () => void;
}) {
  const [f, setF] = useState<Chore>(c);
  const [err, setErr] = useState<string | null>(null);
  const [limit, setLimit] = useState(() => c.freq !== "seasonal" && !!c.months?.length);
  const set = <K extends keyof Chore>(k: K, v: Chore[K]) => setF((x) => ({ ...x, [k]: v }));
  const toggleMonth = (m: number) => { const ms = new Set(f.months ?? []); ms.has(m) ? ms.delete(m) : ms.add(m); set("months", [...ms].sort((a, b) => a - b)); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.title.trim()) return;
    const out: Chore = { ...f, title: f.title.trim() };
    if (out.freq !== "seasonal" && !limit) delete out.months;
    else if (!out.months?.length) { setErr("Pick at least one month."); return; }
    if (!out.prn) delete out.prn;
    if (!out.owner) delete out.owner;
    if (!out.note) delete out.note;
    onSave(out);
  };
  return (
    <Sheet title={isNew ? "New chore" : "Edit chore"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Chore<input required value={f.title} onChange={(e) => set("title", e.target.value)} /></label>
        <label>Room<select value={f.room} onChange={(e) => set("room", e.target.value)}>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>How often
          <select value={f.freq} onChange={(e) => set("freq", e.target.value as Freq)}>
            <option value="weekly">Every week</option><option value="monthly">Every month</option><option value="seasonal">Certain months</option>
          </select>
        </label>
        {f.freq !== "seasonal" && (
          <label className="inline"><input type="checkbox" checked={limit} onChange={(e) => setLimit(e.target.checked)} />Only in certain months (like mowing)</label>
        )}
        {(f.freq === "seasonal" || limit) && (
          <fieldset className="months"><legend>Months</legend>
            {MONTHS.map((m, i) => <button key={m} type="button" aria-pressed={!!f.months?.includes(i + 1)} className={f.months?.includes(i + 1) ? "chip chip-on" : "chip"} onClick={() => toggleMonth(i + 1)}>{m}</button>)}
          </fieldset>
        )}
        {err && <p className="error" role="alert">{err}</p>}
        <label className="inline"><input type="checkbox" checked={!!f.prn} onChange={(e) => set("prn", e.target.checked)} />Only as needed (doesn't count toward progress)</label>
        <label>Who does it
          <select value={f.owner ?? ""} onChange={(e) => set("owner", (e.target.value || undefined) as Owner | undefined)}>
            <option value="">Whoever has the room</option><option value="grant">Always Grant</option><option value="cass">Always Cass</option><option value="both">Together</option>
          </select>
        </label>
        <label>Size
          <select value={choreSize(f)} onChange={(e) => setF((x) => { const y = { ...x, size: e.target.value as Size }; delete y.effort; return y; })}>
            {SIZES.map((z) => <option key={z} value={z}>{z}: {SIZE_HINT[z]}</option>)}
          </select>
        </label>
        <label>Tip<input value={f.note ?? ""} placeholder="Products, where the supplies are" onChange={(e) => set("note", e.target.value)} /></label>
        <div className="form-actions">
          {!isNew && <button type="button" className="btn-danger" onClick={() => onDelete(c)}>Remove</button>}
          <button type="submit" className="btn-primary">{isNew ? "Add chore" : "Save chore"}</button>
        </div>
      </form>
    </Sheet>
  );
}

function RoomForm({ r, isNew, areas, hasChores, onSave, onDelete, onClose }: {
  r: Room; isNew: boolean; areas: string[]; hasChores: boolean; onSave: (r: Room) => void; onDelete: (r: Room) => void; onClose: () => void;
}) {
  const [f, setF] = useState<Room>(r);
  const set = <K extends keyof Room>(k: K, v: Room[K]) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Sheet title={isNew ? "New room" : "Edit room"} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (f.name.trim()) onSave({ ...f, name: f.name.trim(), pinned: f.pinned || undefined }); }}>
        <label>Name<input required value={f.name} onChange={(e) => set("name", e.target.value)} /></label>
        <label>Part of the house<input list="areas" value={f.area} onChange={(e) => set("area", e.target.value)} /><datalist id="areas">{areas.map((a) => <option key={a} value={a} />)}</datalist></label>
        <label>When taking turns
          <select value={f.zone} onChange={(e) => set("zone", e.target.value as Zone)}>
            <option value="A">Side A</option><option value="B">Side B</option><option value="shared">Shared, always both of you</option>
          </select>
        </label>
        <label>When keeping rooms, it belongs to
          <select value={f.fixedOwner} onChange={(e) => set("fixedOwner", e.target.value as Owner)}><option value="grant">Grant</option><option value="cass">Cass</option><option value="both">Together</option></select>
        </label>
        <label className="inline"><input type="checkbox" checked={!!f.pinned} onChange={(e) => set("pinned", e.target.checked)} />Never rotate this room (like an office)</label>
        <div className="form-actions">
          {!isNew && <button type="button" className="btn-danger" disabled={hasChores} onClick={() => onDelete(r)}>Remove room</button>}
          <button type="submit" className="btn-primary">{isNew ? "Add room" : "Save room"}</button>
        </div>
        {!isNew && hasChores && <p className="soft">To remove this room, move or remove its chores first.</p>}
      </form>
    </Sheet>
  );
}

/* ================================================================= Setup */

function Setup({ initial, onDone }: { initial: Config; onDone: (c: Config) => void }) {
  const [f, setF] = useState<Config>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.me) { setErr("Pick who you are first."); return; }
    setBusy(true); setErr(null);
    try {
      const cfg: Config = { ...f, mode: "github", repo: f.repo.trim(), token: f.token.trim() };
      await new GitHubStore(cfg).load("settings", true);
      onDone(cfg);
    } catch (e) {
      setErr(e instanceof TypeError ? "Can't reach GitHub. Check your connection." : (e as Error).message);
    } finally { setBusy(false); }
  };
  return (
    <main className="setup">
      <h1 className="marker">Lovetta chores</h1>
      <p>Chores, house projects and shared lists for Grant and Cass.</p>
      <form className="form" onSubmit={connect}>
        <fieldset className="who"><legend>Who are you?</legend>
          <Segmented label="You are" value={f.me ?? ("" as Person)} onChange={(p) => setF({ ...f, me: p })}
            options={[{ value: "grant", label: "Grant" }, { value: "cass", label: "Cass" }]} />
        </fieldset>
        <label>Household key
          <input type="password" autoComplete="off" value={f.token} placeholder="github_pat_…" onChange={(e) => setF({ ...f, token: e.target.value })} required />
        </label>
        <details className="help">
          <summary>Where do I get the key?</summary>
          <p><b>Cass:</b> ask Grant to send it to you, then paste it here. You both use the same key.</p>
          <p><b>Grant:</b> make one on <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">GitHub's new token page</a>, choose only the <b>lovetta-chores-data</b> repo, and give it <b>Contents: read and write</b>.</p>
          <p>The key stays on this phone.</p>
        </details>
        <details className="help"><summary>Advanced</summary>
          <label>Data repo<input value={f.repo} onChange={(e) => setF({ ...f, repo: e.target.value })} /></label>
        </details>
        {err && <p className="error" role="alert">{err}</p>}
        <button type="submit" className="btn-primary btn-big" disabled={busy}>{busy ? "Connecting…" : "Connect"}</button>
        <button type="button" className="btn-quiet" onClick={() => { if (!f.me) { setErr("Pick who you are first."); return; } onDone({ ...f, mode: "local" }); }}>Try it without syncing</button>
      </form>
    </main>
  );
}

/* =================================================================== App */

type Tab = "today" | "plan" | "house" | "lists";
const TABS: { id: Tab; label: string }[] = [
  { id: "today", label: "Today" }, { id: "plan", label: "Plan" }, { id: "house", label: "House" }, { id: "lists", label: "Lists" },
];
const OLD_TABS: Record<string, Tab> = { week: "plan", chores: "house", projects: "house" };

function App() {
  const [config, setConfig] = useState<Config>(loadConfig);
  const [setup, setSetup] = useState(() => !config.me || !config.mode);
  const store = useMemo<Store | null>(() => {
    if (setup || !config.mode) return null;
    return config.mode === "local" ? new LocalStore() : new GitHubStore(config);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setup, config.mode, config.repo, config.branch, config.token]);
  const { data, error, sync, waiting, retry, mutate, clearError } = useData(store, config.repo);
  const [tab, setTab] = useState<Tab>(() => { const t = lsGet("lc:tab") ?? ""; return TABS.some((x) => x.id === t) ? (t as Tab) : OLD_TABS[t] ?? "today"; });
  const [panel, setPanel] = useState<null | { kind: "settings" } | { kind: "editor"; chore?: Chore } | { kind: "chore"; id: string } | { kind: "inbox" }
    | { kind: "checkin" } | { kind: "mcheckin" } | { kind: "project"; id: string } | { kind: "plan"; what: "chore" | "project"; id: string }>(null);
  const [now, setNow] = useState(() => new Date());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [zoom, setZoomState] = useState(() => lsGet("lc:zoom") || "1");
  const dark = useDark();

  useEffect(() => lsSet("lc:tab", tab), [tab]);
  useEffect(() => {
    // Also the moment the app comes back: a phone put away on Sunday must not check Monday's chores off for last week.
    const f = () => setNow(new Date());
    const id = window.setInterval(f, 60_000);
    document.addEventListener("visibilitychange", f);
    window.addEventListener("focus", f);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", f); window.removeEventListener("focus", f); };
  }, []);

  const toast = useCallback((text: string, undo?: () => void, action?: ToastAction) => {
    const id = Date.now() + Math.random();
    setToasts([{ id, text, undo, action }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 9000 : undo ? 6500 : 3500);
  }, []);

  const me = config.me!;
  const rooms = useMemo(() => new Map((data?.house.rooms ?? []).map((r) => [r.id, r])), [data?.house.rooms]);
  const inst = useCallback((c: Chore, at: Date = now): Inst => {
    const period = periodKey(c.freq, at);
    const key = `${period}|${c.id}`;
    const plan = data!.plans.items[key];
    const base = baseOwner(c, rooms, data!.settings, at);
    const owner: Owner = plan?.owner ?? base;
    return { c, key, period, owner, covering: !!plan?.owner && plan.owner !== base, mark: data!.log.done[key], plan, skipped: !!plan?.skip };
  }, [data, rooms, now]);
  const act = useMemo(() => (data ? makeActions(data, me, mutate, toast) : null), [data, me, mutate, toast]);
  const loads = useMemo(() => (data ? computeLoads(data, inst) : new Map() as Loads), [data, inst]);

  const closePanel = useCallback(() => setPanel(null), []);

  if (setup) return <Setup initial={config} onDone={(c) => { saveConfig(c); setConfig(c); setSetup(false); }} />;

  const updateConfig = (c: Config | null) => { if (!c) { setPanel(null); setSetup(true); return; } saveConfig(c); setConfig(c); };
  const inkFor = (p: Person) => INKS.find((x) => x.id === (data?.settings.colors?.[p] ?? DEFAULT_INK[p])) ?? INKS[0];
  const style = {
    "--grant": dark ? inkFor("grant").dark : inkFor("grant").light,
    "--cass": dark ? inkFor("cass").dark : inkFor("cass").light,
    "--me": `var(--${me})`,
    "--zoom": zoom,
  } as React.CSSProperties;

  const ctx: Ctx | null = data && act ? {
    data, me, now, rooms, mutate, inst, act, toast, loads,
    openChore: (c) => setPanel({ kind: "chore", id: c.id }),
    openProject: (id) => setPanel({ kind: "project", id }),
    openPlan: (it) => setPanel({ kind: "plan", what: it.kind, id: it.kind === "chore" ? it.inst!.c.id : it.project!.id }),
    openInbox: () => setPanel({ kind: "inbox" }),
    openCheckin: () => setPanel({ kind: "checkin" }),
    openMonthCheckin: () => setPanel({ kind: "mcheckin" }),
    goTab: (t) => { setTab(t); window.scrollTo(0, 0); },
  } : null;

  return (
    <div className="app" style={style}>
      {ctx ? (
        <AppCtx.Provider value={ctx}>
          <TopBar sync={sync} waiting={waiting} local={config.mode === "local"} onInbox={() => setPanel({ kind: "inbox" })} onSettings={() => setPanel({ kind: "settings" })} />
          {error && <ErrorBanner error={error} onRetry={retry} onDismiss={clearError} />}
          <main className="main">
            {tab === "today" ? <TodayView /> : tab === "plan" ? <PlanView /> : tab === "house" ? <HouseView /> : <ListsView />}
          </main>
          {panel?.kind === "settings" && <SettingsSheet config={config} onConfig={updateConfig} onEdit={() => setPanel({ kind: "editor" })} onClose={() => setPanel(null)}
            zoom={zoom} setZoom={(z) => { setZoomState(z); lsSet("lc:zoom", z); }} />}
          {panel?.kind === "editor" && <Editor startChore={panel.chore} onClose={() => setPanel(panel.chore ? { kind: "chore", id: panel.chore.id } : { kind: "settings" })} />}
          {panel?.kind === "chore" && <ChoreSheet choreId={panel.id} onClose={closePanel} onEdit={(c) => setPanel({ kind: "editor", chore: c })} />}
          {panel?.kind === "inbox" && <InboxSheet onClose={() => setPanel(null)} />}
          {panel?.kind === "checkin" && <CheckinSheet onClose={() => setPanel(null)} />}
          {panel?.kind === "mcheckin" && <MonthCheckinSheet onClose={() => setPanel(null)} />}
          {panel?.kind === "project" && <ProjectSheet id={panel.id} onClose={closePanel} />}
          {panel?.kind === "plan" && <PlanSheet kind={panel.what} id={panel.id} onClose={closePanel} />}
        </AppCtx.Provider>
      ) : (
        <>
          <header className="top"><span className="brand">Lovetta</span></header>
          {error && <ErrorBanner error={error} onRetry={retry} onDismiss={clearError} />}
          <main className="main"><p className="empty">{error ? "Couldn't load the house. Check the message above." : "Loading the house…"}</p></main>
        </>
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span>{t.text}</span>
            {t.action && <button type="button" onClick={() => { t.action!.run(); setToasts([]); }}>{t.action.label}</button>}
            {t.undo && <button type="button" onClick={() => { t.undo!(); setToasts([]); }}>Undo</button>}
          </div>
        ))}
      </div>
      <nav className="tabs" aria-label="Sections">
        {TABS.map((t) => (
          <button key={t.id} type="button" aria-current={tab === t.id ? "page" : undefined} className={tab === t.id ? "tab tab-on" : "tab"}
            onClick={() => { setTab(t.id); window.scrollTo(0, 0); }}>{t.label}</button>
        ))}
      </nav>
    </div>
  );
}

function TopBar({ sync, waiting, local, onInbox, onSettings }: { sync: SyncState; waiting: number; local: boolean; onInbox: () => void; onSettings: () => void }) {
  const unread = useUnread();
  const { data, me } = useApp();
  const asks = data.activity.items.filter((a) => a.kind === "request" && a.status === "open" && a.to === me).length;
  const badge = Math.max(unread.length, asks);
  return (
    <header className="top">
      <span className="brand">Lovetta</span>
      <span className={`sync sync-${sync}`} role="status" aria-label={local ? "Not syncing" : sync === "idle" ? "Synced" : undefined}>
        {local ? "Not syncing" : sync === "saving" ? "Saving…" : sync === "error" || sync === "offline" ? (waiting ? `${waiting} waiting` : sync === "error" ? "Not saved" : "Offline") : <span className="sync-ok" title="Synced">✓</span>}
      </span>
      <button type="button" className="btn-quiet btn-inbox" onClick={onInbox} aria-label={badge ? `Inbox, ${badge} new` : "Inbox"}>
        Inbox{badge > 0 && <span className="badge">{badge}</span>}
      </button>
      <button type="button" className="btn-quiet" onClick={onSettings}>Settings</button>
    </header>
  );
}

function ErrorBanner({ error, onRetry, onDismiss }: { error: string; onRetry: () => void; onDismiss: () => void }) {
  return (
    <div className="banner" role="alert">
      <span>{error}</span>
      <span className="form-actions">
        <button type="button" className="btn-quiet" onClick={onDismiss}>Dismiss</button>
        <button type="button" className="btn-primary" onClick={onRetry}>Try again</button>
      </span>
    </div>
  );
}

/* ================================================================ styles */

const CSS = `
:root {
  --board: #F3F6F5; --sheet: #FFFFFF; --ink: #1E2B30; --ink-soft: #5A6A6F; --rule: #D3DCDA;
  --both: #3F6B4F; --tile: #E9BFC3; --tile-soft: #F7E6E8; --danger: #A12A1C; --late: #A04A12;
  --radius: 12px; --tabs-h: 64px;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --board: #172125; --sheet: #1F2B30; --ink: #E3EBE9; --ink-soft: #9DADB1; --rule: #34454B;
    --both: #9CC6A8; --tile: #6C3C43; --tile-soft: #33272A; --danger: #F08A7C; --late: #F0A36B;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body { background: var(--board); color: var(--ink); font: 16px/1.45 "Atkinson Hyperlegible Next", "Atkinson Hyperlegible", system-ui, sans-serif; -webkit-font-smoothing: antialiased; -webkit-tap-highlight-color: transparent; }
button, input, select, textarea { font: inherit; color: inherit; }
button { touch-action: manipulation; }
a { color: var(--me, #2457A6); }
:focus-visible { outline: 3px solid var(--me, #2457A6); outline-offset: 2px; border-radius: 6px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.soft { color: var(--ink-soft); }
.small { font-size: 13px; }
.marker { font-family: "Kalam", "Marker Felt", cursive; font-weight: 700; letter-spacing: -0.01em; }
.quote { font-style: italic; }

.app { max-width: 680px; margin: 0 auto; min-height: 100dvh; padding-bottom: calc(var(--tabs-h) + env(safe-area-inset-bottom) + 72px); zoom: var(--zoom, 1); }
.top { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 8px; padding: calc(10px + env(safe-area-inset-top)) 16px 10px; background: var(--board); border-bottom: 1px solid var(--rule); }
.brand { font-family: "Kalam", cursive; font-weight: 700; font-size: 22px; flex: 1; min-width: 0; }
.top .btn-quiet { white-space: nowrap; padding: 8px 14px; }
.sync-ok { color: var(--both); font-weight: 700; font-size: 16px; }
.sync { font-size: 13px; color: var(--ink-soft); }
.sync-saving { color: var(--ink); }
.sync-error, .sync-offline { color: var(--danger); }
.btn-inbox { position: relative; }
.badge { display: inline-grid; place-items: center; min-width: 22px; height: 22px; margin-left: 6px; padding: 0 6px; border-radius: 99px; background: var(--danger); color: #fff; font-size: 13px; font-weight: 700; }
.main { padding: 0 16px; }
.banner { margin: 12px 16px 0; padding: 12px; border-radius: var(--radius); background: var(--tile-soft); border: 1px solid var(--tile); display: grid; gap: 8px; }

.board-head { padding: 20px 0 8px; display: grid; gap: 12px; }
.board-head h1 { margin: 0; font-size: clamp(30px, 8vw, 40px); line-height: 1.05; }
.board-head p { margin: 0; }

.progress { display: grid; gap: 6px; }
.progress-row { display: grid; grid-template-columns: 52px 1fr auto; gap: 10px; align-items: center; font-size: 14px; }
.progress-name { font-weight: 700; }
.progress-track { height: 8px; border-radius: 99px; background: var(--rule); overflow: hidden; }
.progress-fill { display: block; height: 100%; border-radius: 99px; transition: width .35s ease; }
.progress-num { color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.balance { display: grid; gap: 6px; font-size: 14px; }
.balance-label { display: flex; justify-content: space-between; gap: 10px; font-weight: 700; }
.balance-label .soft { font-weight: 400; }
.balance-bar { display: flex; height: 8px; border-radius: 99px; overflow: hidden; gap: 2px; }
.balance-bar span { display: block; transition: flex .35s ease; }

.seg { display: flex; background: var(--sheet); border: 1px solid var(--rule); border-radius: 99px; padding: 3px; gap: 2px; }
.seg button { flex: 1; border: 0; background: none; padding: 8px 10px; border-radius: 99px; cursor: pointer; font-size: 15px; min-height: 42px; color: var(--ink-soft); }
.seg .seg-on { background: var(--ink); color: var(--board); font-weight: 700; }
.seg-small button { min-height: 36px; font-size: 14px; padding: 6px 8px; }

.toolbar { display: flex; gap: 10px; align-items: center; }
.toolbar .search { flex: 1; }
.select select, .search, .form input, .form select, .form textarea, .add-row input, .owners select, .chore-sheet textarea {
  width: 100%; border: 1px solid var(--rule); background: var(--sheet); border-radius: 10px; padding: 9px 12px; min-height: 44px;
}
.select select { width: auto; }

.room { background: var(--sheet); border: 1px solid var(--rule); border-radius: var(--radius); margin: 14px 0; overflow: hidden; }
.room-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px 4px; }
.room-head h3 { margin: 0; font-size: 18px; }
.room-quiet { background: transparent; }
.room-tray { border-style: dashed; }
.room-ahead { background: transparent; border-style: dashed; }
.room-toggle { width: 100%; display: flex; justify-content: space-between; align-items: center; background: none; border: 0; padding: 14px; cursor: pointer; font-weight: 700; text-align: left; min-height: 52px; }
.room-toggle::after { content: "›"; font-size: 22px; transition: transform .2s; color: var(--ink-soft); }
.room-toggle[aria-expanded="true"]::after { transform: rotate(90deg); }
.count { margin-left: auto; margin-right: 8px; color: var(--ink-soft); font-weight: 400; font-variant-numeric: tabular-nums; }
.room-head .count { margin: 0; }
.empty-box { padding: 6px 14px 14px; margin: 0; display: grid; gap: 10px; justify-items: start; color: var(--ink-soft); }
.empty-box p { margin: 0; }

.tasks { list-style: none; margin: 0; padding: 0 0 4px; }
.tasks-card { background: var(--sheet); border: 1px solid var(--rule); border-radius: var(--radius); }
.task { display: flex; align-items: stretch; }
.tasks .task + .task { border-top: 1px solid var(--rule); }
.task-check { flex: none; width: 56px; display: grid; place-items: center; background: none; border: 0; cursor: pointer; padding: 0; }
.task-open { flex: 1; text-align: left; background: none; border: 0; padding: 12px 14px 12px 0; cursor: pointer; display: grid; gap: 2px; min-height: 54px; align-content: center; }
.task-check:active, .task-open:active { background: var(--tile-soft); }
.task-owner { display: grid; place-items: center; padding-right: 14px; }
.check { width: 30px; height: 30px; }
.check-box { fill: none; stroke: var(--ink-soft); stroke-width: 1.6; }
.check-box-dashed { stroke-dasharray: 3 3; }
.check-mark { fill: none; stroke-width: 3.4; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 30; stroke-dashoffset: 30; animation: draw .32s cubic-bezier(.3,.7,.4,1) forwards; }
@keyframes draw { to { stroke-dashoffset: 0; } }
.task-title { font-size: 16px; }
.task-done .task-title { color: var(--ink-soft); text-decoration: line-through; text-decoration-color: var(--ink-soft); }
.task-skipped .task-title { color: var(--ink-soft); }
.task-meta { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: 13px; color: var(--ink-soft); }
.task-by { font-family: "Kalam", cursive; font-size: 15px; line-height: 1.15; }
.late { color: var(--late); font-weight: 700; }

.owner { font-family: "Kalam", cursive; font-weight: 700; line-height: 1; border: 2px solid currentColor; border-radius: 999px; display: inline-grid; place-items: center; flex: none; }
.owner-md { min-width: 34px; height: 34px; padding: 0 6px; font-size: 17px; }
.owner-sm { min-width: 28px; height: 28px; padding: 0 5px; font-size: 14px; }

.lane { margin: 10px 0; }
.lane-today { border: 2px solid var(--me); }
.lane-past { opacity: .72; }
.lane-date { font-weight: 400; font-size: 15px; }
.lane-badge { font-size: 13px; font-weight: 700; color: var(--me); }
.lane-empty { margin: 0; padding: 2px 14px 12px; color: var(--ink-soft); font-size: 14px; }

.tray-jump { justify-self: start; }
.sheet-actions { display: flex; gap: 8px; }
.size { display: inline-grid; place-items: center; min-width: 26px; height: 20px; padding: 0 5px; border-radius: 6px; font-size: 12px; font-weight: 700; letter-spacing: .02em; border: 1px solid var(--rule); color: var(--ink-soft); background: var(--board); vertical-align: 1px; }
.size-L { color: var(--ink); border-color: var(--ink-soft); }
.size-XL { color: var(--board); background: var(--ink); border-color: var(--ink); }
.fit { display: grid; grid-template-columns: auto 1fr; gap: 10px; align-items: center; }
.fit-label { font-weight: 700; font-size: 14px; }
.fit .seg button { padding: 6px 4px; font-size: 13px; }
.link-row { width: 100%; display: flex; justify-content: space-between; gap: 12px; background: none; border: 0; padding: 4px 0; text-align: left; cursor: pointer; }
.link-row .soft { display: inline-flex; gap: 6px; align-items: center; white-space: nowrap; }
.load { display: grid; gap: 8px; background: var(--sheet); border: 1px solid var(--rule); border-radius: var(--radius); padding: 12px; }
.load p { margin: 0; }
.load-row { display: grid; grid-template-columns: 52px 1fr; gap: 4px 10px; align-items: center; }
.load-row .small { grid-column: 2; }
.load-bar { height: 8px; border-radius: 99px; background: var(--rule); overflow: hidden; }
.load-bar span { display: block; height: 100%; border-radius: 99px; }
.note-actions { display: flex; gap: 14px; }
.room-pad { padding: 0 14px 10px; }
.subnav { position: sticky; top: calc(57px + env(safe-area-inset-top)); z-index: 4; background: var(--board); padding: 10px 0 6px; }
.task-plan { display: grid; place-items: center; padding-right: 12px; }
.task-project .task-title::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 2px; background: var(--ink-soft); margin-right: 8px; vertical-align: 2px; transform: rotate(45deg); }
.plan-controls { display: grid; gap: 10px; }
.plan-week { display: grid; gap: 6px; }
.plan-week-label { font-size: 13px; font-weight: 700; color: var(--ink-soft); }
.chip.day-chip { flex-direction: column; gap: 2px; padding: 6px 8px 7px; min-width: 52px; min-height: 58px; border-radius: 12px; align-items: stretch; }
.day-name { font-size: 14px; font-weight: 700; text-align: center; }
.day-date { font-size: 12px; text-align: center; opacity: .75; }
.day-meter { height: 4px; border-radius: 99px; background: var(--rule); overflow: hidden; }
.day-meter span { display: block; height: 100%; background: var(--both); }
.day-busy .day-meter span { background: var(--late); }
.day-over .day-meter span { background: var(--danger); }
.day-none:not(.chip-on) { opacity: .6; }
.day-suggested { box-shadow: 0 0 0 2px var(--both); }
.chip-on .day-meter { background: rgba(255,255,255,.25); }
.lane-load { display: inline-flex; gap: 10px; font-size: 13px; color: var(--ink-soft); font-variant-numeric: tabular-nums; flex-wrap: wrap; justify-content: flex-end; }
.lane-load .over { color: var(--danger); font-weight: 700; }
.week-load { align-items: center; }
.next-up { background: var(--sheet); border: 2px dashed var(--me); border-radius: var(--radius); padding: 12px 0 12px; margin: 14px 0; display: grid; gap: 6px; }
.next-up .next-label { padding: 0 14px; font-weight: 700; }
.next-up .form-actions { padding: 0 14px; }
.form-actions-start { justify-content: flex-start; }
.cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; margin: 6px 0 4px; }
.cal-head { text-align: center; font-size: 12px; font-weight: 700; color: var(--ink-soft); padding: 2px 0; }
.cal-day { background: var(--sheet); border: 1px solid var(--rule); border-radius: 10px; min-height: 54px; padding: 4px 4px 6px; display: grid; gap: 3px; align-content: start; cursor: pointer; text-align: left; }
.cal-num { font-size: 13px; font-weight: 700; }
.cal-bar { display: block; height: 4px; border-radius: 99px; background: transparent; overflow: hidden; }
.cal-bar span { display: block; height: 100%; border-radius: 99px; }
.cal-over { box-shadow: 0 0 0 1px var(--danger); }
.cal-today { border: 2px solid var(--me); }
.cal-sel { background: var(--tile-soft); }
.cal-past { opacity: .6; }
.wlg { display: grid; gap: 4px; background: var(--sheet); border: 1px solid var(--rule); border-radius: var(--radius); padding: 10px; }
.wlg-row { display: grid; grid-template-columns: 22px repeat(7, 1fr); gap: 3px; align-items: center; }
.wlg-head { text-align: center; font-size: 12px; font-weight: 700; color: var(--ink-soft); }
.wlg-name { font-family: "Kalam", cursive; font-weight: 700; }
.wlg-cell { text-align: center; font-size: 12px; padding: 4px 0; border-radius: 6px; background: var(--board); font-variant-numeric: tabular-nums; }
.wlg-busy { background: color-mix(in srgb, var(--late) 18%, var(--board)); }
.wlg-over { background: color-mix(in srgb, var(--danger) 22%, var(--board)); font-weight: 700; }
.wlg-none { color: var(--ink-soft); }
.wlg-total { margin: 0 0 4px 25px; }
.cp-row { background: var(--sheet); border: 1px solid var(--rule); border-radius: 10px; padding: 10px 12px; display: grid; gap: 8px; }
.cp-head { display: flex; align-items: center; gap: 10px; }
.cp-row .day-chip { min-width: 44px; min-height: 52px; padding: 4px 6px 6px; }
.budgets { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }
.budgets li { display: grid; grid-template-columns: 1fr 120px; gap: 10px; align-items: center; }
.budgets select { width: 100%; border: 1px solid var(--rule); background: var(--sheet); border-radius: 10px; padding: 8px 10px; min-height: 42px; }
.since { width: 100%; display: grid; gap: 4px; text-align: left; background: var(--sheet); border: 2px solid var(--me); border-radius: var(--radius); padding: 14px; margin: 6px 0 10px; cursor: pointer; }
.since-go { color: var(--me); font-weight: 700; }
.since-checkin { border-style: dashed; }
.request { background: var(--sheet); border: 2px solid; border-radius: var(--radius); padding: 14px; margin: 10px 0; display: grid; gap: 6px; }
.request p { margin: 0; }
.request-text { font-size: 16px; }

.ahead { list-style: none; margin: 0; padding: 4px 14px 12px; display: grid; gap: 8px; }
.ahead li { display: flex; justify-content: space-between; gap: 12px; }
.empty { color: var(--ink-soft); padding: 18px 2px; margin: 0; }
.error { color: var(--danger); margin: 0; }

.projects { list-style: none; padding: 0; margin: 0 0 12px; display: grid; gap: 10px; }
.project { display: flex; background: var(--sheet); border: 1px solid var(--rule); border-radius: var(--radius); border-left: 5px solid var(--rule); overflow: hidden; }
.prio-1 { border-left-color: var(--danger); }
.prio-2 { border-left-color: var(--tile); }
.project-main { flex: 1; text-align: left; background: none; border: 0; padding: 12px 14px; cursor: pointer; display: grid; gap: 4px; }
.project-title { font-weight: 700; }
.project-meta { display: flex; flex-wrap: wrap; gap: 2px 10px; font-size: 13px; color: var(--ink-soft); }
.tag-doing { color: var(--ink); font-weight: 700; }
.project-side { display: flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 12px 12px 0; }

.btn-primary, .btn-quiet, .btn-danger, .btn-small, .btn-add { border-radius: 999px; cursor: pointer; min-height: 44px; padding: 8px 16px; }
.btn-primary { background: var(--ink); color: var(--board); border: 1px solid var(--ink); font-weight: 700; }
.btn-primary:disabled { opacity: .45; cursor: default; }
.btn-big { width: 100%; min-height: 52px; font-size: 17px; }
.btn-quiet { background: var(--sheet); border: 1px solid var(--rule); }
.btn-quiet-danger, .btn-danger { color: var(--danger); }
.btn-danger { background: none; border: 1px solid currentColor; margin-right: auto; }
.btn-danger:disabled { opacity: .4; }
.btn-small { min-height: 36px; padding: 4px 12px; font-size: 14px; background: none; border: 1px solid var(--rule); }
.btn-add { width: 100%; margin: 8px 0 14px; background: none; border: 2px dashed var(--rule); color: var(--ink); font-weight: 700; min-height: 50px; }
.link-btn { background: none; border: 0; padding: 4px 0; color: var(--me); font-weight: 700; cursor: pointer; font-size: inherit; }

.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip { border: 1px solid var(--rule); background: var(--sheet); border-radius: 999px; padding: 6px 14px; cursor: pointer; min-height: 40px; display: inline-flex; align-items: center; gap: 8px; }
.chip-on { background: var(--ink); color: var(--board); border-color: var(--ink); font-weight: 700; }
.chip-n { font-size: 13px; opacity: .75; font-variant-numeric: tabular-nums; }
.chip-new { border-style: dashed; }
.add-row { display: flex; gap: 8px; margin: 6px 0 10px; }
.add-row input { flex: 1; min-width: 0; }
.list-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }

.tabs { position: fixed; left: 0; right: 0; bottom: 0; z-index: 6; display: flex; justify-content: center; background: var(--sheet); border-top: 1px solid var(--rule); padding-bottom: env(safe-area-inset-bottom); }
.tab { flex: 1; max-width: 136px; height: var(--tabs-h); background: none; border: 0; cursor: pointer; font-size: 15px; color: var(--ink-soft); position: relative; }
.tab-on { color: var(--ink); font-weight: 700; }
.tab-on::after { content: ""; position: absolute; left: 20%; right: 20%; bottom: 13px; height: 4px; border-radius: 99px; background: var(--me); transform: rotate(-1.5deg); }

.toasts { position: fixed; left: 0; right: 0; bottom: calc(var(--tabs-h) + env(safe-area-inset-bottom) + 10px); z-index: 30; display: grid; justify-items: center; pointer-events: none; padding: 0 16px; }
.toast { pointer-events: auto; display: flex; align-items: center; gap: 16px; max-width: 520px; width: 100%; background: var(--ink); color: var(--board); border-radius: 14px; padding: 10px 10px 10px 16px; box-shadow: 0 6px 24px rgba(10,20,25,.25); animation: pop .2s ease-out; }
.toast span { flex: 1; }
.toast button { background: none; border: 1px solid currentColor; color: inherit; border-radius: 99px; padding: 6px 14px; font-weight: 700; cursor: pointer; min-height: 38px; }
@keyframes pop { from { transform: translateY(10px); opacity: 0; } }

.sheet-wrap { position: fixed; inset: 0; z-index: 20; background: rgba(15, 22, 25, .45); display: flex; align-items: flex-end; justify-content: center; }
.sheet { width: 100%; max-width: 680px; max-height: 90dvh; overflow: auto; background: var(--board); border-radius: 18px 18px 0 0; padding-bottom: calc(24px + env(safe-area-inset-bottom)); animation: rise .24s ease-out; overscroll-behavior: contain; }
.sheet-tall { min-height: 70dvh; }
@keyframes rise { from { transform: translateY(100%); } }
.sheet-head { position: sticky; top: 0; z-index: 1; background: var(--board); display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--rule); }
.sheet-head h2 { margin: 0; font-size: 20px; }
.sheet-body { padding: 4px 16px; }
.sheet-foot { padding-top: 14px; }

.chore-sheet { display: grid; gap: 16px; padding: 12px 0; }
.chore-sheet > p { margin: 0; }
.who-line { display: flex; align-items: center; gap: 10px; margin: 0; }
.done-line { display: grid; gap: 10px; padding: 12px 14px; border-left: 4px solid var(--rule); background: var(--sheet); border-radius: 0 var(--radius) var(--radius) 0; }
.block { display: grid; gap: 8px; }
.block h4, .notes h4 { margin: 0; font-size: 15px; }
.standard { margin: 0; padding: 12px 14px; background: var(--sheet); border-radius: var(--radius); border: 1px solid var(--rule); white-space: pre-wrap; }
.action-list { display: grid; gap: 8px; }
.action-list .btn-quiet { text-align: left; }
.notes { display: grid; gap: 8px; }
.note-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.note { background: var(--sheet); border-left: 4px solid; border-radius: 0 10px 10px 0; padding: 8px 12px; display: grid; gap: 2px; }
.note-by { font-family: "Kalam", cursive; font-size: 15px; }
.note .link-btn { font-size: 13px; color: var(--ink-soft); font-weight: 400; }

.feed { list-style: none; margin: 0; padding: 8px 0; display: grid; gap: 8px; }
.feed-item { background: var(--sheet); border-left: 4px solid; border-radius: 0 10px 10px 0; padding: 10px 12px; display: grid; gap: 4px; }
.feed-unread { box-shadow: inset 0 0 0 2px var(--rule); }
.feed-unread .feed-text::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--danger); margin-right: 8px; vertical-align: 2px; }
.feed-foot { display: flex; gap: 14px; align-items: center; }

.stepper { list-style: none; display: flex; gap: 6px; padding: 12px 0 0; margin: 0; counter-reset: s; }
.stepper li { flex: 1; font-size: 12px; color: var(--ink-soft); border-top: 4px solid var(--rule); padding-top: 6px; }
.stepper .step-on { color: var(--ink); font-weight: 700; border-color: var(--me); }
.stepper .step-done { border-color: var(--ink-soft); }
.checkin { display: grid; gap: 12px; padding: 14px 0; }
.checkin h3 { margin: 0; }
.checkin p { margin: 0; }
.pick-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }
.pick { width: 100%; display: flex; align-items: center; gap: 12px; background: var(--sheet); border: 1px solid var(--rule); border-radius: 10px; padding: 8px 12px; text-align: left; cursor: pointer; min-height: 52px; }
.pick-on { border-color: var(--me); border-width: 2px; }
.pick-text { flex: 1; display: grid; }

.swatches { display: flex; flex-wrap: wrap; gap: 10px; }
.swatch { width: 42px; height: 42px; border-radius: 50%; border: 3px solid var(--board); box-shadow: 0 0 0 1px var(--rule); cursor: pointer; }
.swatch-on { box-shadow: 0 0 0 3px var(--ink); }
.swatch:disabled { opacity: .25; cursor: not-allowed; }

.form { display: grid; gap: 14px; padding: 12px 0; }
.form label { display: grid; gap: 6px; font-weight: 700; font-size: 15px; }
.form label.inline { display: flex; align-items: center; gap: 10px; font-weight: 400; }
.form label.inline input { width: 22px; height: 22px; min-height: 0; }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: flex-end; align-items: center; }
.months { border: 0; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.months legend { font-weight: 700; margin-bottom: 6px; font-size: 15px; }
.who { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; }
.who legend { font-weight: 700; margin-bottom: 8px; }

.settings section { padding: 14px 0; border-bottom: 1px solid var(--rule); display: grid; gap: 10px; }
.settings section:last-child { border-bottom: 0; }
.settings h3 { margin: 0; font-size: 17px; }
.settings p { margin: 0; }
.side { display: flex; align-items: flex-start; gap: 10px; }
.owners { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
.owners li { display: grid; grid-template-columns: 1fr 140px; gap: 10px; align-items: center; }
.edit-group h4 { margin: 8px 0 4px; font-size: 15px; }
.edit-list { list-style: none; padding: 0; margin: 0; border: 1px solid var(--rule); border-radius: var(--radius); background: var(--sheet); }
.edit-list li + li { border-top: 1px solid var(--rule); }
.edit-list button { width: 100%; text-align: left; background: none; border: 0; padding: 10px 12px; display: grid; gap: 2px; cursor: pointer; }
.edit-list .soft { font-size: 13px; }

.setup { max-width: 460px; margin: 0 auto; padding: calc(40px + env(safe-area-inset-top)) 20px 40px; }
.setup h1 { font-size: 44px; margin: 0 0 6px; }
.setup > p { margin: 0 0 18px; color: var(--ink-soft); }
.help { background: var(--sheet); border: 1px solid var(--rule); border-radius: var(--radius); padding: 10px 14px; font-size: 15px; }
.help summary { cursor: pointer; font-weight: 700; min-height: 32px; }
.help p { margin: 8px 0; }

@media (prefers-reduced-motion: reduce) {
  .check-mark { animation: none; stroke-dashoffset: 0; }
  .sheet, .toast, .progress-fill, .balance-bar span { animation: none; transition: none; }
}
`;

/* ================================================================== boot */

const style = document.createElement("style");
style.textContent = CSS;
document.head.appendChild(style);
createRoot(document.getElementById("root")!).render(<App />);

(window as any).__lovetta = { roomOwner, weekKey, monthKey, rotationSide };
