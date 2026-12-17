import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { enqueueProbe, git, probePipeline } from "../src/chores/probe.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { buildRunSummary } from "../src/summary.ts";
import { tempDir, tempRepo, testConfig, testKernel } from "./helpers.ts";

const root = path.resolve(import.meta.dirname, "..");

test("git helper refuses anything outside the read-only allowlist", async () => {
  const repo = tempRepo();
  await assert.rejects(git(repo, ["push", "--force"]), /not on the probe's read-only allowlist/);
  await assert.rejects(git(repo, ["reset", "--hard"]), /allowlist/);
  assert.match(await git(repo, ["rev-parse", "HEAD"]), /^[0-9a-f]{40}$/);
});

test("probe: one commit is queued once, probed in four steps, and recorded", async () => {
  const kernel = testKernel(testConfig({ targetRepo: tempRepo() }));
  const first = await enqueueProbe(kernel.queue, kernel.config);
  const second = await enqueueProbe(kernel.queue, kernel.config);
  assert.equal(first.deduped, false);
  assert.equal(second.deduped, true, "the same commit is never queued twice");

  const stats = await runWorker({ ...kernel, pipelines: [probePipeline(kernel.config)], idleExit: true });
  assert.equal(stats.tasksSucceeded, 1);
  assert.equal(stats.stepsExecuted, 4);

  const record = JSON.parse(fs.readFileSync(path.join(kernel.config.dataDir, "probes", `${first.item.id}.json`), "utf8")) as Record<string, unknown>;
  assert.equal(record.head, first.head);
  assert.equal(record.trackedFiles, 2);
  assert.match(String(record.treeFingerprint), /^[0-9a-f]{64}$/);

  assert.equal((await enqueueProbe(kernel.queue, kernel.config)).deduped, true, "still deduplicated after completion");
  assert.equal((await enqueueProbe(kernel.queue, kernel.config, "again")).deduped, false, "a salt forces a new task");

  const summary = buildRunSummary(kernel.config, kernel.queue, kernel.ledger);
  assert.match(summary, /\| done \| 1 \|/);
  assert.match(summary, /\| completed \| 4 \|/);
});

test("probe: enqueue fails clearly when the target is not a Git repository", async () => {
  const kernel = testKernel(testConfig({ targetRepo: tempDir() }));
  await assert.rejects(enqueueProbe(kernel.queue, kernel.config));
});

test("pull the plug: a worker killed mid-step is resumed by a new process without redoing finished steps", { timeout: 90_000 }, () => {
  const run = spawnSync(process.execPath, ["--no-warnings", path.join(root, "scripts", "crash-test.ts"), "--step-delay", "900"], {
    cwd: root,
    env: { ...process.env, NS_TARGET_REPO: tempRepo() },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Verdict: PASS/);
  const evidenceFile = /Evidence saved to (.+crash-evidence\.json)/.exec(run.stdout)?.[1];
  assert.ok(evidenceFile);
  const evidence = JSON.parse(fs.readFileSync(evidenceFile, "utf8")) as { checks: { pass: boolean }[]; killedDuringStep: string };
  assert.equal(evidence.killedDuringStep, "inventory");
  assert.ok(evidence.checks.length >= 8 && evidence.checks.every((check) => check.pass));
  fs.rmSync(path.dirname(evidenceFile), { recursive: true, force: true });
});

test("crash-test --verify fails honestly on a run that was never interrupted", async () => {
  const kernel = testKernel(testConfig({ targetRepo: tempRepo() }));
  await enqueueProbe(kernel.queue, kernel.config);
  await runWorker({ ...kernel, pipelines: [probePipeline(kernel.config)], idleExit: true });
  const { verifyRecovery } = await import("../scripts/crash-test.ts");
  const evidence = verifyRecovery(kernel.config.dataDir);
  assert.equal(evidence.verdict, "FAIL");
  assert.equal(evidence.checks.find((check) => check.name.includes("two or more processes"))?.pass, false);
});
