import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { verifyRecovery } from "../scripts/crash-test.ts";
import { enqueueProbe } from "../src/chores/probe.ts";
import { decideProposal, ProposalConflict, saveProposal } from "../src/chores/proposals.ts";
import { createGitHubClient } from "../src/integrations/github.ts";
import { remoteGit } from "../src/integrations/remote-git.ts";
import { createSonarClient } from "../src/integrations/sonar.ts";
import { NonRetryableError } from "../src/kernel/pipeline.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { readJsonLines } from "../src/log.ts";
import { redact, redactDeep } from "../src/redact.ts";
import { assertAllowedCommand } from "../src/security/guards.ts";
import { buildRunSummary } from "../src/summary.ts";
import { tempDir, tempRepo, testConfig, testKernel } from "./helpers.ts";

// Synthetic markers, injected network and remote Git. No service credentials.
test("credential fields, URL userinfo, headers and environment-style assignments are redacted", () => {
  const marker = randomUUID();
  const inputs = [`https://user:${marker}@fixture.invalid`, `?access_token=${marker}`, `Authorization: Basic ${marker}`,
    `DB_PASSWORD='fixture ${marker}'`, JSON.stringify({ private_key: marker })];
  for (const input of inputs) assert.ok(!redact(input, []).includes(marker));
  assert.deepEqual(redactDeep({ service_token: marker, tokensIn: 23 }, []), { service_token: "[REDACTED]", tokensIn: 23 });
});

test("torn ledger and log preserve the next entry; Omega errors and outputs are redacted before storage", async t => {
  const k = testKernel();
  t.after(() => k.queue.close?.());
  const marker = randomUUID();
  for (const file of [k.ledger.file, k.log.currentFile()]) fs.writeFileSync(file, '{"broken":');
  const { item } = k.queue.enqueue({ kind: "fixture", idempotencyKey: "fixture", payload: {} });
  await runWorker({ ...k, idleExit: true, pipelines: [{ kind: "fixture", steps: [
    { id: "one", agent: "fixture", run: async () => ({ value: `FIXTURE_TOKEN=${marker}` }) },
    { id: "two", agent: "fixture", run: async () => { throw new NonRetryableError(`DB_PASSWORD=${marker}`); } },
  ] }] });
  assert.equal(k.ledger.all()[0]?.phase, "started");
  const events = readJsonLines<{event: string; data: {rssMb: number}}>(k.log.currentFile());
  assert.equal(events[0]?.event, "worker.started");
  const beats = events.filter(row => row.event === "worker.heartbeat");
  assert.ok(beats.length >= 2 && beats.every(row => row.data.rssMb > 0));
  assert.equal(k.queue.list()[0]?.state, "failed");
  for (const value of [k.ledger.all(), events, k.checkpoints.load(item.id), k.queue.listEvents(), buildRunSummary(k.config, k.queue, k.ledger)]) {
    assert.ok(!JSON.stringify(value).includes(marker));
  }
  assert.equal(verifyRecovery(k.config.dataDir).checks.find(c => c.name.includes("malformed"))?.pass, false);
});

for (const maxAttempts of [1, 2, 3]) {
  test(`probe stops at ${maxAttempts} total attempt(s) even on the next poll`, async t => {
    const k = testKernel(testConfig({ targetRepo: tempRepo(), maxAttempts }));
    t.after(() => k.queue.close?.());
    await enqueueProbe(k.queue, k.config);
    const stats = await runWorker({ ...k, idleExit: true, pipelines: [{ kind: "probe", steps: [
      { id: "fail", agent: "fixture", run: async () => { throw new Error("fixture"); } },
    ] }] });
    assert.equal(stats.tasksFailed, maxAttempts);
    assert.equal((await enqueueProbe(k.queue, k.config)).deduped, true);
    assert.equal(k.queue.list().length, 1);
  });
}

test("a lease expired during work recovers the finished checkpoint without repeating the step", async t => {
  const k = testKernel(testConfig({ leaseVisibilityMs: 500 }));
  t.after(() => k.queue.close?.());
  k.queue.enqueue({ kind: "fixture", idempotencyKey: "fixture", payload: {} });
  let calls = 0;
  const stats = await runWorker({ ...k, idleExit: true, pipelines: [{ kind: "fixture", steps: [
    { id: "finish", agent: "fixture", run: async () => {
      calls++;
      // Hold the event loop past a real lease expiry, including its renewal callback.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 750);
      return {};
    } },
  ] }] });
  assert.equal(calls, 1);
  assert.equal(stats.tasksRecovered, 1);
  assert.equal(stats.tasksSucceeded, 1);
});

