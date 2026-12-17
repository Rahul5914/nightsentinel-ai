import { agents, clock, elapsed, empty, heading, html, icon } from "./html.ts";
import { feed, findings, proposals, queue, waiting, type View } from "./panels.ts";
import { endpoint, overview } from "./api.ts";

function shift(v: View, now: number) {
  const status = v.data.status;
  if (!status) return waiting(v, "status");
  const { heartbeat: beat, stats } = status;
  if (!beat) return html`<h1>Night shift</h1>${empty("No heartbeat. Start a timed run:", "npm run night")}`;
  const age = Math.max(0, (now - Date.parse(beat.ts)) / 1000);
  const stopped = beat.state === "stopped";
  const start = Date.parse(stats?.startedAt ?? "");
  const end = beat.deadline;
  const observed = stopped || age > 90 ? Date.parse(beat.ts) : now;
  const percent = end && end > start ? Math.max(0, Math.min(100, Math.floor((observed - start) / (end - start) * 100))) : null;
  return html`<div class="eyebrow">${icon("moon")} ${end ? "Night shift" : "Worker session"}</div>
    <h1>${!stopped && age > 90 ? "Stale heartbeat" : stopped ? "Stopped" : beat.state === "working" ? "Working" : "Idle"}</h1>
    <div class="heartbeat ${age > 90 ? "bad" : age > 30 ? "warn" : "good"}">${icon("pulse")} Heartbeat ${Math.floor(age)}s ago</div>
    ${percent !== null && end ? html`<progress max="100" value="${percent}" aria-label="Overnight progress"></progress>
      <div class="row"><span>${percent}% elapsed</span><b>${stopped || age > 90 ? `Deadline ${clock(end)}` : `${elapsed((end - now) / 1000)} left`}</b></div>`
    : html`<p>No timed shift · <code>npm run night</code></p>`}`;
}
function crew(v: View, now: number) {
  const beat = v.data.status?.heartbeat;
  const logs = v.data.logs ?? [];
  const fresh = beat && now - Date.parse(beat.ts) <= 90000;
  const current = fresh && beat.state === "working" && beat.current?.step ? logs.findLast(l => l.taskId === beat.current?.taskId
    && l.step === beat.current?.step && l.pid === beat.pid && l.event.startsWith("step.")) : null;
  return html`${agents.map(name => {
    const last = logs.findLast(l => l.agent === name);
    const active = current?.agent === name && current.event === "step.started";
    const state = !beat ? "Unknown" : beat.state === "stopped" ? "Stopped" : !fresh ? "Stale" : active ? "Working" : "Idle";
    const detail = active ? current.step : last ? `Last: ${last.step || last.event}` : "No activity";
    return html`<div class="agent ${active ? "active" : ""}"><div>${icon(name)}<b>${name}</b></div>
      <span class="dot">${state}</span><small title="${detail}">${detail}</small></div>`;
  })}`;
}
function health(v: View) {
  const health = v.data["health-score"];
  if (!health) return waiting(v, "health-score");
  const score = health.score;
  return html`<div class="gauge"><svg viewBox="0 0 110 110" aria-hidden="true"><circle cx="55" cy="55" r="47"/>
    ${score == null ? "" : html`<circle class="arc" cx="55" cy="55" r="47" pathLength="100" stroke-dasharray="${score} 100"/>`}</svg>
    <strong>${score ?? "—"}</strong></div>${score === null ? empty("No score.", "npm run enqueue") : html`<small>${health.inputs.failedTasks} failed or dead · Gate ${health.inputs.gateStatus ?? "unknown"}</small>`}`;
}
function gate(v: View) {
  const gate = v.data["quality-gate"];
  if (gate === undefined) return waiting(v, "quality-gate");
  if (!gate) return empty("No gate available. Configure SonarQube and check", "npm run sonar:gate");
  const origin = URL.parse(v.data.status?.sonarOrigin || "https://sonarcloud.io");
  const params = new URLSearchParams({ id: gate.projectKey });
  if (gate.branch) params.set("branch", gate.branch);
  return html`<p class="gate ${gate.status === "OK" ? "good" : gate.status === "ERROR" ? "bad" : "warn"}">${gate.status}</p>
    ${origin?.protocol === "https:" ? html`<a href="${origin.origin}/dashboard?${params}" target="_blank" rel="noreferrer">${gate.projectKey} ↗</a>` : gate.projectKey}
    <p>${gate.branch || "Default branch"} · ${clock(gate.checkedAt)}</p>
    ${gate.failedConditions.map(c => html`<p class="bad">${c.metric}: ${c.actual} · threshold ${c.threshold}</p>`)}`;
}
function stats(v: View, recovery: boolean) {
  const status = v.data.status;
  if (!status) return waiting(v, "status");
  const { heartbeat, stats } = status;
  const last = v.data.logs?.findLast(l => l.event === "checkpoint.saved");
  const values = recovery ? { "Tasks recovered": stats?.tasksRecovered, "Tasks resumed": stats?.tasksResumed, "Steps reused": stats?.stepsSkipped }
    : { Uptime: elapsed(status.uptimeSec), "Memory · RSS": heartbeat ? `${heartbeat.rssMb} MB` : null,
      "Tokens in": status.tokensIn, "Tokens out": status.tokensOut, Cost: status.costUsd == null ? null : `$${status.costUsd}` };
  return html`${heartbeat && stats ? html`<div class="metrics">${Object.entries(values).map(([label, value]) => html`<div>${label}<strong>${value ?? "—"}</strong></div>`)}</div>` : empty("No worker statistics.", "npm run worker")}
    ${recovery ? last ? html`<small>${clock(last.ts)} · ${last.msg}</small>` : empty("No recent checkpoint.", "npm run worker") : ""}`;
}
function reports(v: View) {
  const { reports, report } = v.data;
  if (!reports) return waiting(v, "reports");
  const names = reports.filter(name => /\.md$/i.test(name));
  if (!names.length) return html`${empty("No morning report. Generate one:", "npm run report")}<small>For a plain run summary: <code>npm run summary</code></small>`;
  const json = v.report?.replace(/\.md$/, ".json");
  return html`<div class="actions"><select id="report" aria-label="Choose report">${names.map(name => html`<option ${name === v.report ? html`selected` : ""}>${name}</option>`)}</select>
    <button id="markdown" ${report === undefined ? html`disabled` : ""}>${icon("download")} Export Markdown</button>
    ${json && json.endsWith(".json") && reports.includes(json) ? html`<a href="${endpoint("report", json)}" download="${json}">${icon("download")} Export report JSON</a>` : ""}</div>
    ${report !== undefined ? html`<pre class="scroll">${report}</pre>` : waiting(v, "report")}`;
}
export function render(v: View, now = Date.now()) {
  const offline = overview.every(route => v.errors.has(route));
  return {
    repository: html`${icon("repo")}${v.data.status?.repository ?? (v.errors.has("status") ? "Repository unavailable" : "Connecting…")}`,
    notice: offline ? html`API offline. Start <code>npm run api</code>. Retrying… <button id="retry">Retry now</button>`
      : v.errors.size ? html`Unavailable: ${[...v.errors].join(", ")} · <button id="retry">Retry now</button>` : html``,
    shift: shift(v, now), health: html`${heading("pulse", "Health score")}${health(v)}`,
    gate: html`${heading("quality", "SonarQube gate")}${gate(v)}`, crew: crew(v, now),
    tasks: html`${heading("queue", "Task queue")}${queue(v)}`, feed: feed(v),
    findings: html`${heading("bug", "Findings")}${findings(v)}`, proposals: html`${heading("git", "Repair proposals")}${proposals(v)}`,
    checkpoints: html`${heading("recovery", "Checkpoints & recovery")}${stats(v, true)}`,
    runtime: html`${heading("monitor", "Runtime & cost")}${stats(v, false)}`,
    reports: html`${heading("reporter", "Morning report")}${reports(v)}`,
  };
}
