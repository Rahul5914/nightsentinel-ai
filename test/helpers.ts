import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "../src/config.ts";
import { CheckpointStore, Ledger, openQueue } from "../src/kernel/store.ts";
import { createLogger } from "../src/log.ts";

export function tempDir(prefix = "ns-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A throwaway Git repository with one commit. */
export function tempRepo(): string {
  const dir = tempDir("ns-repo-");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "index.js"), "console.log('hi');\n");
  fs.writeFileSync(path.join(dir, "README.md"), "# sample\n");
  git("add", "-A");
  git("-c", "user.email=test@example.com", "-c", "user.name=Test", "commit", "-q", "-m", "first");
  return dir;
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    dataDir: tempDir("ns-data-"),
    targetRepo: process.cwd(),
    workerId: "test-worker",
    leaseVisibilityMs: 1_000,
    maxAttempts: 3,
    maxRepairsPerNight: 5,
    stepTimeoutMs: 5_000,
    pollIntervalMs: 50,
    scanIntervalMs: 1_000,
    stepDelayMs: 0,
    ...overrides,
  };
}

export function testKernel(config: Config = testConfig()) {
  return {
    config,
    queue: openQueue(config.dataDir, config.leaseVisibilityMs),
    checkpoints: new CheckpointStore(config.dataDir),
    ledger: new Ledger(config.dataDir),
    log: createLogger({ dir: path.join(config.dataDir, "logs"), console: false }),
  };
}

export function logEvents(config: Config): string[] {
  const dir = path.join(config.dataDir, "logs");
  return fs
    .readdirSync(dir)
    .flatMap((file) => fs.readFileSync(path.join(dir, file), "utf8").split("\n"))
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { event: string }).event);
}
