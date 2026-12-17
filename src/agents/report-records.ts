import fs from "node:fs";
import { taskReader } from "../api/data.ts";
import type { JsonObject, LedgerEntry } from "../kernel/store.ts";
import { readJsonLines, type LogEntry } from "../log.ts";
import { safePath } from "../security/guards.ts";

export const number = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
export const text = (s: unknown) => typeof s === "string" && s.trim() ? s : null;
export const object = (v: unknown): v is JsonObject => !!v && typeof v === "object" && !Array.isArray(v);
export const list = (v: unknown) => Array.isArray(v) ? v.filter(object) : [];
const timestamp = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;
const iso = (ms: number | null) => ms === null ? null : new Date(ms).toISOString();
type Event = LogEntry & { ts: string; pid: number };

/** Only read existing, direct records. A torn line or bad file is evidence of a gap, not a clean run. */
export function records(dir: string) {
  const gaps = new Set<string>();
  function read<T>(name: string, fallback: T, load: (file: string) => T): T {
    try {
      const file = safePath(dir, name);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) return fallback;
      if (stat.isFile() && stat.nlink !== 1) throw new Error();
      return load(file);
    } catch {
      gaps.add(`Unreadable ${name}`);
      return fallback;
    }
  }
  function json(name: string, array = false) {
    return read<unknown>(name, null, file => {
      const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (array ? !Array.isArray(value) || !value.every(object) : !object(value)) throw new Error();
      return value;
    });
  }
  function lines<T>(name: string, valid: (row: JsonObject) => boolean): T[] {
    const invalid = () => gaps.add(`Incomplete or malformed records in ${name}`);
    return read<T[]>(name, [], file => readJsonLines<unknown>(file, invalid).filter(row => {
      if (object(row) && timestamp(row.ts) !== null && valid(row)) return true;
      invalid();
      return false;
    }) as T[]);
  }
  const queue = taskReader(dir);
  const items = read<ReturnType<typeof queue.list>>("queue.db", [], () => {
    try { return queue.list(); } finally { queue.close(); }
  });
  // Report generation has its own deterministic task id. It is not overnight work.
  const ledger = lines<LedgerEntry>("ledger.jsonl", r => !!text(r.taskId) && !!text(r.step)
    && ["started", "failed", "completed", "skipped"].includes(String(r.phase))).filter(r => !r.taskId.startsWith("morning-"));
  const logs = read<string[]>("logs", [], file => fs.readdirSync(file)).sort()
    .filter(name => /^run-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .flatMap(name => lines<Event>(`logs/${name}`, r => !!text(r.event) && (!r.taskId || !!text(r.taskId))))
    .filter(r => !r.taskId?.startsWith("morning-"));
  const beat = json("heartbeat.json") as JsonObject | null;
  const stats = object(beat?.stats) ? beat.stats : null;
  if (beat && timestamp(beat.ts) === null) gaps.add("Missing heartbeat time");
  const checkpoints = read<string[]>("checkpoints", [], file => fs.readdirSync(file)).sort()
    .filter(name => /^[\w.-]+\.json$/.test(name) && !name.startsWith("morning-"))
    .flatMap(name => {
      const row = json(`checkpoints/${name}`) as JsonObject | null;
      if (!row) return [];
      const nodes = (v: unknown): string[] => Array.isArray(v) ? v.filter(s => typeof s === "string") : [];
      if (!text(row.phase)) gaps.add(`Missing checkpoint phase for ${name}`);
      return [{ taskId: name.slice(0, -5), phase: text(row.phase), superstep: number(row.superstep),
        completed: nodes(row.completedNodeIds), next: nodes(row.nextNodeIds) }];
    });
  const times = [...logs, ...ledger].map(row => Date.parse(row.ts));
  for (const item of items) if (Number.isFinite(new Date(item.enqueueAt).getTime())) times.push(item.enqueueAt);
  const beats = logs.filter(row => row.event === "worker.heartbeat").map(row => timestamp(row.data?.ts) ?? Date.parse(row.ts));
  const lastBeat = timestamp(beat?.ts);
  const started = timestamp(stats?.startedAt);
  if (lastBeat !== null && !beats.includes(lastBeat)) beats.push(lastBeat);
  if (started !== null) times.push(started);
  if (lastBeat !== null) times.push(lastBeat);
  times.sort((a, b) => a - b);
  beats.sort((a, b) => a - b);
  let longestGapMs: number | null = null;
  for (let i = 1; i < beats.length; i++) longestGapMs = Math.max(longestGapMs ?? 0, beats[i]! - beats[i - 1]!);
  const window = { from: iso(times[0] ?? null), to: iso(times.at(-1) ?? null),
    spanMs: times.length > 1 ? times.at(-1)! - times[0]! : null };
  // The worker initializes its counters to zero even when no provider reported usage.
  const lastWorkerUsage = { tokensIn: number(stats?.tokensIn) || null, tokensOut: number(stats?.tokensOut) || null,
    costUsd: number(stats?.costUsd) || null };
  const resources = { at: iso(lastBeat), state: text(beat?.state), pid: number(beat?.pid), uptimeSec: number(beat?.uptimeSec), lastWorkerUsage,
    rssMb: number(beat?.rssMb), heapUsedMb: number(beat?.heapUsedMb), cpuUserMs: number(beat?.cpuUserMs),
    heartbeatSamples: beats.length, longestGapMs };
  const nights: { start: string; end: string | null; durationMs: number | null; completed: boolean | null; pid: number }[] = [];
  for (const row of logs) {
    if (row.event === "night.started") nights.push({ start: row.ts, end: null, durationMs: null, completed: null, pid: row.pid });
    if (row.event !== "night.ended") continue;
    const night = nights.findLast(n => !n.end && n.pid === row.pid);
    if (!night) { gaps.add("Night end without a matching start"); continue; }
    night.end = row.ts;
    night.durationMs = number(Date.parse(row.ts) - Date.parse(night.start));
    night.completed = typeof row.data?.completedWindow === "boolean" ? row.data.completedWindow : null;
  }
  const lastNight = nights.at(-1);
  const runtimeMs = lastNight ? lastNight.durationMs : started !== null && lastBeat !== null && beat?.state === "stopped"
    ? number(lastBeat - started) : null;
  const crash = json("crash-evidence.json") as JsonObject | null;
  return { items, logs, ledger, checkpoints, window, resources, nights, runtimeMs, gaps,
    crash: crash && { killedPid: number(crash.killedPid), killedDuringStep: text(crash.killedDuringStep), verdict: text(crash.verdict) },
    referrals: list(json("findings.json", true)), proposals: list(json("proposals.json", true)) };
}
