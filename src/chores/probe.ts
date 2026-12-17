import { childEnvironment, runCommand } from "../integrations/command.ts";
import { createHash } from "node:crypto";
import path from "node:path";
import type { WorkQueue, WorkQueueItem } from "@future-agi/omega-core/harness-os-process-queue";
import type { Config } from "../config.ts";
import type { PipelineDef } from "../kernel/pipeline.ts";
import { retryBudget, writeJsonAtomic } from "../kernel/store.ts";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The only Git subcommands the probe may run. All of them are read-only. */
const READ_ONLY_GIT = new Set(["rev-parse", "ls-files", "log"]);

export async function git(repo: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
  const subcommand = args[0] ?? "";
  if (!READ_ONLY_GIT.has(subcommand)) {
    throw new Error("Git command is not on the probe's read-only allowlist");
  }
  const env = { ...childEnvironment(process.env), GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" };
  const { stdout, code } = await runCommand("git", args, { cwd: repo, signal, env, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
  if (code !== 0) throw new Error("Probe Git read failed or timed out");
  return stdout.trim();
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * The starter chore: a read-only repository probe in four checkpointed steps. It exists so the
 * queue, checkpoints, recovery and logs can be exercised end to end on a real repository before
 * the analysis and repair agents are added (see tirion/prompts).
 */
export function probePipeline(config: Config): PipelineDef {
  const pace = async () => {
    if (config.stepDelayMs > 0) {
      await sleep(config.stepDelayMs); // Demo pacing only (NS_STEP_DELAY_MS); 0 in normal use.
    }
  };
  return {
    kind: "probe",
    steps: [
      {
        id: "snapshot",
        agent: "monitor",
        run: async ({ signal }) => {
          const head = await git(config.targetRepo, ["rev-parse", "HEAD"], signal);
          const branch = await git(config.targetRepo, ["rev-parse", "--abbrev-ref", "HEAD"], signal);
          const lastCommit = await git(config.targetRepo, ["log", "-1", "--format=%cI"], signal);
          await pace();
          return { head, branch, lastCommit };
        },
      },
      {
        id: "inventory",
        agent: "monitor",
        run: async ({ signal }) => {
          const files = (await git(config.targetRepo, ["ls-files"], signal)).split("\n").filter(Boolean);
          const byExtension: Record<string, number> = {};
          for (const file of files) {
            const ext = path.extname(file).toLowerCase() || "(none)";
            byExtension[ext] = (byExtension[ext] ?? 0) + 1;
          }
          const top = Object.entries(byExtension).sort((a, b) => b[1] - a[1]).slice(0, 8);
          await pace();
          return { trackedFiles: files.length, topExtensions: Object.fromEntries(top) };
        },
      },
      {
        id: "fingerprint",
        agent: "monitor",
        run: async ({ signal, previous }) => {
          const listing = await git(config.targetRepo, ["ls-files", "-s"], signal);
          await pace();
          return { treeFingerprint: sha256(`${String(previous.snapshot?.head)}\n${listing}`) };
        },
      },
      {
        id: "record",
        agent: "reporter",
        run: async ({ task, previous }) => {
          const file = path.join(config.dataDir, "probes", `${task.id}.json`);
          // Same content every time for the same task, so writing it twice is harmless.
          writeJsonAtomic(file, { taskId: task.id, repo: config.targetRepo, ...previous.snapshot, ...previous.inventory, ...previous.fingerprint });
          await pace();
          return { file: path.relative(config.dataDir, file) };
        },
      },
    ],
  };
}

export interface EnqueueProbeResult {
  readonly item: WorkQueueItem;
  /** True when this commit was already queued or probed: nothing new was added. */
  readonly deduped: boolean;
  readonly head: string;
}

/**
 * Queues one probe for the repository's current commit. The idempotency key is the repository plus
 * the commit, so the same commit is never probed twice. `salt` forces a fresh task (used by demos).
 */
export async function enqueueProbe(queue: WorkQueue, config: Config, salt = ""): Promise<EnqueueProbeResult> {
  const head = await git(config.targetRepo, ["rev-parse", "HEAD"]);
  const repoId = sha256(config.targetRepo).slice(0, 12);
  const idempotencyKey = `probe:${repoId}:${head}${salt ? `:${salt}` : ""}`;
  const existing = queue.list().find(item => item.idempotencyKey === idempotencyKey);
  if (existing) return { item: existing, deduped: true, head };
  const result = queue.enqueue({
    idempotencyKey,
    kind: "probe",
    payload: { repo: config.targetRepo, head },
    maxAttempts: retryBudget(config.maxAttempts),
  });
  return { item: result.item, deduped: result.deduped, head };
}
