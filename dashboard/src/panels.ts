import { actionable, groups, type Data, type Group, type Proposal, type Route } from "./api.ts";
import { agents, clock, elapsed, empty, heading, html, icon } from "./html.ts";

export interface View {
  data: Partial<Data>;
  errors: Set<Route>;
  task?: string;
  group?: Group;
  report?: string;
  agent?: string;
  level?: string;
  stream: "Connecting" | "Live" | "Reconnecting";
  busy?: boolean;
  message?: string;
}
export function waiting(v: View, key: Route) {
  return v.errors.has(key) ? html`<p class="bad">Could not load ${key}. Check <code>npm run api</code> and retry.</p>`
    : html`<p class="loading">Loading ${key}…</p>`;
}
const scan = "npm run night";
const work = "npm run worker";
export function tasks(v: View) {
  const tasks = v.data.tasks;
  return tasks ? (Object.keys(groups) as Group[]).flatMap(group => !v.group || group === v.group ? [...tasks[group]].sort((a, b) => b.enqueueAt - a.enqueueAt) : []) : [];
}
export function queue(v: View) {
  const { tasks: rows, ledger } = v.data;
  if (!rows) return waiting(v, "tasks");
  const list = tasks(v);
  const task = list.find(t => t.id === v.task);
  return html`<div class="groups">${(Object.keys(groups) as Group[]).map(key => html`
    <button data-group="${key}" aria-pressed="${v.group === key}">${groups[key]} <strong>${rows[key].length}</strong></button>`)}</div>
    ${!list.length ? empty(v.group ? "No matching tasks. Select the filter again to clear." : "Queue empty. Add a probe:", "npm run enqueue") : html`
    <div class="tasklist scroll">${list.map(row => html`<button data-task="${row.id}" aria-pressed="${row.id === v.task}">
      <b>${row.kind}</b><code title="${row.id}">${row.id}</code><span>${clock(row.enqueueAt)}</span>
      <span class="badge ${row.state}">${groups[row.state]}</span><span aria-hidden="true">›</span></button>`)}</div>`}
    ${task ? html`<div class="subhead">Ledger timeline <small>${task.attempts} attempts</small></div>
      ${task.lastError ? html`<p class="bad">${task.lastError}</p>` : ""}
      ${!ledger ? waiting(v, "ledger") : !ledger.length ? empty("No steps recorded.", work) : html`
        <div class="timeline scroll">${ledger.map((step, i) => {
          const prev = ledger[i - 1];
          return html`${prev && step.pid !== prev.pid ? html`<div class="restart">↻ Worker restart · PID ${prev.pid} → ${step.pid}</div>` : ""}
            <div class="step ${step.phase}"><time>${clock(step.ts)}</time><b title="${step.agent}">${step.step}</b>
            <span>${step.phase}</span><span>PID ${step.pid}</span><span>${step.durationMs == null ? "—" : `${step.durationMs} ms`}</span></div>
            ${step.error ? html`<p class="bad">${step.error}</p>` : ""}`;
        })}</div>`}` : ""}`;
}

function filter(label: string, options: string[], current?: string) {
  return html`<select aria-label="Filter by ${label}" id="${label}"><option value="">All ${label}s</option>
    ${options.map(name => html`<option ${name === current ? html`selected` : ""}>${name}</option>`)}</select>`;
}
export function feed(v: View) {
  const logs = v.data.logs;
  const names = new Set<string>([...agents, ...(logs ?? []).map(l => l.agent)]);
  if (v.agent) names.add(v.agent);
  const filtered = logs?.filter(l => (!v.agent || l.agent === v.agent) && (!v.level || l.level === v.level));
  return html`<div class="row">${heading("pulse", "Live log")}<span class="badge ${v.stream === "Live" ? "good" : "warn"}">● ${v.stream}</span></div>
    <div class="filters">${filter("agent", [...names], v.agent)}${filter("level", ["debug", "info", "warn", "error"], v.level)}</div>
    ${v.errors.has("logs") ? waiting(v, "logs") : ""}
    <div class="console scroll">${!filtered ? (v.errors.has("logs") ? "" : waiting(v, "logs")) : filtered.length ? filtered.reverse().map(l => html`
      <div class="log"><time title="${l.ts}">${clock(l.ts)}</time><span class="${l.level}">${l.level}</span>
      <b>${l.agent}</b><div><code>${l.event}</code> ${l.msg}</div></div>`) : logs?.length ? "No events match these filters." : empty("No events yet.", work)}</div>`;
}

