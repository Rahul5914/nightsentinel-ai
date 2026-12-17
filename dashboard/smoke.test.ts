import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { actionable, decide, mergeLogs, overview, read, type Data, type Fetch, type Log, type Proposal } from "./src/api.ts";
import { render } from "./src/view.ts";
import { tasks, type View } from "./src/panels.ts";

const ts = "2026-12-17T01:00:00.000Z";
const now = Date.parse(ts);
const task = "fixture-probe";
const line: Log = { agent: "monitor", ts, event: "step.started", step: "inventory", taskId: task, msg: "Fixture", level: "info", pid: 21 };
const draft: Proposal = { repoId: "fixture/repo", findingKey: "sonar:@fixture/name", title: "Fixture", commit: "a".repeat(40),
  number: 7, branch: "fixture", draft: true, testsPassed: true, qualityGate: "OK", approval: "awaiting-approval" };
function fixture(done = false): Data {
  const stats = { startedAt: ts, tasksSucceeded: 1, tasksRecovered: 1, tasksResumed: 1, stepsSkipped: 0, stepsExecuted: 3 };
  return {
    status: { repository: "Fixture", heartbeat: done ? { ts, state: "stopped", current: null, pid: 21, rssMb: 82 } : null,
      stats: done ? stats : null, tokensIn: null, tokensOut: null, uptimeSec: done ? 15 : null, costUsd: done ? 0 : null },
    tasks: { leased: [], queued: [], failed: [], dead: [], done: done ? [{ id: task, attempts: 1, state: "done", kind: "probe", enqueueAt: now }] : [] },
    findings: [], proposals: [], "quality-gate": null, "health-score": { score: done ? 90 : null, inputs: { failedTasks: 0, gateStatus: null } },
    reports: done ? ["fixture.md"] : [], report: "# Fixture <script>not markup</script>", logs: done ? [line] : [],
    ledger: done ? [11, 21].map(pid => ({ agent: "monitor", taskId: task, ts, step: "inventory", phase: "started", pid })) : [],
  };
}
function fake(data: Data): Fetch {
  return async (url, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers, undefined);
    if (url === "/api/reports/fixture.md") return new Response(data.report);
    if (url === `/api/ledger?taskId=${task}`) return Response.json(data.ledger);
    return Response.json(data[url.slice(5) as keyof Data]);
  };
}
function page(v: View, at = now) {
  return Object.values(render(v, at)).map(part => part.value).join("\n");
}
for (const done of [false, true]) {
  test(`dashboard renders ${done ? "a finished probe" : "empty panels"} from a fixture API`, async () => {
    const fetch = fake(fixture(done));
    const v: View = { data: {}, errors: new Set(), stream: "Connecting" };
    assert.match(page(v), /Loading tasks/);
    for (const route of [...overview, "logs"] as const) Object.assign(v.data, { [route]: await read(fetch, route) });
    v.task = tasks(v)[0]?.id;
    v.report = v.data.reports?.[0];
    if (v.task) v.data.ledger = await read(fetch, "ledger", v.task);
    if (v.report) v.data.report = await read(fetch, "report", v.report);
    const text = page(v);
    for (const panel of ["Health score", "SonarQube gate", "Task queue", "Findings", "Repair proposals", "Live log", "Morning report", "Runtime &amp; cost", "Checkpoints &amp; recovery"]) assert.ok(text.includes(panel));
    if (done) {
      assert.match(text, /Worker restart · PID 11 → 21/);
      assert.match(text, /fixture-probe/);
      assert.match(text, /Export Markdown/);
      assert.match(text, /&lt;script&gt;/);
      assert.doesNotMatch(text, /<script>|Working/);
      assert.match(text, /82 MB/);
    } else {
      for (const command of ["npm run enqueue", "npm run night", "npm run summary", "npm run worker"]) assert.ok(text.includes(command));
      assert.doesNotMatch(text, /Worker restart|\$0|Working/);
    }
  });
}

