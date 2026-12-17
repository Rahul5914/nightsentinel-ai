/**
 * Pull-the-plug test. Starts a real task, kills the worker process mid-step with no warning,
 * restarts it, and proves from the ledger that finished steps were not run again.
 *
 *   node scripts/crash-test.ts                 automated: kill during the second step
 *   node scripts/crash-test.ts --verify DIR    only check the evidence in an existing data folder
 *                                              (use after pulling the plug by hand)
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { childEnvironment } from "../src/integrations/command.ts";
import { readJsonLines } from "../src/log.ts";
import type { LedgerEntry } from "../src/kernel/store.ts";

const root = path.resolve(import.meta.dirname, "..");
const cli = path.join(root, "src", "cli.ts");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Check {
  readonly name: string;
  readonly pass: boolean;
  readonly detail: string;
}

export interface Evidence {
  readonly verdict: "PASS" | "FAIL";
  readonly dataDir: string;
  readonly generatedAt: string;
  readonly killedPid?: number;
  readonly killedDuringStep?: string;
  readonly checks: readonly Check[];
  readonly ledger: readonly LedgerEntry[];
}

/** Checks a data folder's ledger and log for a clean recovery. Pure: reads files, changes nothing. */
export function verifyRecovery(dataDir: string, killedPid?: number, killedDuringStep?: string): Evidence {
  const ledger = readJsonLines<LedgerEntry>(path.join(dataDir, "ledger.jsonl"));
  const logDir = path.join(dataDir, "logs");
  const events = fs.existsSync(logDir)
    ? fs.readdirSync(logDir).flatMap((file) => readJsonLines<{ event: string }>(path.join(logDir, file)))
    : [];
  const pids = [...new Set(ledger.map((entry) => entry.pid))];
  const key = (entry: LedgerEntry) => `${entry.taskId}/${entry.step}`;
  const completions = new Map<string, LedgerEntry[]>();
  for (const entry of ledger) {
    if (entry.phase === "completed") {
      completions.set(key(entry), [...(completions.get(key(entry)) ?? []), entry]);
    }
  }
  const duplicated = [...completions.entries()].filter(([, list]) => list.length > 1).map(([id]) => id);
  const firstPid = killedPid ?? pids[0];
  const doneBeforeKill = ledger.filter((entry) => entry.phase === "completed" && entry.pid === firstPid);
  const rerun = doneBeforeKill.filter((done) =>
    ledger.some((entry) => key(entry) === key(done) && entry.phase === "started" && entry.pid !== firstPid),
  );
  const startedSteps = new Set(ledger.filter((entry) => entry.phase === "started").map(key));
  const unfinished = [...startedSteps].filter((id) => !completions.has(id));
  const interrupted = ledger.filter(
    (entry) => entry.phase === "started" && entry.pid === firstPid && !doneBeforeKill.some((done) => key(done) === key(entry)),
  );

  const checks: Check[] = [
    { name: "worker ran as two or more processes", pass: pids.length >= 2, detail: `pids: ${pids.join(", ") || "none"}` },
    { name: "some work finished before the kill", pass: doneBeforeKill.length > 0, detail: `${doneBeforeKill.length} step(s) completed by pid ${firstPid}` },
    { name: "a step was in flight when the plug was pulled", pass: interrupted.length > 0, detail: interrupted.map((entry) => entry.step).join(", ") || "none" },
    { name: "no step completed twice", pass: duplicated.length === 0, detail: duplicated.join(", ") || "each step has exactly one completion" },
    { name: "steps finished before the kill were not started again", pass: rerun.length === 0, detail: rerun.map((entry) => entry.step).join(", ") || "none restarted" },
    { name: "every started step finished in the end", pass: unfinished.length === 0, detail: unfinished.join(", ") || "all finished" },
    { name: "the log shows the task was recovered", pass: events.some((entry) => entry.event === "task.recovered"), detail: "event task.recovered" },
    { name: "the log shows a resume from a checkpoint", pass: events.some((entry) => entry.event === "task.resumed"), detail: "event task.resumed" },
  ];
  return {
    verdict: checks.every((check) => check.pass) ? "PASS" : "FAIL",
    dataDir,
    generatedAt: new Date().toISOString(),
    ...(killedPid === undefined ? {} : { killedPid }),
    ...(killedDuringStep === undefined ? {} : { killedDuringStep }),
    checks,
    ledger,
  };
}