export function findings(v: View) {
  const { findings: rows, proposals, tasks } = v.data;
  if (!rows) return waiting(v, "findings");
  if (!rows.length && !tasks?.done.some(t => t.kind === "scan")) return empty("No scan findings. Configure integrations and run", scan);
  const bugs = rows.filter(r => r.finding.kind === "bug");
  const fixed = proposals && bugs.filter(b => proposals.some(p => p.findingKey === b.findingKey && p.testsPassed && p.qualityGate === "OK" && p.approval !== "rejected")).length;
  return html`<div class="metrics"><div>Bugs found<strong>${bugs.length}</strong></div><div>Tested bug repairs<strong>${fixed ?? "—"}</strong></div><div>Bugs fixed upstream<strong>—</strong></div></div>
    <small>Tested, gate-passing proposals only. Resolution on the default branch is unknown.</small>
    <div class="counts">${["critical", "high", "medium", "low", "info"].map(level => html`<span class="${level}">${level} <b>${rows.filter(r => r.finding.severity === level).length}</b></span>`)}</div>
    <div class="counts">${[...new Set(rows.map(r => r.finding.source))].map(source => html`<span>${source} <b>${rows.filter(r => r.finding.source === source).length}</b></span>`)}</div>
    <div class="scroll records">${rows.map(({ finding: f, verdict, reason }) => html`
      <article><small class="${f.severity}">${f.severity} · ${f.source} · ${f.rule}</small><p>${f.message}</p>
      <code>${f.file ?? f.packageName}${f.line ? `:${f.line}` : ""}</code> <b>${verdict}</b> · ${reason}</article>`)}</div>`;
}

function draftLink(p: Proposal) {
  const url = p.url && URL.parse(p.url);
  const label = `${p.repoId} #${p.number ?? "—"}`;
  return url && url.origin === "https://github.com" && !url.username && !url.password && url.pathname === `/${p.repoId}/pull/${p.number}`
    ? html`<a href="${url.origin}${url.pathname}" target="_blank" rel="noreferrer">${label} ↗</a>` : label;
}
export function proposals(v: View) {
  const rows = v.data.proposals;
  if (!rows) return waiting(v, "proposals");
  const locked = v.busy || !v.data.status;
  return html`${v.message ? html`<p role="status">${v.message}</p>` : ""}
    ${!rows.length ? empty("No pull requests. A validated repair creates a draft during", scan) : html`
    <p>${rows.filter(p => p.approval === "awaiting-approval").length} awaiting approval · Never auto-merged</p>
    <div class="scroll records">${[...rows].sort((a,b) => Number(actionable(b)) - Number(actionable(a))).map(p => html`
      <article>${draftLink(p)} · ${p.approval}<p>${p.title}</p><code>${p.branch} · ${p.commit.slice(0, 10)}</code>
      <p>${p.findingKey} · Tests ${p.testsPassed ? "passed" : "not passed"} · Gate ${p.qualityGate}</p>
      ${actionable(p) ? html`<div class="actions">${["Approve", "Reject"].map(label => html`<button data-action="${label.toLowerCase()}" data-key="${p.findingKey}" ${locked ? html`disabled` : ""}>${label}</button>`)}</div>`
      : p.approval === "approved" ? (p.readyForReview ? "Ready for review" : "Review transition not confirmed") : ""}</article>`)}</div>`}`;
}
