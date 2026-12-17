import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { buildReportData, checkedNarrative, renderReport, writeMorningReport } from "../src/agents/report.ts";
import { main } from "../src/cli.ts";
import { writeJsonAtomic } from "../src/kernel/store.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { tempDir, testConfig, testKernel } from "./helpers.ts";

function fixture(t: TestContext) {
  const k = testKernel(testConfig());
  const dir = k.config.dataDir;
  t.after(() => { k.queue.close?.(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const save = (name: string, data: unknown) => writeJsonAtomic(path.join(dir, name), data);
  return { ...k, dir, save };
}

const issue = { key: "sonar:fixture", severity: "medium", message: "Fixture bug", file: "index.ts", line: 13, kind: "bug" };
const draft = { findingKey: issue.key, title: "Fixture repair", branch: "fixture", number: 7, url: "https://fixture.invalid/pull/7",
  testsPassed: true, qualityGate: "OK", draft: true, approval: "awaiting-approval" };

test("clean fixture: Omega checkpoint, validation, proposal, usage and stable replay of both exports", async t => {
  const k = fixture(t);
  const { item } = k.queue.enqueue({ kind: "scan", idempotencyKey: "fixture", payload: {} });
  const outputs = {
    triage: { findings: [issue], decisions: [{ findingKey: issue.key, verdict: "auto-fix" }] },
    repair: { findingKey: issue.key, changed: true, usage: { tokensIn: 38, tokensOut: 12, costUsd: 0.023 } },
    validate: { passed: true, command: "npm test", durationMs: 62, exitCode: 0, tail: "PRIVATE OUTPUT" },
    quality_gate: { status: "OK", projectKey: "fixture", branch: draft.branch }, propose: draft,
  };
  const steps = Object.entries(outputs).map(([id, output]) => ({ id, agent: "fixture", run: async () => output }));
  await runWorker({ ...k, pipelines: [{ kind: "scan", steps }], idleExit: true });
  const snapshot = buildReportData(k.dir);
  assert.equal(snapshot.incomplete, false);
  assert.deepEqual(snapshot.failures, []);
  assert.equal(snapshot.checkpoints[0]?.phase, "finished");
  assert.equal(snapshot.readyCount, 1);
  assert.equal(snapshot.bySeverity.medium, 1);
  assert.ok(snapshot.runtimeMs !== null && snapshot.resources.longestGapMs !== null);
  assert.equal(snapshot.usage.costUsd, 0.023);
  assert.match(renderReport(snapshot), /\[#7\]\(https:\/\/fixture.invalid\/pull\/7\).*tests: passed · gate: OK/);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE OUTPUT/);
  const events = k.queue.listEvents().length;
  const base = path.join(k.dir, await writeMorningReport(k.config, k.log));
  const md = fs.readFileSync(`${base}.md`, "utf8");
  const json = JSON.parse(fs.readFileSync(`${base}.json`, "utf8"));
  for (const extension of ["md", "json"]) {
    const bytes = fs.readFileSync(`${base}.${extension}`);
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    assert.ok(decoded.includes("·"));
    assert.doesNotMatch(decoded, /[\u0000\uFEFF\uFFFD]|Ã‚|Â·/);
  }
  assert.deepEqual(json.counts, snapshot.counts);
  assert.equal(json.tasks[0].id, item.id);
  assert.equal(md, renderReport(snapshot));
  fs.unlinkSync(`${base}.md`);
  await writeMorningReport(k.config, k.log);
  assert.equal(fs.readFileSync(`${base}.md`, "utf8"), md);
  assert.deepEqual(buildReportData(k.dir), snapshot);
  assert.equal(k.queue.listEvents().length, events);
  assert.equal(k.ledger.all().filter(r => r.step === "publish" && r.phase === "completed").length, 1);
  k.save("proposals.json", [{ ...draft, approval: "rejected" }]);
  assert.equal(buildReportData(k.dir).readyCount, 0);
});

test("dead-lettered fixture preserves all failed attempts, red gates, base failures and prioritized human actions", async t => {
  const k = fixture(t);
  const marker = randomUUID();
  const { item } = k.queue.enqueue({ kind: "repair", idempotencyKey: "fixture", payload: { finding: issue }, maxAttempts: 1 });
  const runs = await runWorker({ ...k, idleExit: true, pipelines: [{ kind: "repair", steps: [{
    id: "repair", agent: "fixture", run: async () => { throw new Error(`fixture failure FIXTURE_TOKEN=${marker}`); },
  }] }] });
  assert.equal(runs.tasksDead, 1);
  const base = { phase: "failed", agent: "fixture", taskId: item.id } as const;
  k.ledger.append({ ...base, step: "validate", error: "base unavailable", output: { passed: false, verdict: "needs-human", reason: "base unavailable" } });
  k.ledger.append({ ...base, step: "quality_gate", error: "red branch", output: { status: "ERROR", branch: "fixture-branch",
    failedConditions: [{ metric: "coverage", actual: "49", threshold: "80" }] } });
  k.save("findings.json", [issue, { ...issue, key: "fixture-critical", severity: "critical", kind: "secret", message: marker }]
    .map(finding => ({ finding, verdict: "needs-human", reason: "Fixture policy" })));
  k.save("proposals.json", [{ ...draft, url: "javascript:untrusted", testsPassed: false }]);
  const data = buildReportData(k.dir);
  assert.match(data.human[0]!, /critical.*index.ts:13.*rotate/);
  assert.equal(data.readyCount, 0);
  assert.equal(data.stepCounts.failed, 4);
  const md = renderReport(data);
  assert.match(md, /Dead-lettered repair.*fixture failure/);
  assert.match(md, /fixture-branch.*ERROR.*coverage: 49 \(threshold 80\)/);
  assert.match(md, /base unavailable/);
  assert.ok(!JSON.stringify(data).includes(marker));
  assert.doesNotMatch(md, /javascript:|\$0/);
});

test("crash fixture across UTC midnight distinguishes PID changes, expired leases, checkpoint resumes and ledger reuse", t => {
  const k = fixture(t);
  const start = "2026-12-17T23:59:59.000Z", end = "2026-12-18T00:00:03.500Z";
  const write = (ts: string, pid: number, events: string[]) => fs.writeFileSync(path.join(k.dir, "logs", `run-${ts.slice(0, 10)}.jsonl`),
    events.map(event => JSON.stringify({ ts, pid, taskId: "fixture", event })).join("\n"));
  write(start, 11, ["night.started", "worker.heartbeat"]);
  write(end, 21, ["task.recovered", "task.resumed", "worker.heartbeat"]);
  const step = { taskId: "fixture", agent: "monitor", step: "snapshot" };
  fs.writeFileSync(k.ledger.file, [JSON.stringify({ ...step, pid: 11, ts: start, phase: "completed", output: { usage: { tokensIn: 17 } } }),
    JSON.stringify({ ...step, pid: 21, ts: end, phase: "skipped" }), "{"].join("\n"));
  k.save("crash-evidence.json", { killedPid: 11, killedDuringStep: "inventory", verdict: "PASS" });
  k.save("heartbeat.json", { ts: end, pid: 21, state: "working", rssMb: 91, cpuUserMs: 274, heapUsedMb: 18 });
  const data = buildReportData(k.dir);
  assert.equal(data.window.spanMs, 4500);
  assert.equal(data.runtimeMs, null);
  assert.equal(data.resources.longestGapMs, 4500);
  assert.equal(data.usage.tokensIn, 17);
  assert.equal(data.usage.costUsd, null);
  assert.deepEqual(data.recovery.recovered, ["fixture"]);
  assert.equal(data.recovery.reused.length, 1);
  assert.equal(data.incomplete, true);
  const md = renderReport(data);
  for (const word of ["Crash verification: PASS", "PID 11 → 21", "Resumed from checkpoint", "Reused ledger result", "interrupted", "91 MiB", "274 ms", "malformed"]) assert.ok(md.includes(word), word);
});

test("empty and damaged inputs stay incomplete; reporting never leases pending work or fabricates measurements", async t => {
  const missing = path.join(tempDir(), "absent");
  const empty = buildReportData(missing);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(empty.usage.tokensIn, null);
  assert.equal(empty.resources.longestGapMs, null);
  assert.match(renderReport(empty), /Incomplete evidence.*No completed security scan/);
  const k = fixture(t);
  k.queue.enqueue({ kind: "repair", idempotencyKey: "fixture", payload: {} });
  k.save("checkpoints/fixture.json", { phase: "after_superstep", nextNodeIds: ["validate"] });
  k.save("proposals.json", {});
  fs.writeFileSync(path.join(k.dir, "heartbeat.json"), "{");
  k.ledger.append({ taskId: "fixture", agent: "repair", step: "repair", phase: "started" });
  k.log.log({ level: "error", agent: "monitor", event: "monitor.scan_failed", msg: "fixture <script>\n# warning" });
  t.mock.method(console, "log", () => {});
  const env = { NS_DATA_DIR: k.dir };
  assert.equal(await main(["report"], env, async () => { throw Error("no network"); }), 0);
  const data = buildReportData(k.dir);
  const md = renderReport(data);
  assert.equal(data.counts.queued, 1);
  assert.equal(data.tasks[0]?.attempts, 0);
  assert.equal(data.checkpoints[0]?.next[0], "validate");
  assert.match(md, /Unreadable heartbeat.json/);
  assert.match(md, /Unreadable proposals.json/);
  assert.doesNotMatch(md, /<script>|\n# warning/);
  assert.match(md, /Step started without a result/);
});

test("fake Ollama editor inventing a number is discarded; the tool uses fenced inputs and the exact template", async t => {
  const k = fixture(t);
  const data = buildReportData(k.dir);
  const invented = JSON.stringify({ verdict: ["99999999999 repairs", "fixture", "fiction"], nightLog: "fixture" });
  let body = "";
  const file = await writeMorningReport(k.config, k.log, { NS_MODEL: "ollama:fixture" }, async (_url, init) => {
    body = String(init?.body);
    return Response.json({ model: "fixture", message: { role: "assistant", content: invented }, done: true, prompt_eval_count: 17, eval_count: 10 });
  });
  assert.match(body, /untrusted.*phrases/s);
  const md = fs.readFileSync(path.join(k.dir, `${file}.md`), "utf8");
  assert.equal(md, renderReport(data));
  const json = JSON.parse(fs.readFileSync(path.join(k.dir, `${file}.json`), "utf8"));
  assert.deepEqual(json.editorUsage, { tokensIn: 17, tokensOut: 10 });
  assert.deepEqual(checkedNarrative(data, "not JSON"), json.narrative);
  assert.deepEqual(checkedNarrative(data, invented), json.narrative);
  assert.deepEqual(checkedNarrative(data, JSON.stringify({ ...json.narrative, nightLog: "All fixed!" })), json.narrative);
});
