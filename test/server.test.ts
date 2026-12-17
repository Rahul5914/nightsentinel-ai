import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { enqueueProbe, probePipeline } from "../src/chores/probe.ts";
import { saveProposal } from "../src/chores/proposals.ts";
import { writeJsonAtomic } from "../src/kernel/store.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { startApi } from "../src/server.ts";
import { writeRunSummary } from "../src/summary.ts";
import { tempDir, tempRepo, testConfig, testKernel } from "./helpers.ts";

const offline: typeof fetch = async () => { throw new Error("Unexpected external request"); };

async function setup(t: TestContext, env: NodeJS.ProcessEnv = {}, remote = offline) {
  const dir = tempDir();
  const server = await startApi({ NS_DATA_DIR: dir, NS_API_PORT: "0", ...env }, remote);
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  assert.equal(address.address, "127.0.0.1");
  const base = `http://127.0.0.1:${address.port}`;
  const get = (route: string, init?: RequestInit) => fetch(`${base}/api/${route}`, init);
  async function data(route: string) {
    const response = await get(route);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("content-type")!, /application\/json/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return await response.json() as any;
  }
  // Preserve raw traversal paths and Host; fetch normalizes dot segments and overrides Host.
  function raw(route: string, host = "localhost", chunks: string[] = [], token = "") {
    return new Promise<number>((resolve, reject) => {
      const req = request(base, { path: `/api/${route}`, method: chunks.length ? "POST" : "GET",
        headers: { host, "content-type": "application/json", "x-nightsentinel-token": token } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on("error", reject);
      for (const chunk of chunks) req.write(chunk);
      req.end();
    });
  }
  const kernel = () => testKernel(testConfig({ dataDir: dir, targetRepo: env.NS_TARGET_REPO ?? process.cwd() }));
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dir, get, data, raw, kernel };
}

const emptyTasks = { queued: [], leased: [], done: [], failed: [], dead: [] };
const emptyOpen = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };

test("an empty folder stays empty; the same API observes an actual four-step probe and report", async (t) => {
  const repo = tempRepo();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const { dir, get, data, kernel } = await setup(t, { NS_TARGET_REPO: repo });
  assert.deepEqual(await data("status"), { repository: path.basename(repo), heartbeat: null, stats: null,
    uptimeSec: null, tokensIn: null, tokensOut: null, costUsd: null });
  assert.deepEqual(await data("tasks"), emptyTasks);
  for (const route of ["ledger", "ledger?taskId=unknown", "logs", "findings", "proposals", "reports"]) {
    assert.deepEqual(await data(route), []);
  }
  assert.equal((await get("reports/missing.md")).status, 404);
  assert.equal(await data("quality-gate"), null);
  assert.deepEqual(await data("health-score"), { score: null, inputs: { gateStatus: null, open: emptyOpen, failedTasks: 0 } });
  assert.deepEqual(fs.readdirSync(dir), []);

  const events = await get("events", { signal: AbortSignal.timeout(15_000) });
  const stream = events.body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await stream.read()).value!, /: connected/);
  const worker = kernel();
  try {
    const { item } = await enqueueProbe(worker.queue, worker.config);
    assert.equal((await data("tasks")).queued[0].id, item.id);
    const stats = await runWorker({ ...worker, idleExit: true, pipelines: [probePipeline(worker.config)] });
    const report = writeRunSummary(worker.config, worker.queue, worker.ledger);
    const status = await data("status");
    assert.equal(status.heartbeat.state, "stopped");
    assert.deepEqual(status.stats, stats);
    assert.equal(status.uptimeSec, status.heartbeat.uptimeSec);
    assert.deepEqual([status.tokensIn, status.tokensOut, status.costUsd], [0, 0, 0]);
    const groups = await data("tasks");
    assert.equal(groups.done[0].id, item.id);
    assert.deepEqual(groups.queued, []);
    const timeline = await data(`ledger?taskId=${item.id}`);
    assert.equal(timeline.length, 8);
    assert.equal(timeline[7].step, "record");
    assert.equal(timeline[7].phase, "completed");
    assert.equal(timeline[7].pid, process.pid);
    assert.ok(!("output" in timeline[7]));
    assert.deepEqual(await data("ledger?taskId=other"), []);
    const logs = await data("logs");
    assert.equal(logs[0].event, "worker.started");
    assert.match((await stream.read()).value!, /worker\.started/);
    await stream.cancel();
    const after = await get("events");
    assert.match(after.headers.get("content-type")!, /text\/event-stream/);
    await after.body!.cancel();
    assert.deepEqual(await data("logs?since=0&limit=2"), logs.slice(-2));
    assert.deepEqual(await data(`logs?since=${logs.at(-1).ts}`), []);
    for (const route of ["findings", "proposals"]) assert.deepEqual(await data(route), []);
    assert.equal(await data("quality-gate"), null);
    assert.equal((await data("health-score")).score, 90);
    const name = path.basename(report);
    assert.deepEqual(await data("reports"), [name]);
    const response = await get(`reports/${name}`);
    assert.match(response.headers.get("content-type")!, /text\/markdown/);
    assert.match(await response.text(), /\| done \| 1 \|/);
  } finally { worker.queue.close?.(); }
});

