import { once } from "node:events";
import fs from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { findings, gateReader, health, ledger, readJson, status, taskReader, tasks } from "./api/data.ts";
import { ApiError, authorize, checkBody, checkOrigin, logFilter, parseTarget, serializer } from "./api/guards.ts";
import { recentLogs, streamLogs } from "./api/logs.ts";
import { decideProposal, ProposalConflict, UnknownProposal } from "./chores/proposals.ts";
import { ConfigError, loadConfig, loadDotEnv } from "./config.ts";
import { createGitHubClient, markReadyForReview } from "./integrations/github.ts";
import { safePath } from "./security/guards.ts";

function validReport(name: string) {
  if (/^morning-\d{4}-\d{2}-\d{2}\.json$/.test(name)) return true;
  return /^[a-z0-9][a-z0-9_.-]{0,190}\.md$/i.test(name) && !name.includes("..")
    && !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name);
}

function reports(dir: string) {
  const folder = safePath(dir, "reports");
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && validReport(entry.name) && fs.statSync(safePath(folder, entry.name)).nlink === 1)
    .map((entry) => entry.name).sort().reverse();
}

function report(dir: string, name: string) {
  if (!validReport(name)) throw new ApiError(400, "Invalid report name");
  let file: string;
  try { file = safePath(dir, `reports/${name}`); }
  catch { throw new ApiError(400, "Unsafe report path"); }
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new ApiError(404, "Report not found");
  if (stat.nlink !== 1) throw new ApiError(400, "Unsafe report path");
  return fs.readFileSync(file, "utf8");
}

function decisions(dir: string, env: NodeJS.ProcessEnv, fetch: typeof globalThis.fetch) {
  const pending = new Set<string>();
  return async (key: string, action: "approve" | "reject") => {
    if (!/^[\w:@.-]{1,256}(?:\/[\w.-]{1,214})?$/.test(key) || key.includes("..") || key === ".") {
      throw new ApiError(400, "Invalid finding key");
    }
    const token = env.GITHUB_TOKEN?.trim();
    const owner = env.GITHUB_OWNER?.trim();
    const repo = env.GITHUB_REPO?.trim();
    if (!token || !owner || !repo) throw new ApiError(503, "GitHub is not configured");
    safePath(dir, "proposals.json");
    if (pending.has(key)) throw new ApiError(409, "Decision already in progress");
    pending.add(key);
    try {
      const github = createGitHubClient({ token, owner, repo, fetch });
      return await decideProposal(dir, `${owner}/${repo}`, key, action, github,
        (pull) => markReadyForReview(pull, token, fetch));
    } catch (error) {
      if (error instanceof UnknownProposal) throw new ApiError(404, "Proposal not found");
      if (error instanceof ProposalConflict) throw new ApiError(409, "Proposal already decided or changed");
      throw new ApiError(502, "Could not confirm the proposal decision");
    } finally {
      pending.delete(key);
    }
  };
}

export async function startApi(env: NodeJS.ProcessEnv = process.env, fetch = globalThis.fetch) {
  const port = env.NS_API_PORT?.trim() || "4317";
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new ConfigError("Invalid NS_API_PORT");
  const { dataDir: dir, targetRepo } = loadConfig(env);
  const queue = taskReader(dir);
  const gate = gateReader(dir, env, fetch);
  const sonarHost = URL.parse(env.SONAR_HOST_URL?.trim() || "");
  const project = sonarHost?.protocol === "https:" && !sonarHost.username && !sonarHost.password
    ? { sonarOrigin: sonarHost.origin } : {};
  const decide = decisions(dir, env, fetch);
  const { json, text } = serializer(env);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    checkOrigin(req, res);
    const { route, query } = parseTarget(req.url ?? "");
    const reply = (value: unknown) => res.end(json(value));
    if (req.method === "POST") {
      const match = /^\/api\/proposals\/([^/]+)\/(approve|reject)$/.exec(route);
      if (!match) throw new ApiError(404, "Unknown action");
      authorize(req, env.NS_API_TOKEN);
      await checkBody(req);
      return reply(await decide(decodeURIComponent(match[1]!), match[2] === "approve" ? "approve" : "reject"));
    }
    await checkBody(req);
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (req.method !== "GET") throw new ApiError(405, "Method not allowed");
    switch (route) {
      case "/api/status": return reply({ repository: path.basename(targetRepo), ...project, ...status(dir) });
      case "/api/tasks": return reply(tasks(queue.list()));
      case "/api/ledger": {
        const id = query.get("taskId");
        if (id !== null && !/^[\w:.-]{1,128}$/.test(id)) throw new ApiError(400, "Invalid task id");
        return reply(ledger(dir).filter((row) => id === null || row.taskId === id).map(({ output, ...timeline }) => timeline));
      }
      case "/api/logs": {
        const { since, limit } = logFilter(query);
        return reply(recentLogs(dir, since, limit));
      }
      case "/api/events": return streamLogs(dir, res, json);
      case "/api/findings": return reply(findings(dir));
      case "/api/proposals": return reply(readJson(dir, "proposals.json") ?? []);
      case "/api/quality-gate": return reply(await gate());
      case "/api/health-score": return reply(health(await gate(), findings(dir), queue.list()));
      case "/api/reports": return reply(reports(dir));
      default: {
        const prefix = "/api/reports/";
        if (!route.startsWith(prefix)) throw new ApiError(404, "Unknown route");
        const name = decodeURIComponent(route.slice(prefix.length));
        const content = report(dir, name);
        if (name.endsWith(".json")) return reply(JSON.parse(content));
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        return res.end(text(content));
      }
    }
  }

  const server = createServer({ requestTimeout: 15_000 }, (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    handle(req, res).catch((error) => {
      if (res.headersSent) return res.destroy();
      if (!req.complete) res.setHeader("Connection", "close");
      const failure = error instanceof ApiError ? error : new ApiError(500, "Dashboard data unavailable");
      res.statusCode = failure.status;
      res.end(json({ error: failure.message }));
    });
  });
  server.once("close", queue.close);
  server.listen(Number(port), "127.0.0.1");
  await once(server, "listening");
  return server;
}

if (import.meta.main) {
  try {
    if (process.env.NS_SKIP_DOTENV !== "1") loadDotEnv();
    await startApi();
  } catch {
    process.stderr.write("Could not start the local API. Check configuration and NS_API_PORT.\n");
    process.exitCode = 1;
  }
}