test("morning report offers paired JSON without treating JSON as Markdown", async () => {
  const data = fixture(true);
  data.reports = ["fixture.md", "morning-2026-12-18.md", "morning-2026-12-18.json"];
  const reports = await read(fake(data), "reports");
  const view: View = { data: { ...data, reports }, report: reports[1], errors: new Set(), stream: "Live" };
  assert.match(page(view), /href="\/api\/reports\/morning-2026-12-18.json" download="morning-2026-12-18.json"/);
  assert.doesNotMatch(page(view), /\.json<\/option>/);
  view.report = reports[0];
  assert.doesNotMatch(page(view), /Export report JSON/);
  data.reports = ["unsafe.json"];
  await assert.rejects(read(fake(data), "reports"), /Invalid response/);
});

test("working, stopped, aging and unavailable states never infer live activity from stale logs", () => {
  const data = fixture(true);
  data.status.heartbeat = { ts, pid: 21, state: "working", current: { taskId: task, step: line.step }, rssMb: 80, deadline: now + 60000 };
  const v: View = { data, errors: new Set(), stream: "Live" };
  assert.match(page(v, now + 30000), /50% elapsed/);
  assert.match(page(v), /agent active/);
  assert.match(page(v, now + 31000), /heartbeat warn/);
  assert.match(page(v, now + 91000), /heartbeat bad/);
  assert.doesNotMatch(page(v, now + 91000), /agent active/);
  data.logs.push({ ...line, event: "step.completed" });
  assert.doesNotMatch(page(v), /agent active/);
  assert.match(page({ ...v, data: {}, errors: new Set(overview) }), /API offline/);
  assert.match(page({ ...v, data: {}, errors: new Set(["tasks"]) }), /Could not load tasks/);
});

test("untrusted findings, Markdown, branches and logs remain text; real counts and gate failures render", () => {
  const data = fixture(true);
  const attack = '<img src=x onerror="alert()">';
  data.findings = [{ findingKey: draft.findingKey, verdict: "auto-fix", priority: 80, reason: attack,
    finding: { source: "sonar", severity: "critical", message: attack, key: draft.findingKey, kind: "bug", rule: "fixture" } }];
  data.proposals = [{ ...draft, url: "javascript:alert()", title: attack }];
  data["quality-gate"] = { checkedAt: ts, status: "ERROR", projectKey: "fixture&attack", failedConditions: [{ metric: "coverage", actual: "40", threshold: "80" }] };
  data.logs = mergeLogs([line], [line, { ...line, msg: attack, level: "error" }]);
  assert.equal(data.logs.length, 2);
  const v: View = { data, errors: new Set(), stream: "Live", level: "warn" };
  assert.match(page(v), /No events match/);
  v.level = "error";
  const text = page(v);
  assert.match(text, /coverage: 40 · threshold 80/);
  assert.match(text, /fixture%26attack/);
  assert.match(text, /Bugs found<strong>1/);
  assert.match(text, /Approve/);
  assert.match(text, /Reject/);
  assert.doesNotMatch(text, /<img|javascript:|<script>/);
  assert.match(text, /&lt;img/);
});

test("decisions bind to the displayed draft, never follow redirects and never put credentials in URLs or bodies", async () => {
  const token = randomUUID();
  for (const action of ["approve", "reject"] as const) {
    const calls: string[] = [];
    const send: Fetch = async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(init.body, undefined);
      if (init.method !== "POST") {
        assert.equal(init.headers, undefined);
        return Response.json([draft]);
      }
      assert.equal(new Headers(init.headers).get("x-nightsentinel-token"), token);
      return Response.json({ ...draft, approval: action === "approve" ? "approved" : "rejected" });
    };
    assert.equal(await decide(send, draft, action, token), "saved");
    assert.deepEqual(calls, ["/api/proposals", `/api/proposals/sonar%3A%40fixture%2Fname/${action}`]);
  }
  for (const [status, result] of [[403, "denied"], [409, "changed"], [503, "disabled"], [502, "uncertain"]] as const) {
    assert.equal(await decide(async (_, init) => init.method ? new Response(token, { status }) : Response.json([draft]), draft, "approve", token), result);
  }
  assert.equal(await decide(async () => { throw Error(token); }, draft, "reject", token), "uncertain");
  assert.equal(await decide(async () => Response.json([{ ...draft, commit: "changed" }]), draft, "approve", token), "changed");
  assert.equal(await decide(fake(fixture()), draft, "approve", ""), "invalid");
  assert.ok(!actionable({ ...draft, approval: "approved" }));
  assert.ok(!actionable({ ...draft, testsPassed: false }));
  assert.ok(!actionable({ ...draft, findingKey: ".." }));
  await assert.rejects(read(async () => Response.json({}), "tasks"), /Invalid response/);
  await assert.rejects(read(async () => new Response(token, { status: 500 }), "status"), /^Error: HTTP 500$/);
});