test("morning JSON downloads are scoped to dated reports, parsed and redacted", async t => {
  const hidden = randomUUID();
  const { dir, data, raw } = await setup(t, { NS_API_TOKEN: hidden });
  const name = "morning-2026-12-18.json";
  const file = path.join(dir, "reports", name);
  writeJsonAtomic(file, { fixture: true, human: [hidden], token: hidden });
  assert.deepEqual(await data("reports"), [name]);
  assert.deepEqual(await data(`reports/${name}`), { fixture: true, human: ["[REDACTED]"], token: "[REDACTED]" });
  assert.equal(await raw("reports/morning-other.json"), 400);
  assert.equal(await raw(`reports/..%2F${name}`), 400);
  fs.writeFileSync(file, "{");
  assert.equal(await raw(`reports/${name}`), 500);
  fs.linkSync(file, path.join(dir, "alias"));
  assert.equal(await raw(`reports/${name}`), 400);
});

test("reader refreshes another writer's changes without leasing, expiring or settling anything", async (t) => {
  const { data, kernel } = await setup(t);
  const { queue } = kernel();
  try {
    assert.deepEqual(await data("tasks"), emptyTasks);
    queue.enqueue({ kind: "probe", idempotencyKey: "fixture-a", payload: { private: randomUUID() } });
    const first = [...queue.listEvents()];
    assert.equal((await data("tasks")).queued[0].attempts, 0);
    queue.refresh();
    assert.deepEqual(queue.listEvents(), first);
    const lease = queue.lease("fixture-worker")!;
    queue.enqueue({ kind: "probe", idempotencyKey: "fixture-b", payload: {} });
    const before = [...queue.listEvents()];
    const groups = await data("tasks");
    assert.equal(groups.leased[0].id, lease.item.id);
    assert.equal(groups.queued.length, 1);
    assert.ok(!JSON.stringify(groups).includes(lease.leaseId));
    assert.ok(!("payload" in groups.leased[0]));
    await data("health-score");
    queue.refresh();
    assert.deepEqual(queue.listEvents(), before);
    queue.fail(lease.leaseId, "Fixture failure", { retryable: false });
    assert.equal((await data("tasks")).failed[0].lastError, "Fixture failure");
    assert.equal((await data("health-score")).inputs.failedTasks, 1);
  } finally { queue.close?.(); }
});

