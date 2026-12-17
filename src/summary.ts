import fs from "node:fs";
import path from "node:path";
import type { WorkQueue } from "@future-agi/omega-core/harness-os-process-queue";
import type { Config } from "./config.ts";
import type { Ledger } from "./kernel/store.ts";
import { redact } from "./redact.ts";
import { heartbeatFile } from "./kernel/worker.ts";

/**
 * A plain factual run summary built only from the queue and the ledger. It is not the morning
 * report: that is written by the report agent (tirion/prompts/10-morning-report.md).
 */
export function buildRunSummary(config: Config, queue: WorkQueue, ledger: Ledger): string {
  const items = queue.list();
  const entries = ledger.all();
  const count = (state: string) => items.filter((item) => item.state === state).length;
  const phase = (name: string) => entries.filter((entry) => entry.phase === name).length;
  const pids = new Set(entries.map((entry) => entry.pid));
  const first = entries[0]?.ts ?? "n/a";
  const last = entries.at(-1)?.ts ?? "n/a";
  const hours = entries.length > 1 ? ((Date.parse(last) - Date.parse(first)) / 3_600_000).toFixed(2) : "0.00";
  const heartbeat = fs.existsSync(heartbeatFile(config.dataDir)) ? fs.readFileSync(heartbeatFile(config.dataDir), "utf8") : "{}";

  const lines = [
    "# NightSentinel run summary",
    "",
    `Generated ${new Date().toISOString()} from the queue and ledger in \`${path.basename(config.dataDir)}\`.`,
    "",
    `- Repository: \`${config.targetRepo}\``,
    `- Ledger window: ${first} to ${last} (${hours} h)`,
    `- Worker processes seen: ${pids.size} (more than one means the worker was restarted)`,
    "",
    "## Tasks",
    "",
    "| State | Count |",
    "| --- | --- |",
    ...["done", "queued", "leased", "failed", "dead"].map((state) => `| ${state} | ${count(state)} |`),
    "",
    "## Steps",
    "",
    "| Outcome | Count |",
    "| --- | --- |",
    ...["completed", "failed", "skipped", "started"].map((name) => `| ${name} | ${phase(name)} |`),
    "",
    "## Tasks in detail",
    "",
    "| Task | Kind | State | Attempts | Last error |",
    "| --- | --- | --- | --- | --- |",
    ...items.map((item) => `| ${item.id} | ${item.kind} | ${item.state} | ${item.attempts} | ${item.lastError ?? ""} |`),
    "",
    "## Queued repairs (including nightly overflow)",
    "",
    ...items.filter((item) => item.kind === "repair" && item.state === "queued")
      .map((item) => `- ${JSON.stringify(item.idempotencyKey)}`),
    "",
    "## Last heartbeat",
    "",
    "```json",
    heartbeat.trim(),
    "```",
    "",
  ];
  return redact(lines.join("\n"));
}

export function writeRunSummary(config: Config, queue: WorkQueue, ledger: Ledger): string {
  const dir = path.join(config.dataDir, "reports");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `run-summary-${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
  fs.writeFileSync(file, buildRunSummary(config, queue, ledger));
  return file;
}
