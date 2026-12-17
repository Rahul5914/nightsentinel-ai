import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { qualityGateStep } from "../src/agents/quality.ts";
import { sonarGateCommand } from "../src/cli.ts";
import { createSonarClient } from "../src/integrations/sonar.ts";
import { runPipeline } from "../src/kernel/pipeline.ts";
import { testKernel } from "./helpers.ts";

// Synthetic fixtures only. No environment variables or real SonarQube requests.
const options = { token: randomUUID(), projectKey: "fixture:project" };
const branch = "nightsentinel/fix-a&b";
const ok = { projectStatus: { status: "OK" } };
const red = { projectStatus: { status: "ERROR", conditions: [
  { status: "OK", metricKey: "bugs" },
  { status: "ERROR", metricKey: "coverage", actualValue: "65.1", errorThreshold: "80" },
  { status: "ERROR", metricKey: "new_violations", actualValue: 2, errorThreshold: 0 },
] } };

function fixture(...bodies: unknown[]) {
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(new Request(url, init));
    const body = bodies.shift();
    return body instanceof Response ? body : Response.json(body);
  };
  return { requests, fetch };
}

test("OK gate: authenticated GET for the default branch, without the token in the URL", async () => {
  const { requests, fetch } = fixture(ok);
  const gate = await createSonarClient({ ...options, fetch }).getQualityGate();
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://sonarcloud.io/api/qualitygates/project_status?projectKey=fixture%3Aproject");
  assert.equal(request.headers.get("authorization"), `Bearer ${options.token}`);
  assert.equal(request.redirect, "error");
  assert.equal(new Date(gate.checkedAt).toISOString(), gate.checkedAt);
  assert.deepEqual(gate, { projectKey: options.projectKey, status: "OK", failedConditions: [], checkedAt: gate.checkedAt });
});

test("ERROR gate: encode the branch and keep only failed conditions", async () => {
  const { requests, fetch } = fixture(red);
  const gate = await createSonarClient({ ...options, fetch }).getQualityGate(branch);
  assert.equal(new URL(requests[0]!.url).searchParams.get("branch"), branch);
  assert.equal(gate.branch, branch);
  assert.equal(gate.status, "ERROR");
  assert.deepEqual(gate.failedConditions, [
    { metric: "coverage", actual: "65.1", threshold: "80" },
    { metric: "new_violations", actual: "2", threshold: "0" },
  ]);
});

test("issue pages preserve filters, order and raw issues and stop at the reported total", async () => {
  const page = Array.from({ length: 100 }, (_, key) => ({ key }));
  const { requests, fetch } = fixture({ issues: page, paging: { total: 101 } }, { issues: [{ key: 100 }], paging: { total: 101 } });
  const client = createSonarClient({ ...options, organization: "test-org", fetch });
  assert.deepEqual(await client.searchIssues({ branch, statuses: ["OPEN", "CONFIRMED"] }), [...page, { key: 100 }]);
  assert.equal(requests.length, 2);
  for (const [index, request] of requests.entries()) {
    const url = new URL(request.url);
    assert.equal(url.pathname, "/api/issues/search");
    assert.equal(request.headers.get("authorization"), `Bearer ${options.token}`);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      componentKeys: options.projectKey, branch, organization: "test-org", statuses: "OPEN,CONFIRMED", p: String(index + 1), ps: "100",
    });
  }
});

test("issue search caps at 500 and handles short or empty pages without filters", async () => {
  const full = { issues: Array.from({ length: 100 }, (_, key) => ({ key })), paging: { total: 900 } };
  const { requests, fetch } = fixture(full, full, full, full, full, { issues: [1] }, { issues: [] });
  const client = createSonarClient({ ...options, fetch });
  assert.equal((await client.searchIssues()).length, 500);
  assert.equal(requests.length, 5);
  assert.deepEqual(Object.fromEntries(new URL(requests[0]!.url).searchParams), {
    componentKeys: options.projectKey, p: "1", ps: "100",
  });
  assert.deepEqual(await client.searchIssues(), [1]);
  assert.deepEqual(await client.searchIssues(), []);
});

test("429 then 503 then success uses a new timeout for every attempt", async () => {
  const signals: unknown[] = [];
  const client = createSonarClient({ ...options, fetch: async (_url, init) => {
    signals.push(init?.signal);
    if (signals.length === 1) return new Response(null, { status: 429 });
    if (signals.length === 2) return new Response(null, { status: 503 });
    return Response.json(ok);
  } });
  assert.equal((await client.getQualityGate()).status, "OK");
  assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  assert.equal(new Set(signals).size, 3);
});

test("retry limit counts retries after the first attempt; 401 and other 4xx never retry", async () => {
  for (const [status, retries, attempts] of [[401, 3, 1], [403, 3, 1], [500, 1, 2], [429, 0, 1]] as const) {
    const { fetch, requests } = fixture(...Array.from({ length: attempts }, () => new Response(options.token, { status })));
    const client = createSonarClient({ ...options, fetch, retries });
    await assert.rejects(client.searchIssues(), (error: Error) => {
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      return !String(error.stack).includes(options.token);
    });
    assert.equal(requests.length, attempts);
  }
});