test("loopback Host and dashboard CORS checks, strict query, path, method and port validation", async (t) => {
  const { dir, raw, get, data } = await setup(t);
  for (const host of ["localhost.example", "127.0.0.2", "127.0.0.1:99999", "127.0.0.1@localhost", "[::1]"]) {
    assert.equal(await raw("status", host), 403);
  }
  assert.equal(await raw("status", "localhost:4317"), 200);
  const origin = "http://localhost:5173";
  const preflight = await get("proposals/sonar:fixture/reject", { method: "OPTIONS", headers: { origin } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  assert.match(preflight.headers.get("access-control-allow-headers")!, /x-nightsentinel-token/i);
  const denied = await get("status", { headers: { origin: `${origin}0` } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  for (const route of ["reports/../file.md", "reports/%2e%2e/fixture.md", "reports/..%5cfile.md", "reports/%2Ffile.md",
    "reports/a.md:stream.md", "reports/%00.md", "reports/CON.md", "reports/x.json", "reports/%zz", "logs?limit=0",
    "logs?limit=1.1", "logs?limit=1001", "logs?limit=1&limit=2", "logs?since=no", "logs?since=2026-02-30T00:00:00Z",
    "ledger?taskId=..%2F", "ledger?taskId=", "tasks?other=true"]) assert.equal(await raw(route), 400, route);
  assert.equal((await get("other")).status, 404);
  assert.equal((await get("status", { method: "PUT" })).status, 405);
  for (const port of ["1.2", "-1", "65536", "0xff"]) await assert.rejects(startApi({ NS_API_PORT: port }), /NS_API_PORT/);
  const folder = path.join(dir, "reports");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "ignore.txt"), "Fixture");
  fs.linkSync(path.join(folder, "ignore.txt"), path.join(folder, "hardlink.md"));
  assert.equal(await raw("reports/hardlink.md"), 400);
  fs.symlinkSync(dir, path.join(folder, "alias.md"), "junction");
  assert.deepEqual(await data("reports"), []);
  assert.equal(await raw("reports/alias.md"), 400);
});

test("SSE tails only new records across rotation; logs, JSON keys and Markdown are redacted", { timeout: 10000 }, async (t) => {
  const token = randomUUID();
  const { get, data, dir } = await setup(t, { NS_API_TOKEN: token });
  const logs = path.join(dir, "logs");
  fs.mkdirSync(logs);
  const file = path.join(logs, "run-2026-12-17.jsonl");
  const ts = "2026-12-17T23:59:59.000Z";
  fs.writeFileSync(file, JSON.stringify({ ts, event: "fixture.old" }) + "\n");
  const response = await get("events", { signal: AbortSignal.timeout(8000) });
  assert.match(response.headers.get("content-type")!, /text\/event-stream/);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let stream = "";
  async function until(event: string) {
    while (!stream.includes(event)) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      stream += value;
    }
  }
  await until(": connected");
  const hidden = randomUUID();
  const dataRow = { ts, event: "fixture.live", msg: token, data: { password: hidden, [token]: "fixture" } };
  fs.appendFileSync(file, `bad JSON\n${JSON.stringify(dataRow)}\n{"ts":"${ts}"`);
  await until("fixture.live");
  fs.appendFileSync(file, ',"event":"fixture.split"}\n');
  fs.writeFileSync(path.join(logs, "run-2026-12-18.jsonl"), JSON.stringify({ ...dataRow, event: "fixture.next" }) + "\n");
  await until("fixture.next");
  await reader.cancel();
  const events = stream.split("\n").filter((s) => s.startsWith("data: ")).map((s) => JSON.parse(s.slice(6)).event);
  assert.deepEqual(events, ["fixture.live", "fixture.split", "fixture.next"]);
  const rows = await data("logs?limit=3");
  assert.deepEqual(rows.map((row: { event: string }) => row.event), events);
  fs.mkdirSync(path.join(dir, "reports"));
  fs.writeFileSync(path.join(dir, "reports", "fixture.md"), `Fixture ${token} https://user:${hidden}@fixture.invalid/?access_token=${hidden}\n{"password":"fixture ${hidden}"}\nFIXTURE_TOKEN=${hidden}`);
  const report = await (await get("reports/fixture.md")).text();
  for (const value of [stream, JSON.stringify(rows), report]) {
    assert.ok(!value.includes(token) && !value.includes(hidden));
    assert.match(value, /\[REDACTED\]/);
  }
  fs.writeFileSync(path.join(dir, "heartbeat.json"), `broken ${token}`);
  const failure = await get("status");
  assert.equal(failure.status, 500);
  assert.ok(!(await failure.text()).includes(token));
});

test("quality and health share a 60 second default-branch gate; latest scan includes human and auto-fix decisions", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  const token = randomUUID();
  const { data, kernel, dir } = await setup(t, { SONAR_TOKEN: token, SONAR_PROJECT_KEY: "fixture" }, async (input, init) => {
    const req = new Request(input, init);
    assert.equal(req.method, "GET");
    assert.ok(!new URL(req.url).searchParams.has("branch"));
    calls++;
    if (calls === 3) throw new Error(token);
    return Response.json({ projectStatus: { status: calls === 1 ? "ERROR" : "OK",
      conditions: [{ status: "ERROR", metricKey: token, actualValue: 1, errorThreshold: 2 }] } });
  });
  const human = { findingKey: "sonar:human", finding: { key: "sonar:human", severity: "critical", message: token }, verdict: "needs-human" };
  writeJsonAtomic(path.join(dir, "findings.json"), [human]);
  assert.equal((await data("findings"))[0].finding.message, "[REDACTED]");
  const { ledger, queue } = kernel();
  try {
    const taskId = "fixture-scan";
    const finding = { key: "sonar:other", severity: "medium" };
    const decisions = [{ findingKey: human.findingKey, verdict: human.verdict }, { findingKey: finding.key, verdict: "auto-fix" }];
    for (const [step, output] of Object.entries({ triage: { findings: [human.finding, finding] }, triage_review: { decisions }, enqueue: {} })) {
      ledger.append({ step, output, taskId, phase: "completed", agent: "triage" });
    }
    ledger.append({ step: "triage", taskId: "unfinished", phase: "completed", agent: "triage", output: { findings: [] } });
    assert.deepEqual((await data("findings"))[1], { ...decisions[1], finding });
    const gate = await data("quality-gate");
    assert.equal(gate.status, "ERROR");
    assert.equal(gate.failedConditions[0].metric, "[REDACTED]");
    now += 59_999;
    assert.deepEqual(await data("health-score"), { score: 45, inputs: {
      gateStatus: "ERROR", open: { ...emptyOpen, critical: 1, medium: 1 }, failedTasks: 0 } });
    assert.equal(calls, 1);
    now++;
    assert.equal((await data("health-score")).score, 75);
    assert.equal(calls, 2);
    now += 60_000;
    assert.equal(await data("quality-gate"), null);
    assert.equal(calls, 3);
  } finally { queue.close?.(); }
});