function report(evidence: Evidence): void {
  console.log("\nPull-the-plug evidence");
  for (const check of evidence.checks) {
    console.log(`  ${check.pass ? "PASS" : "FAIL"}  ${check.name}  (${check.detail})`);
  }
  console.log("\nLedger (pid shows which process did the work):");
  for (const entry of evidence.ledger) {
    console.log(`  ${entry.ts}  pid ${String(entry.pid).padEnd(7)} ${entry.step.padEnd(12)} ${entry.phase}`);
  }
  const file = path.join(evidence.dataDir, "crash-evidence.json");
  fs.writeFileSync(file, JSON.stringify(evidence, null, 2));
  console.log(`\nVerdict: ${evidence.verdict}. Evidence saved to ${file}`);
}

function startWorker(entry: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, ["--no-warnings", entry, "worker", "--idle-exit"], { cwd: root, env, stdio: "inherit" });
}

async function automated(kind: string, killAtStep: string, stepDelayMs: number): Promise<Evidence> {
  if (kind !== "probe" && kind !== "repair") throw new Error("--kind must be probe or repair");
  const repair = kind === "repair";
  const entry = repair ? path.join(root, "test", "repair-fixture.ts") : cli;
  const targetRepo = repair ? await (await import("../test/repair-fixture.ts")).fixtureRepo() : process.env.NS_TARGET_REPO;
  const dataDir = path.join(root, ".nightsentinel-crashtest", new Date().toISOString().replace(/[:.]/g, "-"));
  const env = {
    ...childEnvironment(process.env),
    NS_SKIP_DOTENV: "1", NS_TARGET_REPO: targetRepo,
    NS_DATA_DIR: dataDir,
    NS_STEP_DELAY_MS: String(stepDelayMs),
    NS_LEASE_VISIBILITY_MS: "3000",
    NS_POLL_INTERVAL_MS: "250",
  };
  console.log(`1. Queueing a ${repair ? "repair fixture" : "probe"} task (data folder ${dataDir})`);
  const queued = spawnSync(process.execPath, ["--no-warnings", entry, "enqueue", ...(repair ? [] : ["--force"])], { cwd: root, env, stdio: "inherit" });
  if (queued.status !== 0) {
    throw new Error("could not queue the task; is NS_TARGET_REPO a Git repository with at least one commit?");
  }

  console.log("2. Starting the worker");
  const first = startWorker(entry, env);
  const ledgerFile = path.join(dataDir, "ledger.jsonl");
  const giveUpAt = Date.now() + 60_000;
  for (;;) {
    const inFlight = readJsonLines<LedgerEntry>(ledgerFile).some((entry) => entry.step === killAtStep && entry.phase === "started");
    if (inFlight) {
      break;
    }
    if (Date.now() > giveUpAt || first.exitCode !== null) {
      first.kill("SIGKILL");
      throw new Error(`the worker never reached step "${killAtStep}"`);
    }
    await sleep(50);
  }
  await sleep(Math.min(300, stepDelayMs / 3));
  console.log(`3. PULLING THE PLUG: killing pid ${first.pid} during "${killAtStep}" (no warning, no cleanup)`);
  first.kill("SIGKILL");
  await new Promise((resolve) => first.once("exit", resolve));

  console.log("4. Restarting the worker; it must wait for the dead worker's claim to expire, then resume");
  const second = startWorker(entry, env);
  const code = await new Promise<number | null>((resolve) => second.once("exit", resolve));
  if (code !== 0) {
    throw new Error(`the restarted worker exited with code ${code}`);
  }
  if (repair && targetRepo) fs.rmSync(targetRepo, { recursive: true, force: true, maxRetries: 3 });
  return verifyRecovery(dataDir, first.pid, killAtStep);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      verify: { type: "string" },
      kind: { type: "string", default: "probe" },
      "kill-at": { type: "string" },
      "step-delay": { type: "string", default: "1500" },
    },
  });
  const evidence = values.verify
    ? verifyRecovery(path.resolve(values.verify))
    : await automated(values.kind, values["kill-at"] ?? (values.kind === "repair" ? "quality_gate" : "inventory"), Number(values["step-delay"]));
  report(evidence);
  process.exitCode = evidence.verdict === "PASS" ? 0 : 1;
}
