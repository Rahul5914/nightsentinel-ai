import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { writeMorningReport } from "./agents/report.ts";
import { decideProposal } from "./chores/proposals.ts";
import { repairPipeline } from "./chores/repair.ts";
import { enqueueScan, scanPipeline } from "./chores/scan.ts";
import type { CommandRunner } from "./integrations/command.ts";
import { createGitHubClient, markReadyForReview } from "./integrations/github.ts";
import { enqueueProbe, probePipeline } from "./chores/probe.ts";
import { ConfigError, loadConfig, loadDotEnv, type Config } from "./config.ts";
import { createSonarClient } from "./integrations/sonar.ts";
import { CheckpointStore, Ledger, openQueue } from "./kernel/store.ts";
import { heartbeatFile, runWorker } from "./kernel/worker.ts";
import { createLogger } from "./log.ts";
import { redact, redactDeep } from "./redact.ts";
import { writeRunSummary } from "./summary.ts";

const USAGE = `NightSentinel AI

  node src/cli.ts enqueue [--force]            queue a probe of the target repository
  node src/cli.ts worker [--idle-exit]         process queued tasks (resumes unfinished ones)
  node src/cli.ts night [--hours 6]            unattended mode: watch the repository and work until the time is up
  node src/cli.ts approve <findingKey>         approve and request review, never merge
  node src/cli.ts reject <findingKey>          reject a proposal and comment on its draft
  node src/cli.ts status                       show the queue and the last heartbeat
  node src/cli.ts summary                      write a run summary from the queue and ledger
  node src/cli.ts report                       export a morning report as Markdown and JSON
  node src/cli.ts sonar:gate                   check the configured SonarQube project
`;

export async function sonarGateCommand(env: NodeJS.ProcessEnv, fetch = globalThis.fetch): Promise<number> {
  const token = env.SONAR_TOKEN?.trim();
  const projectKey = env.SONAR_PROJECT_KEY?.trim();
  if (!token || !projectKey) {
    const missing = [!token && "SONAR_TOKEN", !projectKey && "SONAR_PROJECT_KEY"].filter(Boolean);
    throw new ConfigError(`Missing ${missing.join(" and ")}.`);
  }
  const client = createSonarClient({
    token, projectKey, fetch,
    hostUrl: env.SONAR_HOST_URL?.trim() || undefined,
    organization: env.SONAR_ORGANIZATION?.trim(),
  });
  const gate = await client.getQualityGate();
  console.log(JSON.stringify(redactDeep(gate, [token]), null, 2));
  return gate.status === "OK" && !gate.failedConditions.length ? 0 : 1;
}

function githubOptions(env: NodeJS.ProcessEnv, fetch: typeof globalThis.fetch) {
  const owner = env.GITHUB_OWNER?.trim();
  const repo = env.GITHUB_REPO?.trim();
  const token = env.GITHUB_TOKEN?.trim();
  if (!owner || !repo || !token) throw new ConfigError("Set GITHUB_OWNER, GITHUB_REPO and GITHUB_TOKEN.");
  return { owner, repo, token, fetch };
}

export async function main(args = process.argv.slice(2), env = process.env, fetch = globalThis.fetch, runner?: CommandRunner): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      force: { type: "boolean", default: false },
      "idle-exit": { type: "boolean", default: false },
      hours: { type: "string", default: "6" },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 2;
  }

  if (env === process.env && env.NS_SKIP_DOTENV !== "1") loadDotEnv();
  if (command === "sonar:gate") return sonarGateCommand(env, fetch);
  const config = loadConfig(env);
  if (command === "report") {
    const log = createLogger({ dir: path.join(config.dataDir, "logs") });
    const base = await writeMorningReport(config, log, env, fetch);
    console.log(`Morning report: ${base}.md and ${base}.json under NS_DATA_DIR`);
    return 0;
  }
  if (command === "approve" || command === "reject") {
    const key = positionals[1];
    if (!key || positionals.length !== 2) throw new ConfigError("Expected one finding key.");
    const options = githubOptions(env, fetch);
    const result = await decideProposal(config.dataDir, `${options.owner}/${options.repo}`, key, command, createGitHubClient(options),
      (pull) => markReadyForReview(pull, options.token, fetch));
    console.log(JSON.stringify({ approval: result.approval, readyForReview: result.readyForReview }));
    return 0;
  }
  const queue = openQueue(config.dataDir, config.leaseVisibilityMs);
  const stop = new AbortController();
  const onStop = () => stop.abort();
  process.once("SIGINT", onStop);
  process.once("SIGTERM", onStop);
  try {
    return await dispatch(config, command, values, queue, stop.signal, env, fetch, runner);
  } finally {
    process.off("SIGINT", onStop);
    process.off("SIGTERM", onStop);
    queue.close?.();
  }
}

