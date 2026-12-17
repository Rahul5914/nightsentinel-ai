import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Config {
  /** Where the queue, checkpoints, ledger, logs and reports live. */
  readonly dataDir: string;
  /** The Git repository the crew watches. Defaults to this project. */
  readonly targetRepo: string;
  /** Stable name for this worker in the queue and the logs. */
  readonly workerId: string;
  /** How long a claimed task stays claimed without a renewal. A crashed worker's task is re-queued after this. */
  readonly leaseVisibilityMs: number;
  /** A task is dead-lettered after this many attempts. */
  readonly maxAttempts: number;
  readonly maxRepairsPerNight: number;
  /** Default limit for one step. */
  readonly stepTimeoutMs: number;
  /** Pause between polls when the queue is empty. */
  readonly pollIntervalMs: number;
  /** How often night mode checks the repository for new commits. */
  readonly scanIntervalMs: number;
  /** Demo pacing: extra wait inside every probe step, so a human can pull the plug mid-task. 0 in normal use. */
  readonly stepDelayMs: number;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

function intFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be a whole number between ${min} and ${max}, got "${raw}".`);
  }
  return value;
}

/** Loads `.env` from the working directory if it exists. Variables already set win. */
export function loadDotEnv(cwd: string = process.cwd()): boolean {
  const file = path.join(cwd, ".env");
  if (!fs.existsSync(file)) {
    return false;
  }
  process.loadEnvFile(file);
  return true;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): Config {
  const targetRepo = path.resolve(cwd, env.NS_TARGET_REPO?.trim() || ".");
  if (!fs.existsSync(targetRepo) || !fs.statSync(targetRepo).isDirectory()) {
    throw new ConfigError(`NS_TARGET_REPO does not point to a folder: ${targetRepo}`);
  }
  return {
    dataDir: path.resolve(cwd, env.NS_DATA_DIR?.trim() || ".nightsentinel"),
    targetRepo,
    workerId: env.NS_WORKER_ID?.trim() || `worker-${os.hostname()}`,
    leaseVisibilityMs: intFromEnv(env, "NS_LEASE_VISIBILITY_MS", 15_000, 500, 3_600_000),
    maxRepairsPerNight: intFromEnv(env, "NS_MAX_REPAIRS_PER_NIGHT", 5, 0, 1000),
    maxAttempts: intFromEnv(env, "NS_MAX_ATTEMPTS", 3, 1, 20),
    stepTimeoutMs: intFromEnv(env, "NS_STEP_TIMEOUT_MS", 600_000, 100, 7_200_000),
    pollIntervalMs: intFromEnv(env, "NS_POLL_INTERVAL_MS", 2_000, 50, 600_000),
    scanIntervalMs: intFromEnv(env, "NS_SCAN_INTERVAL_MS", 600_000, 1_000, 86_400_000),
    stepDelayMs: intFromEnv(env, "NS_STEP_DELAY_MS", 0, 0, 600_000),
  };
}