test("the request timeout actually aborts fetch", async () => {
  const client = createSonarClient({ ...options, timeoutMs: 10, fetch: async (_url, init) => {
    await sleep(1_000, undefined, { signal: init?.signal ?? undefined });
    return Response.json(ok);
  } });
  await assert.rejects(client.getQualityGate(), /timed out/);
});

test("transport exceptions, invalid JSON, status and malformed response data cannot leak the token", async () => {
  const { fetch } = fixture(new Response(options.token), null, {}, { projectStatus: { status: options.token } },
    { projectStatus: { status: "OK", conditions: {} } }, { issues: options.token });
  const client = createSonarClient({ ...options, fetch });
  const throwing = createSonarClient({ ...options, fetch: async () => { throw new Error(options.token); } });
  function safe(error: Error) {
    assert.match(error.message, /SonarQube/);
    assert.equal(error.cause, undefined);
    return !String(error.stack).includes(options.token);
  }
  await assert.rejects(throwing.getQualityGate(), safe);
  for (let i = 0; i < 5; i++) await assert.rejects(client.getQualityGate(), safe);
  await assert.rejects(client.searchIssues(), safe);
  assert.throws(() => createSonarClient({ ...options, hostUrl: `invalid ${options.token}` }), safe);
  assert.throws(() => createSonarClient({ ...options, retries: -1 }), /retry count/);
  assert.throws(() => createSonarClient({ ...options, timeoutMs: 0 }), /timeout/);
});

test("quality step stops the pipeline on red, then records the gate on a successful retry of that branch", async () => {
  const kernel = testKernel();
  const { fetch, requests } = fixture(red, ok);
  const step = qualityGateStep(createSonarClient({ ...options, fetch }));
  assert.equal(step.agent, "quality");
  let proposals = 0;
  const pipeline = { kind: "repair", steps: [
    { id: "repair", agent: "repair", run: async () => ({ branch }) },
    step,
    { id: "propose", agent: "repair", run: async () => ({ number: ++proposals }) },
  ] };
  const task = { id: "fixture", kind: pipeline.kind, idempotencyKey: "fixture", payload: {} };
  const deps = { ...kernel, defaultStepTimeoutMs: 5_000 };
  const first = await runPipeline(pipeline, task, deps);
  assert.equal(first.status, "failed");
  assert.match(first.error ?? "", /quality gate: ERROR/);
  assert.equal(proposals, 0);
  const next = await runPipeline(pipeline, task, deps);
  assert.equal(next.status, "succeeded");
  assert.equal(proposals, 1);
  assert.equal(kernel.ledger.outputs(task.id).quality_gate?.status, "OK");
  assert.deepEqual(requests.map((request) => new URL(request.url).searchParams.get("branch")), [branch, branch]);
  kernel.queue.close?.();
});

test("quality step returns NONE and refuses a malformed branch instead of checking the default", async () => {
  const { fetch, requests } = fixture({ projectStatus: { status: "NONE" } });
  const step = qualityGateStep(createSonarClient({ ...options, fetch }));
  const kernel = testKernel();
  const task = { id: "fixture", kind: "repair", idempotencyKey: "fixture", payload: {} };
  const ctx = { task, previous: {}, log: kernel.log, signal: new AbortController().signal };
  await assert.rejects(step.run({ ...ctx, previous: { push_branch: { branch: " " } } }), /Invalid branch/);
  assert.equal((await step.run(ctx)).status, "NONE");
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0]!.url).searchParams.has("branch"), false);
  kernel.queue.close?.();
});

test("gate command prints redacted JSON and only succeeds for OK", async (t) => {
  const env = { SONAR_TOKEN: options.token, SONAR_PROJECT_KEY: options.projectKey, SONAR_HOST_URL: "https://fixture.invalid" };
  const echoed = { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: options.token }] } };
  const { fetch, requests } = fixture(ok, echoed, { projectStatus: { status: "NONE" } });
  const output: string[] = [];
  t.mock.method(console, "log", (line: string) => output.push(line));
  assert.equal(await sonarGateCommand(env, fetch), 0);
  assert.equal(await sonarGateCommand(env, fetch), 1);
  assert.equal(await sonarGateCommand(env, fetch), 1);
  assert.deepEqual(output.map((line) => JSON.parse(line).status), ["OK", "ERROR", "NONE"]);
  assert.ok(!output.join("").includes(options.token));
  assert.equal(new URL(requests[0]!.url).hostname, "fixture.invalid");
});

test("gate command identifies each missing setting without attempting a request", async () => {
  const { fetch, requests } = fixture();
  await assert.rejects(sonarGateCommand({}, fetch), /Missing SONAR_TOKEN and SONAR_PROJECT_KEY/);
  await assert.rejects(sonarGateCommand({ SONAR_TOKEN: options.token }, fetch), /Missing SONAR_PROJECT_KEY/);
  await assert.rejects(sonarGateCommand({ SONAR_PROJECT_KEY: options.projectKey, SONAR_TOKEN: " " }, fetch), /Missing SONAR_TOKEN\./);
  assert.equal(requests.length, 0);
});
