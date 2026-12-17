import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { envSecrets, redact } from "../redact.ts";

const DASHBOARD = "http://localhost:5173";
const MAX_BODY = 16 * 1024;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function checkOrigin(req: IncomingMessage, res: ServerResponse) {
  const { host, origin } = req.headers;
  if (!host || req.headersDistinct.host?.length !== 1 || !/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(host)
      || Number(host.split(":")[1]) > 65535) throw new ApiError(403, "Loopback Host required");
  res.setHeader("Vary", "Origin");
  if (origin === DASHBOARD) {
    res.setHeader("Access-Control-Allow-Origin", DASHBOARD);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-NightSentinel-Token");
  } else if (origin !== undefined && origin !== `http://${host}`) {
    throw new ApiError(403, "Origin not allowed");
  }
}

export function authorize(req: IncomingMessage, token: string | undefined) {
  if (!token?.trim()) throw new ApiError(403, "Decisions disabled: NS_API_TOKEN is unset");
  const supplied = req.headersDistinct["x-nightsentinel-token"];
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (supplied?.length !== 1 || !timingSafeEqual(digest(supplied[0]!), digest(token))) {
    throw new ApiError(403, "Invalid or missing API token");
  }
}

/** The path selects the decision. No request field may override the stored proposal. */
export async function checkBody(req: IncomingMessage) {
  if (Number(req.headers["content-length"]) > MAX_BODY) throw new ApiError(413, "Body exceeds 16 KiB");
  if (!req.headers["transfer-encoding"] && !Number(req.headers["content-length"])) return;
  if (req.method !== "POST") throw new ApiError(400, "Unexpected request body");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ApiError(413, "Body exceeds 16 KiB");
    chunks.push(chunk);
  }
  if (!size) return;
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new ApiError(415, "Expected application/json");
  }
  if (!/^[\t\r\n ]*\{[\t\r\n ]*\}[\t\r\n ]*$/.test(Buffer.concat(chunks).toString())) {
    throw new ApiError(400, "Expected an empty JSON object");
  }
}

export function parseTarget(target: string) {
  // Do not let URL normalization erase traversal attempts before report validation.
  if (!target.startsWith("/api/") || target.includes("#")) throw new ApiError(400, "Invalid request target");
  try { decodeURIComponent(target); } catch { throw new ApiError(400, "Invalid URL encoding"); }
  const split = target.indexOf("?");
  const route = split < 0 ? target : target.slice(0, split);
  const query = new URLSearchParams(split < 0 ? "" : target.slice(split + 1));
  const allowed = route === "/api/ledger" ? ["taskId"] : route === "/api/logs" ? ["since", "limit"] : [];
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) throw new ApiError(400, "Unexpected query parameter");
  }
  return { route, query };
}

export function logFilter(query: URLSearchParams) {
  const limit = query.get("limit") ?? "100";
  if (!/^[1-9]\d{0,3}$/.test(limit) || Number(limit) > 1000) throw new ApiError(400, "Expected limit 1–1000");
  const value = query.get("since");
  let since = -Infinity;
  if (value !== null) {
    if (/^\d{1,13}$/.test(value)) since = Number(value);
    else {
      since = Date.parse(value);
      if (!Number.isFinite(since) || ![value, value.replace(/Z$/, ".000Z")].includes(new Date(since).toISOString())) {
        throw new ApiError(400, "Expected a UTC timestamp or epoch milliseconds");
      }
    }
  }
  return { since, limit: Number(limit) };
}

export function serializer(env: NodeJS.ProcessEnv) {
  const secrets = envSecrets(env);
  for (const value of [env.NS_API_TOKEN, env.GITHUB_TOKEN, env.SONAR_TOKEN]) {
    if (value?.trim() && !secrets.includes(value.trim())) secrets.push(value.trim());
  }
  const text = (value: string) => redact(value, secrets)
    .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/([?&](?:access_token|auth|key)=)[^&#\s]+/gi, "$1[REDACTED]")
    // Markdown summaries and free-form log messages can contain embedded JSON or env assignments.
    .replace(/(\b[\w-]{0,64}(?:password|passwd|secret|token|api[-_]?key|authorization|private[-_]?key)["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]");
  const sensitive = /(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|leaseId)$/i;
  function clean(value: unknown): unknown {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [text(key), sensitive.test(key) ? "[REDACTED]" : clean(item)]));
  }
  return { text, json: (value: unknown) => JSON.stringify(clean(value)) };
}
