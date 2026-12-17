import type { Finding, PullRequestProposal, QualityGate, TriageDecision } from "../../src/contracts.ts";

export const groups = { leased: "Active", queued: "Queued", done: "Done", failed: "Failed", dead: "Dead" };
export type Group = keyof typeof groups;
export type Task = { id: string; kind: string; attempts: number; state: Group; enqueueAt: number; lastError?: string };
export type Proposal = PullRequestProposal & { repoId: string; commit: string; readyForReview?: boolean };
export type Log = { ts: string; level: string; agent: string; event: string; msg: string; step?: string; taskId?: string; pid?: number };
export type Step = { ts: string; agent: string; phase: string; step: string; taskId: string; pid: number; durationMs?: number; error?: string };
export type Status = {
  repository: string; sonarOrigin?: string;
  heartbeat: null | { state: string; pid: number; ts: string; current: { taskId: string; step?: string } | null; rssMb: number; deadline?: number };
  stats: null | { startedAt: string; tasksSucceeded: number; tasksRecovered: number; tasksResumed: number; stepsSkipped: number; stepsExecuted: number };
  uptimeSec: number | null; tokensIn: number | null; tokensOut: number | null; costUsd: number | null;
};
export interface Data {
  status: Status;
  tasks: Record<Group, Task[]>;
  findings: (TriageDecision & { finding: Finding })[];
  proposals: Proposal[];
  "quality-gate": QualityGate | null;
  "health-score": { score: number | null; inputs: { failedTasks: number; gateStatus: string | null } };
  reports: string[];
  logs: Log[];
  ledger: Step[];
  report: string;
}
export type Route = keyof Data;
export const overview = ["status", "tasks", "findings", "proposals", "reports", "quality-gate", "health-score"] as const;
export type Action = "approve" | "reject";
export type Fetch = (url: string, options: RequestInit) => Promise<Response>;

export function validLog(row: Log) {
  return row && Number.isFinite(Date.parse(row.ts)) && [row.event, row.agent, row.msg, row.level].every(s => typeof s === "string");
}

function valid(route: Route, value: any): boolean {
  switch (route) {
    case "status": return typeof value.repository === "string" && (value.heartbeat === null || Number.isFinite(Date.parse(value.heartbeat.ts)));
    case "tasks": return Object.keys(groups).every(k => Array.isArray(value[k]) && value[k].every((t: Task) => typeof t.id === "string" && t.state === k));
    case "health-score": return (value.score === null || Number.isFinite(value.score)) && !!value.inputs;
    case "quality-gate": return value === null || (typeof value.projectKey === "string" && Array.isArray(value.failedConditions)
      && value.failedConditions.every((c: { metric: string }) => typeof c?.metric === "string") && ["OK", "NONE", "ERROR"].includes(value.status));
    case "report": return typeof value === "string";
    case "reports": return Array.isArray(value) && value.every(n => typeof n === "string" && (/^[\w.-]+\.md$/i.test(n) || /^morning-\d{4}-\d{2}-\d{2}\.json$/.test(n)));
    case "logs": return Array.isArray(value) && value.every(validLog);
    case "ledger": return Array.isArray(value) && value.every(s => typeof s.step === "string" && Number.isInteger(s.pid));
    case "findings": return Array.isArray(value) && value.every(f => typeof f.finding?.source === "string" && typeof f.finding.severity === "string");
    case "proposals": return Array.isArray(value) && value.every(p => typeof p.findingKey === "string" && typeof p.commit === "string");
  }
}

export function endpoint(route: Route, key = "") {
  if (route === "report") return `/api/reports/${encodeURIComponent(key)}`;
  if (route === "ledger") return `/api/ledger?taskId=${encodeURIComponent(key)}`;
  return `/api/${route}`;
}

export async function read<K extends Route>(fetch: Fetch, route: K, key?: string): Promise<Data[K]> {
  const res = await fetch(endpoint(route, key), { redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const value = route === "report" ? await res.text() : await res.json();
  if (!valid(route, value)) throw new Error("Invalid response");
  return value as Data[K];
}

export function mergeLogs(history: Log[], incoming: Log[]) {
  const keys = new Set(history.map(row => JSON.stringify(row)));
  return [...history, ...incoming.filter(row => !keys.has(JSON.stringify(row)))]
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).slice(-300);
}

export function sameDraft(a: Proposal, b: Proposal) {
  return a.findingKey === b.findingKey && a.repoId === b.repoId && a.number === b.number && a.commit === b.commit && a.branch === b.branch;
}

export function actionable(p: Proposal) {
  return p.approval === "awaiting-approval" && p.draft === true && p.qualityGate === "OK" && p.testsPassed === true
    && Number.isInteger(p.number) && !!p.repoId && !!p.commit && /^[\w:@.-]+(?:\/[\w.-]+)?$/.test(p.findingKey)
    && p.findingKey !== "." && !p.findingKey.includes("..");
}

export async function decide(fetch: Fetch, draft: Proposal, action: Action, token: string) {
  if (!token.trim() || !actionable(draft)) return "invalid";
  try {
    const latest = await read(fetch, "proposals");
    if (!latest.some(p => sameDraft(draft, p) && actionable(p))) return "changed";
    const res = await fetch(`/api/proposals/${encodeURIComponent(draft.findingKey)}/${action}`, {
      method: "POST", headers: { "X-NightSentinel-Token": token }, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30000),
    });
    if (res.status === 403) return "denied";
    if ([404, 409].includes(res.status)) return "changed";
    if (res.status === 503) return "disabled";
    if (res.ok) {
      const result = await res.json() as Proposal;
      if (sameDraft(draft, result) && result.approval === (action === "approve" ? "approved" : "rejected")) return "saved";
    }
  } catch { /* Never propagate response bodies, HTTP errors or credentials to the view. */ }
  return "uncertain";
}
