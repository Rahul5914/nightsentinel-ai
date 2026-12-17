import fs from "node:fs";
import type { ServerResponse } from "node:http";
import { readJsonLines, type LogEntry } from "../log.ts";
import { safePath } from "../security/guards.ts";

type RecordLine = LogEntry & { ts: string };

function logFiles(dir: string) {
  const logs = safePath(dir, "logs");
  if (!fs.existsSync(logs)) return [];
  return fs.readdirSync(logs, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^run-\d{4}-\d{2}-\d{2}\.jsonl$/.test(entry.name))
    .map((entry) => safePath(logs, entry.name)).sort();
}

export function recentLogs(dir: string, since: number, limit: number) {
  const result: RecordLine[] = [];
  for (const file of logFiles(dir).reverse()) {
    const rows = readJsonLines<RecordLine>(file).filter((row) => Date.parse(row?.ts) > since);
    result.unshift(...rows.slice(result.length - limit));
    if (result.length === limit) break;
  }
  return result;
}

// Keep a byte cursor, not a timestamp: two events can have the same millisecond.
// Re-read incomplete lines on the next tick, including split UTF-8 sequences.
function tail(file: string, offset: number, send: (line: RecordLine) => void) {
  const size = fs.statSync(file).size;
  if (size < offset) offset = 0;
  if (size === offset) return offset;
  const chunk = Buffer.alloc(Math.min(1024 * 1024, size - offset));
  const fd = fs.openSync(file, "r");
  try {
    const bytes = fs.readSync(fd, chunk, 0, chunk.length, offset);
    const end = chunk.subarray(0, bytes).lastIndexOf(10) + 1;
    if (!end && bytes === 1024 * 1024) throw new Error("Oversized log line");
    for (const text of chunk.toString("utf8", 0, end).split("\n")) {
      if (!text) continue;
      let line: RecordLine;
      try { line = JSON.parse(text); } catch { continue; }
      if (Number.isFinite(Date.parse(line?.ts))) send(line);
    }
    return offset + end;
  } finally {
    fs.closeSync(fd);
  }
}

export function streamLogs(dir: string, res: ServerResponse, serialize: (value: unknown) => string) {
  const positions = new Map(logFiles(dir).map((file) => [file, fs.statSync(file).size]));
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
  const timer = setInterval(() => {
    if (res.writableNeedDrain) return;
    try {
      for (const file of logFiles(dir)) {
        const offset = tail(file, positions.get(file) ?? 0, (line) => res.write(`data: ${serialize(line)}\n\n`));
        positions.set(file, offset);
      }
    } catch {
      // Let EventSource reconnect rather than leaking filesystem errors into the stream.
      res.end();
      clearInterval(timer);
    }
  }, 500);
  res.once("close", () => clearInterval(timer));
}
