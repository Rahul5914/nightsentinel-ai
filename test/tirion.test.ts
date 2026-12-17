import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import type { CommandRunner } from "../src/integrations/command.ts";
import { ProviderDisconnected, runTirion } from "../src/integrations/tirion.ts";
import { NonRetryableError } from "../src/kernel/pipeline.ts";

// All subprocesses are injected. Neither a provider nor an installed Tirion is needed here.
const options = { cwd: path.resolve("fixture worktree"), timeoutSec: 9, prompt: "Repair fixture", env: {} };
const done = { final_text: "Fixture response", outcome: { status: "completed" }, session_id: "sess_fixture" };
const reply = (body: unknown): CommandRunner => async () => ({ stdout: JSON.stringify(body) });

test("Tirion receives one literal prompt, a bounded workspace invocation and no inherited credentials", async () => {
  const env = {
    Path: "fixture-path", HOME: "fixture-home", GITHUB_TOKEN: randomUUID(), SONAR_TOKEN: randomUUID(),
    DB_PASSWORD: randomUUID(), OPENAI_API_KEY: randomUUID(), ANTHROPIC_API_KEY: randomUUID(),
    GIT_DIR: "other-repo", NODE_OPTIONS: "unwanted", OTHER: "unknown",
  };
  const prompt = `Repair fixture; & | $()\n${env.SONAR_TOKEN} ${env.GITHUB_TOKEN} ${env.DB_PASSWORD}`;
  const signal = new AbortController().signal;
  const result = await runTirion({ ...options, env, prompt, signal, runner: async (name, args, child) => {
    assert.equal(name, "tirion");
    assert.deepEqual(args.slice(0, 10), [
      "--prompt", "Repair fixture; & | $()\n[REDACTED] [REDACTED] [REDACTED]", "--cd", options.cwd,
      "--format", "result-json", "--timeout", "9", "--prompt-permission-mode", "fail-on-ask",
    ]);
    assert.equal(args[args.indexOf("--access") + 1], "workspace");
    assert.equal(args[args.indexOf("--shell-sandbox") + 1], "required");
    assert.ok(args.includes("--max-model-requests") && args.includes("--no-subagents") && args.includes("--ephemeral"));
    assert.ok(!args.includes("--allow-network"));
    assert.deepEqual(args.flatMap((arg, i) => arg === "--allow-tool" ? [args[i + 1]] : []),
      ["read_slice", "grep", "glob", "definition_search", "apply_patch", "write_file"]);
    assert.equal(child.cwd, options.cwd);
    assert.equal(child.shell, false);
    assert.equal(child.timeout, 11_000);
    assert.equal(child.killSignal, "SIGKILL");
    assert.equal(child.signal, signal);
    assert.equal(child.maxBuffer, 1_048_576);
    assert.deepEqual(child.env, { PATH: env.Path, HOME: env.HOME });
    return { stdout: JSON.stringify({ ...done, final_text: env.SONAR_TOKEN, exit_code: 0, exit_classification: "success",
      usage: { turn: { input_tokens: 1 }, session: { input_tokens: 105, output_tokens: 32, estimated_usd_micros: 2500 } },
    }) };
  } });
  assert.deepEqual(result, { finalText: "[REDACTED]", sessionId: "sess_fixture", outcome: "completed",
    usage: { tokensIn: 105, tokensOut: 32, costUsd: 0.0025 } });
});

test("only explicit opt-ins add network consent and a single provider key, never in argv", async () => {
  const env = { OPENAI_API_KEY: randomUUID(), ANTHROPIC_API_KEY: randomUUID(), GITHUB_TOKEN: randomUUID() };
  const result = await runTirion({ ...options, env, providerKeyEnv: "OPENAI_API_KEY", allowNetwork: true,
    prompt: `Fixture ${env.OPENAI_API_KEY}`, runner: async (_name, args, child) => {
      assert.deepEqual(child.env, { OPENAI_API_KEY: env.OPENAI_API_KEY });
      assert.ok(args.includes("--allow-network"));
      assert.ok(!args.join(" ").includes(env.OPENAI_API_KEY));
      return { stdout: JSON.stringify({ ...done, outcome: "done", usage: { session_incomplete: { reason: "fixture" } } }) };
    } });
  assert.deepEqual(result, { finalText: done.final_text, sessionId: done.session_id, outcome: "done" });
});

test("exit codes and execFile rejections are classified without copying stderr, arguments or partial results", async () => {
  const marker = randomUUID();
  for (const code of [1, 75, 143]) {
    for (const reject of [true, false]) {
      const runner = async () => {
        if (reject) throw Object.assign(new Error(marker), { code, stderr: marker });
        return { code, stdout: JSON.stringify(done), stderr: marker };
      };
      await assert.rejects(runTirion({ ...options, runner }), (error) => {
        if (code === 75) assert.ok(error instanceof ProviderDisconnected && error.retryable);
        else assert.ok(error instanceof NonRetryableError && !error.retryable);
        assert.match(error.message, new RegExp(String(code)));
        assert.ok(!error.message.includes(marker));
        return true;
      });
    }
  }
  await assert.rejects(runTirion({ ...options, runner: async () => { throw { killed: true }; } }), /timed out/);
});

test("malformed or unsuccessful result-json never authorizes a commit", async () => {
  await assert.rejects(runTirion({ ...options, runner: async () => ({ stdout: "not JSON" }) }), NonRetryableError);
  for (const result of [null, [], {}, { ...done, final_text: 2 }, { ...done, outcome: { status: "incomplete" } },
    { ...done, exit_code: 1 }, { ...done, exit_classification: "failure" }, { ...done, session_id: "unsafe\nid" },
    { ...done, usage: "bad" }, { ...done, usage: { session: [] } }, { ...done, usage: { input_tokens: -1 } },
    { ...done, usage: { output_tokens: 0.5 } }, { ...done, usage: { estimated_usd_micros: "bad" } },
    { ...done, usage: { cost_usd: -1 } }]) {
    await assert.rejects(runTirion({ ...options, runner: reply(result) }), NonRetryableError);
  }
});

test("bad bounds, CLI escape forms and cancellation prevent execution", async () => {
  let calls = 0;
  const runner = async () => { calls++; return { stdout: JSON.stringify(done) }; };
  for (const timeoutSec of [0, -1, 0.5, NaN, Infinity, 7201]) {
    await assert.rejects(runTirion({ ...options, timeoutSec, runner }), /timeout/);
  }
  for (const prompt of ["", "-", " @file", "\n!command", "!!command", "/help", "null\0", "a".repeat(16_001)]) {
    await assert.rejects(runTirion({ ...options, prompt, runner }), /Unsafe/);
  }
  await assert.rejects(runTirion({ ...options, signal: AbortSignal.abort(), runner }), { name: "AbortError" });
  assert.equal(calls, 0);
  const controller = new AbortController();
  await assert.rejects(runTirion({ ...options, signal: controller.signal, runner: async () => {
    controller.abort();
    return { stdout: JSON.stringify(done) };
  } }), { name: "AbortError" });
});
