import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { detectChanges } from "../src/agents/monitor.ts";
import { createGitHubClient } from "../src/integrations/github.ts";

// Synthetic fixtures only. Every client uses a fake fetch and a generated placeholder token.
const options = { token: randomUUID(), owner: "fixture-owner", repo: "fixture-repo" };
const root = `https://api.github.com/repos/${options.owner}/${options.repo}`;
const branch = "nightsentinel/fix-a&b+1";
const input = { branch, base: "trunk", title: "Fixture fix", body: "Fixture test results" };
const pull = { number: 42, html_url: "https://fixture.invalid/pull/42", draft: true, title: input.title };
const repo = { default_branch: input.base };

function fixture(...responses: unknown[]) {
  const requests: Request[] = [];
  const waits: number[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push(new Request(url, init));
    const next = responses.shift();
    return next instanceof Response ? next : Response.json(next);
  };
  const client = createGitHubClient({ ...options, fetch, sleep: async (ms) => { waits.push(ms); } });
  return { client, requests, waits, fetch };
}

test("monitor compares the actual default branch tip and treats the first observation as new", async () => {
  const metadata = { default_branch: branch };
  const commit = { sha: "fixture-sha" };
  const { client, requests } = fixture(metadata, commit, metadata, commit, metadata, commit);
  assert.equal(await detectChanges(client, undefined), true);
  assert.equal(await detectChanges(client, commit.sha), false);
  assert.equal(await detectChanges(client, "older-fixture-sha"), true);
  assert.equal(requests.length, 6);
  for (const [index, request] of requests.entries()) {
    assert.equal(request.method, "GET");
    assert.equal(request.url, index % 2 === 0 ? root : `${root}/commits/${encodeURIComponent(branch)}`);
    assert.equal(request.headers.get("authorization"), `Bearer ${options.token}`);
    assert.equal(request.redirect, "error");
  }
});

test("draft creation searches by owner and head every time and only posts once", async () => {
  const { client, requests } = fixture([], Response.json(pull, { status: 201 }), [pull]);
  assert.deepEqual(await client.openDraftPullRequest(input), pull);
  assert.deepEqual(await client.openDraftPullRequest({ ...input, title: "Changed fixture title" }), pull);
  assert.deepEqual(requests.map((r) => r.method), ["GET", "POST", "GET"]);
  for (const request of [requests[0]!, requests[2]!]) {
    const url = new URL(request.url);
    assert.equal(url.origin + url.pathname, `${root}/pulls`);
    assert.deepEqual(Object.fromEntries(url.searchParams), { state: "open", head: `${options.owner}:${branch}` });
  }
  const post = requests[1]!;
  assert.equal(post.url, `${root}/pulls`);
  assert.equal(post.headers.get("authorization"), `Bearer ${options.token}`);
  assert.equal(post.headers.get("content-type"), "application/json");
  assert.deepEqual(await post.json(), { head: branch, base: input.base, title: input.title, body: input.body, draft: true });
});

test("a non-draft open PR is returned unchanged, even after an ambiguous POST failure", async () => {
  const existing = { ...pull, draft: false, title: "Existing fixture" };
  const { client, requests, waits } = fixture([existing], [], new Response(null, { status: 502 }), [existing]);
  assert.deepEqual(await client.openDraftPullRequest(input), existing);
  assert.deepEqual(await client.openDraftPullRequest(input), existing);
  assert.deepEqual(requests.map((r) => r.method), ["GET", "GET", "POST", "GET"]);
  assert.deepEqual(waits, [100]);
});

test("comments use the issue endpoint and an exact match on a later page prevents a duplicate", async () => {
  const comment = { body: "Fixture approval" };
  const firstPage = Array.from({ length: 100 }, () => ({ body: "Other fixture" }));
  const { client, requests } = fixture([], comment, firstPage, [comment]);
  await client.commentOnPullRequest(42, comment.body);
  await client.commentOnPullRequest(42, comment.body);
  assert.deepEqual(requests.map((r) => r.method), ["GET", "POST", "GET", "GET"]);
  const path = `${root}/issues/42/comments`;
  assert.equal(requests[1]!.url, path);
  assert.deepEqual(await requests[1]!.json(), comment);
  assert.equal(requests[3]!.url, `${path}?per_page=100&page=2`);
});

