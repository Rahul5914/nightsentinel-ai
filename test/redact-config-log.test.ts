import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../src/config.ts";
import { createLogger, readJsonLines } from "../src/log.ts";
import { envSecrets, redact, redactDeep } from "../src/redact.ts";
import { tempDir } from "./helpers.ts";

// Built at run time so no token-shaped literal sits in the repository.
const fakeGitHubToken = `ghp_${"a1B2".repeat(9)}`;
const fakeSonarToken = `sqp_${"0f".repeat(20)}`;

test("redact hides known token shapes", () => {
  const out = redact(`push with ${fakeGitHubToken} and scan with ${fakeSonarToken}`, []);
  assert.ok(!out.includes(fakeGitHubToken));
  assert.ok(!out.includes(fakeSonarToken));
  assert.equal(out, "push with [REDACTED] and scan with [REDACTED]");
});

test("redact hides bearer headers and key=value secrets but keeps the name", () => {
  assert.equal(redact("Authorization: Bearer abcdefghijklmnop1234", []), "Authorization: [REDACTED]");
  assert.equal(redact('password = "hunter2hunter2"', []), "password = [REDACTED]");
  assert.equal(redact("api_key: zzzzzzzzzz", []), "api_key: [REDACTED]");
});

test("redact leaves ordinary text alone", () => {
  const text = "commit e617e05d touched src/index.ts; token count 1200";
  assert.equal(redact(text, []), text);
});

test("envSecrets picks secret-looking variables and redact removes their values", () => {
  const env = { SONAR_TOKEN: "plainvalue-123456", HOME: "/home/someone", SHORT_KEY: "abc" };
  assert.deepEqual(envSecrets(env), ["plainvalue-123456"]);
  assert.equal(redact("failed with plainvalue-123456 in url", envSecrets(env)), "failed with [REDACTED] in url");
});

test("redactDeep walks objects and arrays", () => {
  const out = redactDeep({ a: [`x ${fakeGitHubToken}`], b: { c: 5, d: null } }, []);
  assert.deepEqual(out, { a: ["x [REDACTED]"], b: { c: 5, d: null } });
});

test("loadConfig applies defaults and resolves paths", () => {
  const cwd = tempDir();
  const config = loadConfig({}, cwd);
  assert.equal(config.dataDir, path.join(cwd, ".nightsentinel"));
  assert.equal(config.targetRepo, cwd);
  assert.equal(config.maxAttempts, 3);
  assert.equal(config.stepDelayMs, 0);
});

test("loadConfig rejects bad numbers and a missing repository", () => {
  const cwd = tempDir();
  assert.throws(() => loadConfig({ NS_MAX_ATTEMPTS: "0" }, cwd), ConfigError);
  assert.throws(() => loadConfig({ NS_STEP_TIMEOUT_MS: "soon" }, cwd), ConfigError);
  assert.throws(() => loadConfig({ NS_TARGET_REPO: "does-not-exist" }, cwd), ConfigError);
});

test("logger writes timestamped JSON lines and redacts them", () => {
  const dir = tempDir();
  const log = createLogger({ dir, console: false, now: () => new Date("2026-12-18T01:02:03.000Z") });
  log.log({ agent: "monitor", event: "x.y", msg: `leaked ${fakeGitHubToken}`, taskId: "t1", data: { note: fakeSonarToken } });
  assert.equal(path.basename(log.currentFile()), "run-2026-12-18.jsonl");
  const [row] = readJsonLines<Record<string, unknown>>(log.currentFile());
  assert.equal(row?.ts, "2026-12-18T01:02:03.000Z");
  assert.equal(row?.msg, "leaked [REDACTED]");
  assert.deepEqual(row?.data, { note: "[REDACTED]" });
  assert.equal(row?.taskId, "t1");
});

test("readJsonLines skips a line torn by a kill", () => {
  const file = path.join(tempDir(), "x.jsonl");
  fs.writeFileSync(file, '{"a":1}\n{"a":2}\n{"a":');
  assert.deepEqual(readJsonLines(file), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(readJsonLines(path.join(tempDir(), "missing.jsonl")), []);
});