test("dashboard project links get only the configured HTTPS origin", async (t) => {
  const { data } = await setup(t, { SONAR_HOST_URL: "https://fixture.invalid/subpath?name=fixture" });
  assert.equal((await data("status")).sonarOrigin, "https://fixture.invalid");
});

test("without Sonar credentials a failed branch gate remains identifiable in the ledger", async (t) => {
  const { kernel, data } = await setup(t);
  const { ledger, queue } = kernel();
  const gate = { status: "ERROR", branch: "nightsentinel/fix-fixture", projectKey: "fixture", checkedAt: new Date().toISOString(), failedConditions: [] };
  ledger.append({ step: "quality_gate", phase: "failed", taskId: "fixture", agent: "quality", output: gate });
  queue.close?.();
  assert.deepEqual(await data("quality-gate"), gate);
});

const key = "dependency-audit:@fixture/package";
const proposal = `proposals/${encodeURIComponent(key)}`;

test("approval and rejection fail closed with no API token, invalid credentials, overrides or oversized JSON", async (t) => {
  const disabled = await setup(t);
  const token = randomUUID();
  const { get, raw } = await setup(t, { NS_API_TOKEN: token });
  const headers = { "x-nightsentinel-token": token, "content-type": "application/json" };
  for (const action of ["approve", "reject"]) {
    const route = `${proposal}/${action}`;
    const response = await disabled.get(route, { method: "POST", headers });
    assert.equal(response.status, 403);
    assert.match(await response.text(), /NS_API_TOKEN is unset/);
    assert.equal((await get(route, { method: "POST" })).status, 403);
    assert.equal((await get(route, { method: "POST", headers: { "x-nightsentinel-token": randomUUID() } })).status, 403);
    assert.equal((await get(route, { method: "POST", headers: { ...headers, origin: "https://fixture.invalid" } })).status, 403);
    for (const body of ["{", "null", "[]", '{"number":7}']) {
      assert.equal((await get(route, { method: "POST", headers, body })).status, 400);
    }
    assert.equal((await get(route, { method: "POST", headers: { "x-nightsentinel-token": token }, body: "{}" })).status, 415);
    assert.equal((await get(route, { method: "POST", headers, body: "x".repeat(16385) })).status, 413);
    assert.equal(await raw(route, "localhost", ["{" + " ".repeat(16383), "}"], token), 413);
    assert.equal((await get(route, { method: "POST", headers, body: "{}" })).status, 503);
  }
  assert.equal((await get("proposals/%2e%2e%2Fbad/approve", { method: "POST", headers })).status, 400);
  assert.equal((await get(`${proposal}/merge`, { method: "POST", headers })).status, 404);
});