test("rate limits respect seconds, HTTP dates, epoch resets and the 15-minute ceiling without sleeping", async (t) => {
  const now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, "now", () => now);
  const limited = (headers: Record<string, string>) => new Response(null, { status: 429, headers });
  const { client, waits } = fixture(
    limited({ "Retry-After": "7", "x-ratelimit-remaining": "5", "x-ratelimit-reset": String(now / 1000 + 300) }),
    limited({ "x-ratelimit-reset": String(now / 1000 + 20) }),
    limited({ "Retry-After": "3600" }), repo,
    limited({ "Retry-After": new Date(now + 12_000).toUTCString() }),
    limited({ "x-ratelimit-reset": String(now / 1000 + 86400) }), repo,
  );
  assert.equal(await client.getDefaultBranch(), input.base);
  assert.equal(await client.getDefaultBranch(), input.base);
  assert.deepEqual(waits, [7_000, 20_000, 900_000, 12_000, 900_000]);
});

test("429 and server failures back off exponentially with a fresh signal and a default limit of three retries", async () => {
  const signals = new Set<AbortSignal>();
  const statuses = [429, 500, 503, 502];
  const waits: number[] = [];
  const client = createGitHubClient({ ...options, sleep: async (ms) => { waits.push(ms); }, fetch: async (_url, init) => {
    assert.ok(init?.signal instanceof AbortSignal);
    signals.add(init.signal);
    return new Response(null, { status: statuses.shift(), headers: { "Retry-After": "invalid" } });
  } });
  await assert.rejects(client.getDefaultBranch(), /HTTP 502/);
  assert.equal(signals.size, 4);
  assert.deepEqual(waits, [100, 200, 400]);
});

test("other 4xx and exhausted retries fail without echoing the status text, body or token", async () => {
  for (const status of [401, 403, 404, 422, 429, 500]) {
    const { fetch, requests } = fixture(new Response(options.token, { status, statusText: options.token }));
    const client = createGitHubClient({ ...options, fetch, retries: status >= 429 ? 0 : 3 });
    await assert.rejects(client.getDefaultBranch(), (error: Error) => {
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      return !String(error.stack).includes(options.token);
    });
    assert.equal(requests.length, 1);
  }
});

test("timeout aborts the request", async () => {
  const client = createGitHubClient({ ...options, timeoutMs: 10, fetch: async (_url, init) => {
    await sleep(1_000, undefined, { signal: init?.signal ?? undefined });
    return Response.json(repo);
  } });
  await assert.rejects(client.getDefaultBranch(), /timed out/);
});

test("transport, decoding and schema failures never expose credentials or trigger a blind write", async () => {
  const { client, requests } = fixture(new Response(options.token), null, { sha: 123 }, {}, [null], { body: options.token });
  const throwing = createGitHubClient({ ...options, fetch: async () => { throw new Error(options.token); } });
  function safe(error: Error) {
    assert.match(error.message, /GitHub/);
    assert.equal(error.cause, undefined);
    return !String(error.stack).includes(options.token);
  }
  await assert.rejects(throwing.getDefaultBranch(), safe);
  await assert.rejects(client.getDefaultBranch(), safe);
  await assert.rejects(detectChanges(client, null), safe);
  await assert.rejects(client.getLatestCommit(branch), safe);
  await assert.rejects(client.openDraftPullRequest(input), safe);
  await assert.rejects(client.openDraftPullRequest(input), safe);
  await assert.rejects(client.commentOnPullRequest(42, input.body), safe);
  assert.ok(requests.every((request) => request.method === "GET"));
});

test("rejects invalid settings and unsafe path components before fetching", async () => {
  const { client, fetch, requests } = fixture();
  assert.throws(() => createGitHubClient({ ...options, fetch, timeoutMs: 0 }), /timeout/);
  assert.throws(() => createGitHubClient({ ...options, fetch, retries: -1 }), /retry count/);
  assert.throws(() => createGitHubClient({ ...options, fetch, token: " " }), /token/);
  assert.throws(() => createGitHubClient({ ...options, fetch, repo: ".." }), /path segment/);
  await assert.rejects(client.getLatestCommit(".."), /path segment/);
  await assert.rejects(client.commentOnPullRequest(0, input.body), /number/);
  assert.equal(requests.length, 0);
});

test("only the five supported operations are public and the module has no merge endpoint", async () => {
  const { client } = fixture();
  assert.deepEqual(Object.keys(client).sort(), [
    "commentOnPullRequest", "findPullRequestByHead", "getDefaultBranch", "getLatestCommit", "openDraftPullRequest",
  ]);
  const source = await readFile(new URL("../src/integrations/github.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\/merge/i);
});
