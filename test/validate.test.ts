import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { repairSlug, repairStep } from "../src/agents/repair.ts";
import { validateStep, ValidationFailure, type ValidationDeps } from "../src/agents/validate.ts";
import { childEnvironment } from "../src/integrations/command.ts";
import { runValidationCommand } from "../src/integrations/validation-command.ts";
import { NonRetryableError } from "../src/kernel/pipeline.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { assertAllowedCommand } from "../src/security/guards.ts";
import { tempRepo, testConfig, testKernel } from "./helpers.ts";

// Local Git and npm, dependency-free fixture packages, injected Tirion. No remote services.
const finding = { key: "sonar:validation-fixture", rule: "fixture", message: "Fix fixture", file: "index.js" };
const green = "console.log('fixture base passed');\n";
const fixed = "console.log('fixture repair passed');\n";
const scripts = { test: "node index.js", "test:ci": "node index.js", pretest: "node -e \"process.exit(42)\"", postinstall: "node -e \"process.exit(43)\"" };

function fixture(t: TestContext, edit = fixed, base = green, manifest: unknown = { scripts }) {
  const targetRepo = tempRepo();
  const kernel = testKernel(testConfig({ targetRepo, stepTimeoutMs: 30_000 }));
  const { dataDir } = kernel.config;
  t.after(() => {
    kernel.queue.close?.();
    for (const dir of [dataDir, targetRepo]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const git = (...args: string[]) => {
    assertAllowedCommand("git", args);
    return execFileSync("git", args, { cwd: targetRepo, encoding: "utf8", timeout: 10_000, stdio: "pipe",
      env: { ...childEnvironment(process.env), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@localhost",
        GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@localhost" } }).trim();
  };
  fs.writeFileSync(path.join(targetRepo, "index.js"), base);
  fs.writeFileSync(path.join(targetRepo, "package.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  fs.writeFileSync(path.join(targetRepo, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {} } }));
  git("add", "-A");
  git("commit", "-m", "fixture tests");
  const parent = git("rev-parse", "HEAD");
  const task = { id: "validation-fixture", kind: "repair", idempotencyKey: finding.key, payload: { finding } };
  const deps = { targetRepo, dataDir, ledger: kernel.ledger, env: {} };
  const repair = repairStep({ ...deps, timeoutSec: 10, runner: async (_name, _args, { cwd }) => {
    fs.writeFileSync(path.join(cwd, "index.js"), edit);
    return { stdout: JSON.stringify({ outcome: { status: "completed" }, final_text: "fixture repair" }) };
  } });
  const context = { task, signal: new AbortController().signal, previous: {}, log: kernel.log };
  const prepare = async () => ({ ...context, previous: { repair: await repair.run(context) } });
  const worker = async (options: Partial<ValidationDeps> = {}) => {
    let gates = 0;
    const gate = { id: "quality_gate", agent: "quality", run: async () => { gates++; return {}; } };
    kernel.queue.enqueue({ ...task, maxAttempts: 3 });
    const stats = await runWorker({ ...kernel, idleExit: true,
      pipelines: [{ kind: task.kind, steps: [repair, validateStep({ ...deps, ...options }), gate] }] });
    const entry = kernel.ledger.all().find((item) => item.step === "validate" && item.phase !== "started")!;
    return { stats, gates, entry };
  };
  return { kernel, deps, prepare, worker, parent, cwd: path.join(dataDir, "worktrees", repairSlug(finding.key)) };
}

test("worker validates the detached parent then the actual fix without running install or pretest hooks", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.deps.targetRepo, "index.js"), "uncommitted fixture");
  const { stats, gates, entry } = await f.worker();
  assert.equal(entry.phase, "completed", JSON.stringify(entry));
  assert.equal(stats.tasksSucceeded, 1);
  assert.equal(gates, 1);
  assert.equal(entry.agent, "validator");
  assert.equal(entry.output?.passed, true);
  assert.equal(entry.output?.command, "npm test");
  assert.equal(entry.output?.exitCode, 0);
  assert.ok(Number(entry.output?.durationMs) > 0);
  assert.match(String(entry.output?.tail), /fixture repair passed/);
  const baseline = f.kernel.ledger.outputs(entry.taskId).validate_base!;
  assert.equal(baseline.commit, f.parent);
  assert.match(String(baseline.tail), /fixture base passed/);
  assert.equal(fs.readFileSync(path.join(f.deps.targetRepo, "index.js"), "utf8"), "uncommitted fixture");
});

test("failed tests stop the pipeline once and retain only 40 redacted lines, including stderr", async (t) => {
  const f = fixture(t, `for(let n=0;n<60;n++) console.error('fixture line '+n);
console.error('ghp_'+'Z'.repeat(30)); process.exitCode=7;`);
  const { stats, gates, entry } = await f.worker();
  assert.equal(entry.phase, "failed", JSON.stringify(entry));
  assert.equal(stats.tasksFailed, 1);
  assert.equal(gates, 0);
  assert.equal(entry.output?.passed, false);
  assert.equal(entry.output?.exitCode, 7);
  const tail = String(entry.output?.tail);
  assert.equal(tail.split("\n").length, 40);
  assert.match(tail, /fixture line 59\n\[REDACTED\]/);
  assert.doesNotMatch(tail, /fixture line 1\n/);
  assert.ok(!JSON.stringify(f.kernel.ledger.all()).includes("Z".repeat(30)));
  assert.equal(f.kernel.ledger.outputs(entry.taskId).validate, undefined);
});

test("timeout kills npm's hanging test child, not just the npm parent", async (t) => {
  const f = fixture(t, "console.log('fixture pid='+process.pid); setTimeout(()=>{}, 15000);\n");
  const ctx = await f.prepare();
  fs.mkdirSync(path.join(f.cwd, "node_modules"));
  const step = validateStep({ ...f.deps, env: { NS_TEST_TIMEOUT_MS: "6000" } });
  let pid = 0;
  await assert.rejects(step.run(ctx), (error) => {
    assert.ok(error instanceof ValidationFailure);
    assert.match(error.message, /timed out/i);
    assert.equal(error.output.exitCode, null);
    pid = Number(/fixture pid=(\d+)/.exec(error.output.tail)?.[1]);
    assert.ok(pid > 0, `expected a fixture child PID: ${JSON.stringify(error.output)}`);
    return true;
  });
  for (let i = 0; i < 30; i++) {
    try { process.kill(pid, 0); } catch (error) { assert.equal((error as NodeJS.ErrnoException).code, "ESRCH"); return; }
    await sleep(50);
  }
  assert.fail("test process survived the timeout");
});

test("a red base is cached and marked needs-human, never blamed on the repair", async (t) => {
  const f = fixture(t, fixed, "console.error('fixture red base'); process.exitCode=2;\n");
  const ctx = await f.prepare();
  for (const id of ["fixture-a", "fixture-b"]) {
    await assert.rejects(validateStep(f.deps).run({ ...ctx, task: { ...ctx.task, id } }), (error) => {
      assert.ok(error instanceof ValidationFailure);
      assert.equal(error.output.verdict, "needs-human");
      assert.equal(error.output.findingKey, finding.key);
      assert.match(error.message, /already fail on the base/);
      assert.match(error.output.tail, /fixture red base/);
      return true;
    });
  }
  assert.equal(f.kernel.ledger.all().length, 1);
  assert.equal(f.kernel.ledger.all()[0]?.output?.passed, false);
});

test("configured script uses literal arguments, clean environment, install only if missing and durable base reuse", async (t) => {
  const f = fixture(t);
  const ctx = await f.prepare();
  fs.mkdirSync(path.join(f.cwd, "node_modules"));
  const calls: string[] = [];
  const deps = { ...f.deps, env: { NS_TEST_COMMAND: "npm run test:ci -- --serial" } };
  const runner: NonNullable<ValidationDeps["runner"]> = async (name, args, options) => {
    calls.push([options.cwd === f.cwd ? "fix" : "base", name, ...args].join(" "));
    assert.equal(options.timeout, 600_000);
    assert.equal(options.shell, false);
    assert.equal(options.env.npm_config_ignore_scripts, "true");
    for (const key of ["NODE_OPTIONS", "GITHUB_TOKEN", "SONAR_TOKEN", "TIRION_HOME"]) assert.equal(options.env[key], undefined);
    return { stdout: "fixture" };
  };
  for (const id of ["first", "second"]) {
    const result = await validateStep({ ...deps, runner }).run({ ...ctx, task: { ...ctx.task, id } });
    assert.equal(result.passed, true);
  }
  assert.deepEqual(calls, ["base npm ci --ignore-scripts", "base npm run test:ci -- --serial",
    "fix npm run test:ci -- --serial", "fix npm run test:ci -- --serial"]);
});

test("no test script fails closed before install; malformed manifests never leak JSON excerpts", async (t) => {
  for (const manifest of [{ scripts: { start: "node index.js" } }, "{fixture-invalid"]) {
    const f = fixture(t, fixed, green, manifest);
    let calls = 0;
    const step = validateStep({ ...f.deps, runner: async () => { calls++; return { stdout: "" }; } });
    await assert.rejects(step.run(await f.prepare()), (error) => {
      assert.ok(error instanceof NonRetryableError);
      assert.match(error.message, /no test command|Invalid or unsafe/);
      if (typeof manifest !== "string") assert.equal(error.output?.passed, false);
      return true;
    });
    assert.equal(calls, 0);
  }
});

test("invalid timeouts, untrusted overrides and mismatched repair evidence cannot start a command", async (t) => {
  const f = fixture(t);
  for (const value of ["0", "-1", "1.5", "NaN", "7200001"]) {
    assert.throws(() => validateStep({ ...f.deps, env: { NS_TEST_TIMEOUT_MS: value } }), /NS_TEST_TIMEOUT_MS/);
  }
  const ctx = await f.prepare();
  for (const value of ["sh -c fixture", "npm test; exit", "npm test\nother", "npm test --if-present", "npm run --prefix ..",
    "npm ci", "git push origin nightsentinel/fix-1", "tirion --prompt fixture", "taskkill /pid 2 /T /F"]) {
    await assert.rejects(validateStep({ ...f.deps, env: { NS_TEST_COMMAND: value } }).run(ctx), /allowlist/);
  }
  assert.throws(() => assertAllowedCommand("taskkill", ["/pid", "2", "/T", "/F"]), /allowlist/);
  const step = validateStep(f.deps);
  await assert.rejects(step.run({ ...ctx, previous: {} }), /matching committed repair/);
  await assert.rejects(step.run({ ...ctx, previous: { repair: { ...ctx.previous.repair, commit: f.parent } } }), /commit mismatch/);
  fs.symlinkSync(f.deps.targetRepo, path.join(f.cwd, "node_modules"), "junction");
  await assert.rejects(step.run(ctx), /symbolic link|unexpected validation worktree changes/);
});

test("install failure stops testing and is not cached as a failing base suite", async (t) => {
  const f = fixture(t);
  const calls: string[] = [];
  const step = validateStep({ ...f.deps, runner: async (_name, args) => {
    calls.push(args.join(" "));
    return { code: 1, stdout: "", stderr: "fixture install failed" };
  } });
  await assert.rejects(step.run(await f.prepare()), (error) => {
    assert.ok(error instanceof ValidationFailure);
    assert.match(error.output.tail, /fixture install failed/);
    return true;
  });
  assert.deepEqual(calls, ["ci --ignore-scripts"]);
  assert.deepEqual(f.kernel.ledger.all(), []);
});

test("validation bounds injected hangs, honors cancellation and never exposes runner exceptions or clipped secrets", async () => {
  const controller = new AbortController();
  const run = (runner: NonNullable<ValidationDeps["runner"]>) =>
    runValidationCommand(process.cwd(), ["test"], 50, controller.signal, runner);
  const oversized = await run(async () => ({ stdout: `${"x".repeat(70_000)}fixture-fragment\nfixture end\n` }));
  assert.equal(oversized.tail.trim(), "fixture end");
  const failure = await run(async () => { throw new Error("private fixture details"); });
  assert.equal(failure.passed, false);
  assert.equal(failure.exitCode, null);
  assert.doesNotMatch(JSON.stringify(failure), /private fixture/);
  const timeout = await run(() => new Promise(() => {}));
  assert.equal(timeout.passed, false);
  assert.match(timeout.reason!, /timed out/i);
  const cancelled = await run(async () => { controller.abort(); return { stdout: "" }; });
  assert.equal(cancelled.passed, false);
  assert.match(cancelled.reason!, /cancelled/);
  await assert.rejects(run(async () => ({ stdout: "" })), { name: "AbortError" });
});