test("browser entry connects, filters SSE, exports only API data and confirms once per decision", async t => {
  // Minimal browser ports; the actual controller and HTML panel IDs are exercised without a network or DOM dependency.
  const data = fixture(true);
  data.proposals.push(draft);
  const token = randomUUID();
  let posts = 0;
  let offline = false;
  const network: Fetch = async (url, init) => {
    if (offline) throw new Error("Offline");
    if (init.method !== "POST") return fake(data)(url, init);
    posts++;
    assert.equal(new Headers(init.headers).get("x-nightsentinel-token"), token);
    const result = { ...draft, approval: "approved" } as const;
    data.proposals = [result];
    return Response.json(result);
  };
  class Port {
    innerHTML = "";
    value = "";
    hidden = false;
    open = false;
    onclose?: () => void;
    onsubmit?: (e: { preventDefault(): void }) => Promise<void>;
    showModal() { this.open = true; }
    close() { this.open = false; this.onclose?.(); }
    querySelectorAll() { return []; }
    click() {}
  }
  const ids = [...readFileSync(new URL("./index.html", import.meta.url), "utf8").matchAll(/ id="([\w-]+)"/g)];
  const nodes = new Map(ids.map(m => [m[1], new Port()]));
  const node = (id: string) => nodes.get(id)!;
  const handlers = new Map<string, (e: unknown) => void>();
  const listen = (name: string, run: (e: unknown) => void) => handlers.set(name, run);
  const click = (id: string, dataset = {}) => handlers.get("click")!({ target: { closest: () => ({ id, dataset }) } });
  let stream: Stream;
  class Stream {
    constructor(url: string) { assert.equal(url, "/api/events"); stream = this; }
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    onerror?: () => void;
    readyState = 1;
    close() { this.readyState = 2; }
  }
  const downloads: Blob[] = [];
  t.mock.method(URL, "createObjectURL", (blob: Blob) => { downloads.push(blob); return "blob:fixture"; });
  const globals = { document: { getElementById: node, addEventListener: listen, createElement: () => new Port() },
    window: { addEventListener: listen }, fetch: network, EventSource: Stream, HTMLSelectElement: Port, setInterval: () => 0, setTimeout: () => 0 };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  await import("./src/main.ts");
  await setImmediate();
  assert.match(node("tasks").innerHTML, /Worker restart/);
  assert.match(node("reports").innerHTML, /# Fixture/);
  stream!.onopen!();
  stream!.onmessage!({ data: JSON.stringify({ ...line, event: "task.resumed", msg: "Fixture resumed" }) });
  await setImmediate();
  assert.match(node("feed").innerHTML, /Fixture resumed/);
  handlers.get("change")!({ target: { id: "level", value: "error", blur() {} } });
  assert.doesNotMatch(node("feed").innerHTML, /Fixture resumed/);
  stream!.onerror!();
  assert.match(node("feed").innerHTML, /Reconnecting/);
  click("", { group: "failed" });
  assert.match(node("tasks").innerHTML, /No matching/);
  click("", { group: "failed" });
  click("", { action: "approve", key: draft.findingKey });
  assert.ok(node("confirm").open);
  assert.equal(posts, 0);
  node("token").value = token;
  await node("decision").onsubmit!({ preventDefault() {} });
  await setImmediate();
  assert.equal(posts, 1);
  assert.equal(node("token").value, "");
  assert.match(node("proposals").innerHTML, /Decision recorded/);
  assert.doesNotMatch(node("proposals").innerHTML, /data-action/);
  click("export");
  click("markdown");
  const exported = await downloads[0]!.text();
  assert.ok(!exported.includes(token));
  assert.equal(JSON.parse(exported)["/api/status"].repository, "Fixture");
  assert.equal(await downloads[1]!.text(), data.report);
  offline = true;
  click("retry");
  await setImmediate();
  assert.match(node("notice").innerHTML, /API offline/);
  assert.equal(node("forget").hidden, true);
  handlers.get("pagehide")!({});
  assert.equal(stream!.readyState, 2);
});