for (const action of ["approve", "reject"]) {
  test(`authenticated ${action} checks the live identity through injected GitHub HTTP and persists once`, async (t) => {
    const token = randomUUID();
    const commit = "a".repeat(40);
    const env = { NS_API_TOKEN: token, GITHUB_TOKEN: randomUUID(), GITHUB_OWNER: "fixture", GITHUB_REPO: "repository" };
    const calls: string[] = [];
    let sha = "b".repeat(40);
    let notify!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { notify = resolve; });
    const paused = new Promise<void>((resolve) => { release = resolve; });
    const { get, data, dir } = await setup(t, env, async (input, init) => {
      const req = new Request(input, init);
      const route = new URL(req.url).pathname.replace("/repos/fixture/repository", "");
      calls.push(`${req.method} ${route}`);
      if (route === "/pulls" && req.method === "GET") {
        return Response.json([{ number: 7, draft: true, html_url: "https://fixture.invalid/pull/7", node_id: "fixture" }]);
      }
      if (route.startsWith("/commits/")) return Response.json({ sha });
      if (route === "/graphql" && (await req.text()).includes("markPullRequestReadyForReview")) {
        return Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
      }
      if (route === "/issues/7/comments") {
        if (req.method === "GET") return Response.json([]);
        notify();
        await paused;
        return Response.json({});
      }
      throw new Error("Unexpected fixture call");
    });
    const post = (route: string) => get(route, { method: "POST", headers: { "x-nightsentinel-token": token } });
    const other = action === "approve" ? "reject" : "approve";
    const route = `${proposal}/${action}`;
    assert.equal((await post(route)).status, 404);
    assert.equal(calls.length, 0);
    saveProposal(dir, { repoId: "fixture/repository", commit, findingKey: key, number: 7, title: "Fixture",
      branch: "nightsentinel/fix-fixture", testsPassed: true, draft: true, approval: "awaiting-approval", qualityGate: "OK" });
    assert.equal((await post(route)).status, 409);
    assert.ok(calls.every((call) => call.startsWith("GET")));
    assert.equal((await data("proposals"))[0].approval, "awaiting-approval");
    sha = commit;
    const active = post(route);
    await Promise.race([started, active.then((res) => assert.fail(`Unexpected early ${res.status}`))]);
    try { assert.equal((await post(`${proposal}/${other}`)).status, 409); }
    finally { release(); }
    assert.equal((await active).status, 200);
    const count = calls.length;
    assert.equal((await post(route)).status, 200);
    assert.equal((await post(`${proposal}/${other}`)).status, 409);
    assert.equal(calls.length, count);
    const [row] = await data("proposals");
    assert.equal(row.approval, action === "approve" ? "approved" : "rejected");
    assert.equal(row.readyForReview, action === "approve");
    assert.deepEqual(calls.filter((call) => call.startsWith("POST")),
      action === "approve" ? ["POST /graphql", "POST /issues/7/comments"] : ["POST /issues/7/comments"]);
  });
}
