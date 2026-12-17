import fs from "node:fs";
import path from "node:path";
import { redactDeep } from "./redact.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  readonly level?: LogLevel;
  /** Which agent or component is speaking, for example `monitor` or `worker`. */
  readonly agent: string;
  /** Machine-readable event name, for example `step.completed`. */
  readonly event: string;
  readonly msg: string;
  readonly taskId?: string;
  readonly step?: string;
  readonly data?: Record<string, unknown>;
}

export interface Logger {
  log(entry: LogEntry): void;
  /** The file today's entries go to. */
  currentFile(): string;
}

export interface LoggerOptions {
  /** Folder for `run-YYYY-MM-DD.jsonl` files. */
  readonly dir: string;
  /** Also print one readable line per entry. Default: true. */
  readonly console?: boolean;
  readonly now?: () => Date;
}

/**
 * Structured, timestamped, append-only run log: one JSON object per line, one file per UTC day.
 * Every entry is redacted before it is written, and each write is synchronous so a kill cannot lose
 * an entry that was already reported.
 */
export function createLogger(options: LoggerOptions): Logger {
  const now = options.now ?? (() => new Date());
  const toConsole = options.console ?? true;
  fs.mkdirSync(options.dir, { recursive: true });
  const fileFor = (date: Date) => path.join(options.dir, `run-${date.toISOString().slice(0, 10)}.jsonl`);

  return {
    currentFile: () => fileFor(now()),
    log(entry) {
      const date = now();
      const record = redactDeep({
        ts: date.toISOString(),
        level: entry.level ?? "info",
        pid: process.pid,
        agent: entry.agent,
        event: entry.event,
        ...(entry.taskId ? { taskId: entry.taskId } : {}),
        ...(entry.step ? { step: entry.step } : {}),
        msg: entry.msg,
        ...(entry.data ? { data: entry.data } : {}),
      });
      fs.appendFileSync(fileFor(date), `${JSON.stringify(record)}\n`);
      if (toConsole) {
        const where = [record.agent, entry.step].filter(Boolean).join("/");
        console.log(`${record.ts} ${record.level.toUpperCase().padEnd(5)} [${where}] ${record.msg}`);
      }
    },
  };
}

/** Reads a JSONL file, skipping a torn last line left by a kill. */
export function readJsonLines<T>(file: string): T[] {
  if (!fs.existsSync(file)) {
    return [];
  }
  const rows: T[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    try {
      rows.push(JSON.parse(line) as T);
    } catch {
      // A line cut short by a kill: nothing after it was acknowledged, so it is safe to skip.
    }
  }
  return rows;
}
