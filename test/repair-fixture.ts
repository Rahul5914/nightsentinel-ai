import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { git } from "../src/chores/probe.ts";
import { repairPipeline } from "../src/chores/repair.ts";
import { scanPipeline } from "../src/chores/scan.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { childEnvironment, runCommand, type CommandRunner } from "../src/integrations/command.ts";
import { createGitHubClient } from "../src/integrations/github.ts";
import { createSonarClient } from "../src/integrations/sonar.ts";
import { retryBudget, writeJsonAtomic } from "../src/kernel/store.ts";
import { runWorker } from "../src/kernel/worker.ts";
import { tempRepo, testKernel } from "./helpers.ts";

export const issue = { key: "fixture", component: "project:index.js", rule: "js:fixture", severity: "MAJOR", type: "BUG", message: "Fixture bug" };
export const finding = { key: "sonar:fixture", file: "index.js", rule: issue.rule, severity: "medium", kind: "bug", source: "sonar", message: issue.message };

export async function fixtureRepo() {
  const cwd = tempRepo();
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ scripts: { test: "node index.js" } }));
  fs.writeFileSync(path.join(cwd, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {} } }));
  fs.writeFileSync(path.join(cwd, "fixture.txt"), `ghp_${"x".repeat(30)}\n`);
  const env = { ...childEnvironment(process.env), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@localhost",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@localhost" };
  for (const args of [["add", "-A"], ["commit", "-m", "fixture package"]]) {
    if ((await runCommand("git", args, { cwd, env, timeout: 10_000 })).code) throw new Error("Fixture setup failed");
  }
  return cwd;
}

/** Real Omega, Git and worktrees. Every remote effect is a fixture in the temporary data directory. */
export async function fixture(config: Config) {
  const kernel = testKernel(config);
  const head = await git(config.targetRepo, ["rev-parse", "HEAD"]);
  const repoId = "fixture/repository";
  const state = {
    issues: [issue], gates: ["OK"], calls: [] as string[], comments: [] as { body: string }[],
    failTests: false, losePost: false, losePush: false, ready: false, forbidden: false, body: "", audit: {},
  };
  const pushed = path.join(config.dataDir, "fixture-push.json");
  const draft = path.join(config.dataDir, "fixture-draft.json");
  const runner: CommandRunner = async (name, args, { cwd }) => {
    state.calls.push(name === "tirion" ? name : `${name} ${args.join(" ")}`);
    if (name === "git" && args[0] === "remote") return { stdout: `git@github.com:${repoId}.git\n` };
    if (name === "git" && args[0] === "push") {
      writeJsonAtomic(pushed, { branch: args[2], sha: await git(cwd, ["rev-parse", String(args[2])]) });
      if (state.losePush) return { code: 1, stdout: "" };
    }
    if (name === "tirion") {
      fs.writeFileSync(path.join(cwd, "index.js"), "// fixture fix\n");
      return { stdout: JSON.stringify({ outcome: "completed", final_text: "fixture" }) };
    }
    if (args[0] === "audit") return { code: 1, stdout: JSON.stringify({ vulnerabilities: state.audit }) };
    if (args[0] === "test" && state.failTests && cwd.includes("worktrees")) return { code: 1, stdout: "fixture failure" };
    return { stdout: "fixture" };
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const route = decodeURIComponent(url.pathname).replace(`/repos/${repoId}`, "");
    state.calls.push(`${request.method} ${route}`);
    if (route === "") return Response.json({ default_branch: "main" });
    if (route === "/commits/main") return Response.json({ sha: head });
    if (route.startsWith("/commits/")) return fs.existsSync(pushed) ? new Response(fs.readFileSync(pushed, "utf8")) : new Response(null, { status: 422 });
    if (route === "/api/issues/search") return Response.json({ issues: state.issues });
    if (route === "/api/qualitygates/project_status") {
      if (!url.searchParams.get("branch")?.startsWith("nightsentinel/fix-")) throw new Error("Wrong gate");
      await sleep(config.stepDelayMs);
      const status = state.gates.length > 1 ? state.gates.shift() : state.gates[0];
      if (status === "offline") throw new Error("Fixture crash after push");
      if (status === "missing") return new Response(null, { status: 404 });
      return Response.json({ projectStatus: { status } });
    }
    if (route === "/pulls" && request.method === "GET") {
      return Response.json(fs.existsSync(draft) ? [{ ...JSON.parse(fs.readFileSync(draft, "utf8")), draft: !state.ready }] : []);
    }
    if (route === "/pulls") {
      const body = await request.json() as { draft: boolean; body: string; base: string; head: string };
      if (!body.draft || body.base !== "main" || !body.head.startsWith("nightsentinel/fix-")) throw new Error("Unsafe draft");
      state.body = body.body;
      const pull = { number: 7, draft: true, node_id: "fixture", html_url: "https://fixture.invalid/pull/7" };
      writeJsonAtomic(draft, pull);
      if (state.losePost) throw new Error("Fixture connection lost after POST");
      return Response.json(pull);
    }
    if (route === "/graphql") {
      if (state.forbidden) return new Response(null, { status: 403 });
      if (!(await request.text()).includes("markPullRequestReadyForReview")) throw new Error("Unexpected mutation");
      state.ready = true;
      return Response.json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
    }
    if (route === "/issues/7/comments") {
      if (request.method === "POST") state.comments.push(await request.json() as { body: string });
      return Response.json(state.comments);
    }
    throw new Error("Unexpected fixture request");
  };
  const github = createGitHubClient({ token: randomUUID(), owner: "fixture", repo: "repository", fetch });
  const sonar = createSonarClient({ token: randomUUID(), projectKey: "fixture", fetch });
  const deps = { ...kernel, repoId, github, sonar, runner, gateIntervalMs: 1, env: {} };
  const pipelines = [scanPipeline(deps), repairPipeline(deps)];
  const run = () => runWorker({ ...kernel, pipelines, idleExit: true });
  const enqueue = () => kernel.queue.enqueue({ kind: "repair", payload: { head, finding, repoId },
    idempotencyKey: "fixture-repair", maxAttempts: retryBudget(config.maxAttempts) });
  return { ...deps, state, fetch, head, pipelines, run, enqueue };
}

if (import.meta.main) {
  const f = await fixture(loadConfig());
  if (process.argv[2] === "enqueue") f.enqueue();
  else if ((await f.run()).tasksSucceeded !== 1) process.exitCode = 1;
  f.queue.close?.();
}
