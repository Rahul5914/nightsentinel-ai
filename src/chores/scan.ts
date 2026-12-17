import fs from "node:fs";
import path from "node:path";
import type { WorkQueue } from "@future-agi/omega-core/harness-os-process-queue";
import { findingsFromNpmAudit, findingsFromSecretScan, findingsFromSonarIssues, taskKeyFor } from "../agents/findings.ts";
import { monitoredTip } from "../agents/monitor.ts";
import { scanTree } from "../agents/repair-worktree.ts";
import { triage } from "../agents/triage.ts";
import { triageReview } from "../agents/triage-review.ts";
import type { Config } from "../config.ts";
import type { Finding, TriageDecision } from "../contracts.ts";
import type { CommandRunner } from "../integrations/command.ts";
import type { GitHubClient } from "../integrations/github.ts";
import { remoteGit } from "../integrations/remote-git.ts";
import type { SonarClient } from "../integrations/sonar.ts";
import { npmAudit } from "../integrations/validation-command.ts";
import { NonRetryableError, type PipelineDef } from "../kernel/pipeline.ts";
import { retryBudget, writeJsonAtomic } from "../kernel/store.ts";
import { redactDeep } from "../redact.ts";
import { safePath } from "../security/guards.ts";

export interface ScanDeps {
  config: Config;
  repoId: string;
  queue: WorkQueue;
  github: GitHubClient;
  sonar: SonarClient;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  modelFetch?: typeof fetch;
}

export async function enqueueScan({ github, repoId, config, queue }: ScanDeps, signal?: AbortSignal) {
  const { branch, head } = await monitoredTip(github, signal);
  signal?.throwIfAborted();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) throw new Error("Invalid monitored commit");
  const idempotencyKey = `scan:${JSON.stringify([repoId, head])}`;
  const existing = queue.list().find((item) => item.idempotencyKey === idempotencyKey);
  if (existing) return { item: existing, deduped: true, head };
  return { ...queue.enqueue({ kind: "scan", idempotencyKey, payload: { head, branch, repoId }, maxAttempts: retryBudget(config.maxAttempts) }), head };
}

type HumanFinding = TriageDecision & { finding: Finding };

export function scanPipeline({ config, repoId, queue, sonar, runner, env = process.env, modelFetch }: ScanDeps): PipelineDef {
  const { targetRepo, dataDir } = config;
  const tree = (head: unknown, signal: AbortSignal) => scanTree(targetRepo, dataDir, String(head), signal);
  return { kind: "scan", steps: [
    { id: "fetch", agent: "monitor", async run({ task, signal }) {
      const { head, branch } = task.payload;
      if (task.payload.repoId !== repoId || typeof head !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)
          || typeof branch !== "string" || !branch.trim()) throw new NonRetryableError("Invalid scan target");
      await remoteGit(targetRepo, repoId, "fetch", head, signal, runner);
      await tree(head, signal);
      return { head, branch };
    } },
    { id: "sonar_issues", agent: "security", async run({ previous }) {
      const issues = await sonar.searchIssues({ branch: String(previous.fetch!.branch), statuses: ["OPEN", "CONFIRMED", "REOPENED"] });
      return { findings: redactDeep(findingsFromSonarIssues(issues)) };
    } },
    { id: "dependency_audit", agent: "security", async run({ previous, signal }) {
      const { cwd, files } = await tree(previous.fetch!.head, signal);
      if (!files.includes("package-lock.json") && !files.includes("npm-shrinkwrap.json")) {
        return { findings: [], skipped: "No npm lockfile" };
      }
      return { findings: redactDeep(findingsFromNpmAudit(await npmAudit(cwd, signal, runner))) };
    } },
    { id: "secret_scan", agent: "security", async run({ previous, signal }) {
      const { cwd, files } = await tree(previous.fetch!.head, signal);
      const findings: Finding[] = [];
      for (const file of files) {
        signal.throwIfAborted();
        const text = await fs.promises.readFile(safePath(cwd, file), { encoding: "utf8", signal });
        if (!text.includes("\0")) findings.push(...findingsFromSecretScan([{ path: file, text }]));
      }
      return { findings: redactDeep(findings) };
    } },
    { id: "triage", agent: "triage", async run({ previous }) {
      const all = ["sonar_issues", "dependency_audit", "secret_scan"].flatMap((id) => previous[id]!.findings as Finding[]);
      const findings = [...new Map(all.map((finding) => [finding.key, finding])).values()];
      return { findings, decisions: triage(findings) };
    } },
    triageReview(env, modelFetch),
    { id: "enqueue", agent: "triage", async run({ previous, task }) {
      if (task.payload.repoId !== repoId) throw new NonRetryableError("Scan target has changed");
      const file = path.join(dataDir, "findings.json");
      const saved: HumanFinding[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
      const human = new Map(saved.map((row) => [row.findingKey, row]));
      const findings = new Map((previous.triage!.findings as Finding[]).map((finding) => [finding.key, finding]));
      const existing = new Set(queue.list().map((item) => item.idempotencyKey));
      const queued: string[] = [];
      for (const decision of previous.triage_review!.decisions as TriageDecision[]) {
        const finding = findings.get(decision.findingKey)!;
        if (decision.verdict === "needs-human") human.set(finding.key, { finding, ...decision });
        if (decision.verdict !== "auto-fix") continue;
        const idempotencyKey = taskKeyFor(repoId, finding);
        // Omega releases keys for terminal failures. Don't resurrect a red gate on a later scan.
        if (existing.has(idempotencyKey)) continue;
        const result = queue.enqueue({ kind: "repair", idempotencyKey, maxAttempts: retryBudget(config.maxAttempts),
          payload: { repoId, head: String(previous.fetch!.head), finding: { ...finding } } });
        if (!result.deduped) queued.push(finding.key);
      }
      writeJsonAtomic(file, [...human.values()]);
      return { queued, needsHuman: human.size };
    } },
  ] };
}
