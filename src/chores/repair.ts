import { qualityGateStep } from "../agents/quality.ts";
import { repairSlug, repairStep } from "../agents/repair.ts";
import { validationTrees } from "../agents/repair-worktree.ts";
import { validateStep } from "../agents/validate.ts";
import type { Config } from "../config.ts";
import type { Finding } from "../contracts.ts";
import type { CommandRunner } from "../integrations/command.ts";
import { CommitNotFound, type GitHubClient } from "../integrations/github.ts";
import { remoteGit } from "../integrations/remote-git.ts";
import type { SonarClient } from "../integrations/sonar.ts";
import { NonRetryableError, type PipelineDef } from "../kernel/pipeline.ts";
import type { Ledger } from "../kernel/store.ts";
import { redact } from "../redact.ts";
import { saveProposal } from "./proposals.ts";

interface RepairDeps {
  config: Config;
  repoId: string;
  github: GitHubClient;
  sonar: SonarClient;
  ledger: Ledger;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  gateIntervalMs?: number;
}

export function repairPipeline({ config, repoId, github, sonar, ledger, runner, env, gateIntervalMs = 15_000 }: RepairDeps): PipelineDef {
  const { targetRepo, dataDir, stepTimeoutMs } = config;
  const repair = repairStep({ targetRepo, dataDir, runner, timeoutSec: Math.max(1, Math.floor(stepTimeoutMs / 1000) - 5) });
  return { kind: "repair", steps: [
    { ...repair, async run(ctx) {
      if (ctx.task.payload.repoId !== repoId) throw new NonRetryableError("Repair target has changed");
      const result = await repair.run(ctx);
      if (!result.changed) throw new NonRetryableError("Tirion made no changes");
      return result;
    } },
    validateStep({ targetRepo, dataDir, ledger, runner, env }),
    { id: "push_branch", agent: "repair", async run({ previous, signal, task }) {
      const { branch, commit, findingKey } = previous.repair!;
      if (task.payload.repoId !== repoId || previous.validate?.passed !== true || previous.validate.exitCode !== 0 || typeof findingKey !== "string"
          || typeof commit !== "string" || branch !== `nightsentinel/fix-${repairSlug(findingKey)}`) {
        throw new NonRetryableError("Missing validated repair");
      }
      const base = await github.getDefaultBranch(signal);
      if (branch === base) throw new NonRetryableError("Refusing to push the default branch");
      // Resolve the remote effect before retrying an ambiguous push. Never take over another tip.
      let remote: string | undefined;
      try { remote = await github.getLatestCommit(branch, signal); }
      catch (error) { if (!(error instanceof CommitNotFound)) throw error; }
      if (remote !== undefined && remote !== commit) throw new NonRetryableError("Remote repair branch conflict");
      if (!remote) {
        await validationTrees(targetRepo, dataDir, repairSlug(findingKey), commit, signal);
        await remoteGit(targetRepo, repoId, "push", branch, signal, runner);
      }
      return { branch, commit, base };
    } },
    qualityGateStep(sonar, { intervalMs: gateIntervalMs }),
    { id: "propose", agent: "repair", async run({ task, previous, signal }) {
      const finding = task.payload.finding as Finding;
      const { branch, base, commit } = previous.push_branch!;
      const gate = previous.quality_gate!;
      const tests = previous.validate!;
      if (task.payload.repoId !== repoId || branch !== `nightsentinel/fix-${repairSlug(finding.key)}` || typeof base !== "string"
          || typeof commit !== "string" || previous.repair?.commit !== commit || tests.passed !== true || tests.exitCode !== 0
          || gate.branch !== branch || gate.status !== "OK" || await github.getLatestCommit(branch, signal) !== commit) {
        throw new NonRetryableError("Proposal requires the tested, pushed commit and its green gate");
      }
      const title = `NightSentinel: ${redact(finding.rule).replace(/[^\w:.-]/g, "-").slice(0, 80)}`;
      const body = ["NightSentinel repair for:", "", `    ${redact(JSON.stringify(finding))}`, "",
        `Tests: ${tests.command} passed (exit 0, ${tests.durationMs} ms).`, `SonarQube quality gate: ${gate.status}.`,
        `Validated commit: ${commit}.`, "Awaiting human approval."].join("\n");
      const pull = await github.openDraftPullRequest({ branch, base, title, body, signal, includeClosed: true });
      if (!pull.draft || pull.state === "closed" || (pull.base && pull.base.ref !== base) || (pull.head && pull.head.sha !== commit)) {
        throw new NonRetryableError("Existing pull request is not a matching open draft");
      }
      return { ...saveProposal(dataDir, { repoId, findingKey: finding.key, branch, title, commit, number: pull.number,
        url: pull.html_url, draft: true, testsPassed: true, qualityGate: "OK", approval: "awaiting-approval" }) };
    } },
  ] };
}
