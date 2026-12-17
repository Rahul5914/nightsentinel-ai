import { setTimeout as sleep } from "node:timers/promises";
import type { QualityGate } from "../contracts.ts";

interface SonarOptions {
  readonly hostUrl?: string;
  readonly token: string;
  readonly projectKey: string;
  readonly organization?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly retries?: number;
}

interface IssueFilters {
  readonly branch?: string;
  readonly statuses?: readonly string[] | string;
}

export class AnalysisNotFound extends Error {}

export interface SonarClient {
  getQualityGate(branch?: string): Promise<QualityGate>;
  searchIssues(filters?: IssueFilters): Promise<unknown[]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function conditionValue(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function failedConditions(conditions: unknown): QualityGate["failedConditions"] {
  if (conditions === undefined) return [];
  if (!Array.isArray(conditions)) throw new Error("Invalid SonarQube gate conditions.");
  return conditions.filter(isRecord).filter((item) => item.status === "ERROR").map((item) => ({
    metric: conditionValue(item.metricKey),
    actual: conditionValue(item.actualValue),
    threshold: conditionValue(item.errorThreshold),
  }));
}

const PAGE_SIZE = 100;
const MAX_ISSUES = 500;

export function createSonarClient(options: SonarOptions): SonarClient {
  const { hostUrl = "https://sonarcloud.io", token, projectKey, organization, timeoutMs = 10_000, retries = 3 } = options;
  const fetch = options.fetch ?? globalThis.fetch;
  const host = URL.parse(hostUrl);
  if (!host || host.protocol !== "https:" || host.username || host.password) {
    throw new Error("SonarQube host must be an HTTPS URL without credentials.");
  }
  const origin = host.origin;
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 10) throw new Error("Invalid SonarQube retry count.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("Invalid SonarQube timeout.");
  }

  async function get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(params).toString();
    for (let attempt = 0; ; attempt++) {
      const signal = AbortSignal.timeout(timeoutMs);
      let status: number;
      let body: unknown;
      try {
        const response = await fetch(url, {
          method: "GET", headers: { Authorization: `Bearer ${token}` }, signal, redirect: "error",
        });
        status = response.status;
        if (response.ok) body = await response.json();
        else await response.body?.cancel();
      } catch {
        // Transport errors and JSON parser excerpts can contain credentials. Never forward them.
        throw new Error(signal.aborted ? "SonarQube request timed out." : "SonarQube request or JSON decoding failed.");
      }
      if (status >= 200 && status < 300) {
        if (!isRecord(body)) throw new Error("Invalid SonarQube response.");
        return body;
      }
      if (status === 404) throw new AnalysisNotFound("SonarQube request failed (HTTP 404).");
      const retryable = status === 429 || (status >= 500 && status < 600);
      if (!retryable || attempt >= retries) throw new Error(`SonarQube request failed (HTTP ${status}).`);
      await sleep(Math.min(100 * 2 ** attempt, 5_000));
    }
  }

  // Parameter source: tirion/prompts/03-sonarqube-client.md. Live Web API reference pages
  // api/qualitygates/project_status and api/issues/search still need independent verification.
  return {
    async getQualityGate(branch) {
      const { projectStatus } = await get("/api/qualitygates/project_status", { projectKey, ...(branch ? { branch } : {}) });
      if (!isRecord(projectStatus)) throw new Error("Missing SonarQube project status.");
      const { status, conditions } = projectStatus;
      if (status !== "OK" && status !== "ERROR" && status !== "NONE") throw new Error("Invalid SonarQube gate status.");
      const failed = failedConditions(conditions);
      if (branch && status === "OK" && failed.length) throw new Error("Contradictory SonarQube branch gate conditions.");
      return {
        projectKey, ...(branch ? { branch } : {}), status,
        failedConditions: failed, checkedAt: new Date().toISOString(),
      };
    },

    async searchIssues({ branch, statuses } = {}) {
      const filter = typeof statuses === "string" ? statuses : statuses?.join(",");
      const issues: unknown[] = [];
      for (let page = 1; page <= MAX_ISSUES / PAGE_SIZE; page++) {
        const data = await get("/api/issues/search", {
          componentKeys: projectKey, p: String(page), ps: String(PAGE_SIZE),
          ...(organization ? { organization } : {}), ...(branch ? { branch } : {}), ...(filter ? { statuses: filter } : {}),
        });
        if (!Array.isArray(data.issues)) throw new Error("Invalid SonarQube issue list.");
        issues.push(...data.issues.slice(0, MAX_ISSUES - issues.length));
        if (!data.issues.length || issues.length >= MAX_ISSUES) break;
        const total = isRecord(data.paging) ? data.paging.total : data.total;
        if (typeof total === "number" ? issues.length >= total : data.issues.length < PAGE_SIZE) break;
      }
      return issues;
    },
  };
}
