import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { enqueueProbe, probePipeline } from "./chores/probe.ts";
import { ConfigError, loadConfig, loadDotEnv } from "./config.ts";
import { createSonarClient } from "./integrations/sonar.ts";
import { CheckpointStore, Ledger, openQueue } from "./kernel/store.ts";
import { heartbeatFile, runWorker } from "./kernel/worker.ts";
import { createLogger } from "./log.ts";
import { redactDeep } from "./redact.ts";
import { writeRunSummary } from "./summary.ts";

const USAGE = `NightSentinel AI

  node src/cli.ts enqueue [--force]            queue a probe of the target repository
  node src/cli.ts worker [--idle-exit]         process queued tasks (resumes unfinished ones)
  node src/cli.ts night [--hours 6]            unattended mode: watch the repository and work until the time is up
  node src/cli.ts status                       show the queue and the last heartbeat
  node src/cli.ts summary                      write a run summary from the queue and ledger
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
  return gate.status === "OK" ? 0 : 1;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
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

  if (process.env.NS_SKIP_DOTENV !== "1") loadDotEnv();
  if (command === "sonar:gate") return sonarGateCommand(process.env);
  const config = loadConfig();
  const log = createLogger({ dir: path.join(config.dataDir, "logs") });
  const queue = openQueue(config.dataDir, config.leaseVisibilityMs);
  const checkpoints = new CheckpointStore(config.dataDir);
  const ledger = new Ledger(config.dataDir);

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      log.log({ level: "warn", agent: "worker", event: "shutdown.requested", msg: `${signal} received; finishing the current step, then stopping` });
      stop.abort();
    });
  }

  const scan = async (salt = "") => {
    const result = await enqueueProbe(queue, config, salt);
    log.log({
      agent: "monitor",
      event: result.deduped ? "monitor.no_change" : "monitor.task_queued",
      taskId: result.item.id,
      msg: result.deduped ? `commit ${result.head.slice(0, 8)} is already ${result.item.state}; nothing queued` : `queued a probe for commit ${result.head.slice(0, 8)}`,
    });
    return result;
  };
  const workerOptions = { config, queue, pipelines: [probePipeline(config)], checkpoints, ledger, log, signal: stop.signal };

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
      await runWorker({
        ...workerOptions,
        deadline,
        onTick: async () => {
          if (Date.now() < nextScan) {
            return;
          }
          nextScan = Date.now() + config.scanIntervalMs;
          try {
            await scan();
          } catch (error) {
            log.log({ level: "error", agent: "monitor", event: "monitor.scan_failed", msg: `repository scan failed: ${error instanceof Error ? error.message : String(error)}` });
          }
        },
      });
      const file = writeRunSummary(config, queue, ledger);
      const ranHours = ((Date.now() - startedAt) / 3_600_000).toFixed(2);
      log.log({ agent: "scheduler", event: "night.ended", msg: `night shift ended after ${ranHours} h; summary at ${file}`, data: { ranHours: Number(ranHours), completedWindow: Date.now() >= deadline } });
      return 0;
    }
    case "status": {
      const beat = heartbeatFile(config.dataDir);
      console.log(JSON.stringify({
        tasks: queue.list().map((item) => ({ id: item.id, kind: item.kind, state: item.state, attempts: item.attempts, key: item.idempotencyKey })),
        heartbeat: fs.existsSync(beat) ? JSON.parse(fs.readFileSync(beat, "utf8")) : null,
      }, null, 2));
      return 0;
    }
    case "summary": {
      console.log(`Summary written to ${writeRunSummary(config, queue, ledger)}`);
      return 0;
    }
    default:
      console.error(`Unknown command "${command}".\n\n${USAGE}`);
      return 2;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof ConfigError ? `Configuration problem: ${error.message}` : error);
    process.exitCode = 1;
  }
}