test("a stop during monitoring does not lease more work", async t => {
  const k = testKernel();
  t.after(() => k.queue.close?.());
  const controller = new AbortController();
  k.queue.enqueue({ kind: "probe", idempotencyKey: "fixture", payload: {} });
  await runWorker({ ...k, pipelines: [], signal: controller.signal, onTick: () => controller.abort() });
  assert.equal(k.queue.list()[0]?.state, "queued");
});

test("remote checks require a single matching GitHub URL before any fetch or push", async () => {
  const repo = "fixture/repo";
  const signal = new AbortController().signal;
  const url = `https://github.com/${repo}`;
  for (const args of [["set-url", "origin"], ["get-url", "other"], ["get-url", "--all", "--all", "origin"]]) {
    assert.throws(() => assertAllowedCommand("git", ["remote", ...args]));
  }
  for (const wrong of ["", `${url}-other`, `${url}\n${url}`, `https://user@github.com/${repo}`, `git@fixture.invalid:${repo}`]) {
    await assert.rejects(remoteGit(".", repo, "push", "nightsentinel/fix-fixture", signal, async (_, args) => {
      assert.deepEqual(args, ["remote", "get-url", "--push", "--all", "origin"]);
      return { stdout: wrong };
    }), NonRetryableError);
  }
  for (const origin of [url, `git@github.com:${repo}.git`, `ssh://git@github.com/${repo}`]) {
    const calls: string[] = [];
    await remoteGit(".", repo, "fetch", "a".repeat(40), signal, async (_, args) => {
      calls.push(args[0]!);
      return { stdout: origin };
    });
    assert.deepEqual(calls, ["remote", "fetch"]);
  }
});

test("red or untested stored proposals cannot authorize a human approval", async () => {
  const dir = tempDir();
  let calls = 0;
  const github = createGitHubClient({ owner: "fixture", repo: "repo", token: randomUUID(), fetch: async () => {
    calls++; throw new Error("unexpected request");
  } });
  for (const testsPassed of [false, true]) {
    const findingKey = `fixture:${testsPassed}`;
    saveProposal(dir, { findingKey, repoId: "fixture/repo", number: 7, commit: "a".repeat(40), title: "Fixture",
      approval: "awaiting-approval", testsPassed, branch: "nightsentinel/fix-fixture", draft: true, qualityGate: testsPassed ? "ERROR" : "OK" });
    await assert.rejects(decideProposal(dir, "fixture/repo", findingKey, "approve", github, async () => true), ProposalConflict);
  }
  assert.equal(calls, 0);
});

test("service retry counts have a ceiling, explicit GitHub quota waits can be cancelled, inconsistent gates fail closed", async () => {
  const token = randomUUID();
  const options = { token, owner: "fixture", repo: "repository", projectKey: "fixture" };
  assert.throws(() => createGitHubClient({ ...options, retries: 11 }), /retry count/);
  assert.throws(() => createSonarClient({ ...options, retries: 11 }), /retry count/);
  let calls = 0;
  const github = createGitHubClient({ ...options, fetch: async () => {
    calls++;
    return new Response(null, { status: 403, headers: { "Retry-After": "90" } });
  } });
  await assert.rejects(github.getDefaultBranch(AbortSignal.timeout(50)), /abort/i);
  assert.equal(calls, 1);
  const sonar = createSonarClient({ ...options, fetch: async () => Response.json({
    projectStatus: { status: "OK", conditions: [{ status: "ERROR" }] },
  }) });
  await assert.rejects(sonar.getQualityGate("nightsentinel/fix-fixture"), /Contradictory/);
});

test("an unrelated task's recovery and resume cannot prove a restart", () => {
  const dir = tempDir();
  const base = { taskId: "fixture", agent: "fixture", ts: new Date().toISOString() };
  const lines = [
    { ...base, pid: 1, step: "a", phase: "completed" }, { ...base, pid: 1, step: "b", phase: "started" },
    { ...base, pid: 2, step: "b", phase: "started" }, { ...base, pid: 2, step: "b", phase: "completed" },
  ];
  fs.writeFileSync(path.join(dir, "ledger.jsonl"), lines.map(row => JSON.stringify(row)).join("\n"));
  fs.mkdirSync(path.join(dir, "logs"));
  fs.writeFileSync(path.join(dir, "logs", "run-2000-01-01.jsonl"), ["task.recovered", "task.resumed", "task.succeeded"]
    .map(event => JSON.stringify({ ...base, pid: 2, taskId: "different-fixture", event })).join("\n"));
  assert.equal(verifyRecovery(dir, 1, "b").verdict, "FAIL");
});