async function dispatch(config: Config, command: string, values: { force: boolean; hours: string; "idle-exit": boolean },
  queue: ReturnType<typeof openQueue>, signal: AbortSignal, env: NodeJS.ProcessEnv, fetch: typeof globalThis.fetch, runner?: CommandRunner) {
  const log = createLogger({ dir: path.join(config.dataDir, "logs") });
  const checkpoints = new CheckpointStore(config.dataDir);
  const ledger = new Ledger(config.dataDir);

  signal.addEventListener("abort", () => {
    log.log({ level: "warn", agent: "worker", event: "shutdown.requested", msg: "Finishing the current step, then stopping" });
  }, { once: true });

  const pipelines = [probePipeline(config)];
  let monitor: ((cancel?: AbortSignal) => ReturnType<typeof enqueueScan>) | undefined;
  const pending = queue.list().some((item) => ["scan", "repair"].includes(item.kind) && ["leased", "queued"].includes(item.state));
  const configured = env.GITHUB_REPO && env.GITHUB_OWNER && env.GITHUB_TOKEN && env.SONAR_PROJECT_KEY && env.SONAR_TOKEN;
  const partialNight = command === "night" && (env.GITHUB_REPO || env.GITHUB_OWNER || env.SONAR_PROJECT_KEY);
  if ((command === "night" || command === "worker") && (pending || configured || partialNight)) {
    const options = githubOptions(env, fetch);
    const token = env.SONAR_TOKEN?.trim();
    const projectKey = env.SONAR_PROJECT_KEY?.trim();
    if (!token || !projectKey) throw new ConfigError("Set SONAR_TOKEN and SONAR_PROJECT_KEY.");
    const deps = {
      config, queue, ledger, env, runner, repoId: `${options.owner}/${options.repo}`, github: createGitHubClient(options), modelFetch: fetch,
      sonar: createSonarClient({ token, projectKey, hostUrl: env.SONAR_HOST_URL?.trim() || undefined,
        organization: env.SONAR_ORGANIZATION?.trim(), fetch }),
    };
    pipelines.push(scanPipeline(deps), repairPipeline(deps));
    monitor = cancel => enqueueScan(deps, cancel);
  }
  const scan = async (salt = "", cancel?: AbortSignal) => {
    const result = monitor ? await monitor(cancel) : await enqueueProbe(queue, config, salt);
    log.log({
      agent: "monitor",
      event: result.deduped ? "monitor.no_change" : "monitor.task_queued",
      taskId: result.item.id,
      msg: result.deduped ? `commit ${result.head.slice(0, 8)} is already ${result.item.state}; nothing queued` : `queued a ${result.item.kind} for commit ${result.head.slice(0, 8)}`,
    });
    return result;
  };
  const workerOptions = { config, queue, pipelines, checkpoints, ledger, log, signal };

  switch (command) {
    case "enqueue": {
      await scan(values.force ? new Date().toISOString() : "");
      return 0;
    }
    case "worker": {
      await runWorker({ ...workerOptions, idleExit: values["idle-exit"] });
      return 0;
    }
    case "night": {
      const hours = Number(values.hours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > 24) {
        throw new ConfigError(`--hours must be a number above 0 and at most 24, got "${values.hours}".`);
      }
      const startedAt = Date.now();
      const deadline = startedAt + hours * 3_600_000;
      let nextScan = 0;
      log.log({ agent: "scheduler", event: "night.started", msg: `night shift started for ${hours} h; ends ${new Date(deadline).toISOString()}`, data: { hours, scanIntervalMs: config.scanIntervalMs } });
      const onTick = async () => {
        if (Date.now() < nextScan) return;
        nextScan = Date.now() + config.scanIntervalMs;
        try {
          const remaining = Math.max(1, Math.ceil(deadline - Date.now()));
          await scan("", AbortSignal.any([signal, AbortSignal.timeout(Math.min(remaining, config.stepTimeoutMs))]));
        } catch (error) {
          log.log({ level: "error", agent: "monitor", event: "monitor.scan_failed", msg: `repository scan failed: ${error instanceof Error ? error.message : String(error)}` });
        }
      };
      try {
        await runWorker({ ...workerOptions, deadline, onTick });
        const file = writeRunSummary(config, queue, ledger);
        const ranHours = ((Date.now() - startedAt) / 3_600_000).toFixed(2);
        log.log({ agent: "scheduler", event: "night.ended", msg: `night shift ended after ${ranHours} h; summary at ${file}`, data: { ranHours: Number(ranHours), completedWindow: !signal.aborted && Date.now() >= deadline } });
      } catch (error) {
        log.log({ level: "error", agent: "scheduler", event: "night.failed", msg: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        await writeMorningReport(config, log, env, fetch);
      }
      return 0;
    }
    case "status": {
      const beat = heartbeatFile(config.dataDir);
      console.log(JSON.stringify(redactDeep({
        tasks: queue.list().map((item) => ({ id: item.id, kind: item.kind, state: item.state, attempts: item.attempts, key: item.idempotencyKey })),
        heartbeat: fs.existsSync(beat) ? JSON.parse(fs.readFileSync(beat, "utf8")) : null,
      }), null, 2));
      return 0;
    }
    case "summary": {
      console.log(`Summary written to ${writeRunSummary(config, queue, ledger)}`);
      return 0;
    }
    default:
      console.error(`Unknown command.\n\n${USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    const message = error instanceof SyntaxError ? "Invalid local data or configuration" : error instanceof Error ? error.message : "Command failed";
    console.error(redact(error instanceof ConfigError ? `Configuration problem: ${message}` : message));
    process.exitCode = 1;
  }
}
