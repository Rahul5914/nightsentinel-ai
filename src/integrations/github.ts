import { setTimeout as sleep } from "node:timers/promises";

interface GitHubOptions {
  readonly token: string;
  readonly owner: string;
  readonly repo: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly timeoutMs?: number;
  readonly retries?: number;
}

interface DraftInput {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly signal?: AbortSignal;
  readonly includeClosed?: boolean;
}

/** Keep GitHub's response intact, including the draft state of an existing PR. */
export interface GitHubPullRequest {
  readonly number: number;
  readonly html_url: string;
  readonly draft: boolean;
  readonly node_id?: string;
  readonly state?: string;
  readonly base?: { ref: string };
  readonly head?: { sha: string };
}

export class CommitNotFound extends Error {}

export interface GitHubClient {
  getDefaultBranch(signal?: AbortSignal): Promise<string>;
  getLatestCommit(branch: string, signal?: AbortSignal): Promise<string>;
  findPullRequestByHead(branch: string): Promise<GitHubPullRequest | undefined>;
  openDraftPullRequest(input: DraftInput): Promise<GitHubPullRequest>;
  commentOnPullRequest(number: number, body: string): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPullRequest(value: unknown): asserts value is GitHubPullRequest {
  if (!isRecord(value) || typeof value.number !== "number" || !Number.isSafeInteger(value.number) || value.number < 1
    || typeof value.html_url !== "string" || typeof value.draft !== "boolean") {
    throw new Error("Invalid GitHub pull request.");
  }
}

/** Explicit human approval only. This mutation changes draft status, never the branch. */
export async function markReadyForReview(pull: GitHubPullRequest, token: string, fetch = globalThis.fetch) {
  if (!pull.draft) return true;
  if (!pull.node_id) return false;
  const query = `mutation Ready($id: ID!) {
    markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } }
  }`;
  try {
    const response = await fetch("https://api.github.com/graphql", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { id: pull.node_id } }),
    });
    if (response.status === 403) return false;
    if (response.ok) {
      const result = await response.json() as { errors?: { type?: string }[];
        data?: { markPullRequestReadyForReview?: { pullRequest?: { isDraft?: boolean } } } };
      if (result?.errors?.[0]?.type === "FORBIDDEN") return false;
      if (result?.data?.markPullRequestReadyForReview?.pullRequest?.isDraft === false) return true;
    }
  } catch { /* Do not expose response or transport details. */ }
  throw new Error("GitHub ready-for-review request failed; retry approval to reconcile.");
}

function segment(value: string): string {
  if (!value.trim() || value === "." || value === "..") throw new Error("Invalid GitHub path segment.");
  return encodeURIComponent(value);
}

function retryDelay(response: Response, attempt: number): number {
  const backoff = Math.min(100 * 2 ** attempt, 5_000);
  const now = Date.now();
  const after = response.headers.get("retry-after")?.trim() ?? "";
  const retryAfter = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now;
  // GitHub also reports a future reset on ordinary requests with quota left.
  const remaining = response.headers.get("x-ratelimit-remaining");
  const limited = remaining === "0" || (remaining === null && response.status === 429);
  const reset = limited ? Number(response.headers.get("x-ratelimit-reset")) * 1000 - now : 0;
  return Math.min(15 * 60_000, Math.max(backoff, retryAfter || 0, reset || 0));
}

interface Write {
  readonly payload: Record<string, string | boolean>;
  readonly findExisting: () => Promise<unknown>;
  readonly signal?: AbortSignal;
}

export function createGitHubClient(options: GitHubOptions): GitHubClient {
  const { token, owner, repo, timeoutMs = 10_000, retries = 3 } = options;
  const fetch = options.fetch ?? globalThis.fetch;
  const root = `https://api.github.com/repos/${segment(owner)}/${segment(repo)}`;
  if (!token.trim()) throw new Error("Missing GitHub token.");
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 10) throw new Error("Invalid GitHub retry count.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("Invalid GitHub timeout.");
  }

  async function request(path: string, write?: Write, cancel = write?.signal): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      cancel?.throwIfAborted();
      // A previous POST may have taken effect even if GitHub returned a server error.
      if (write) {
        const existing = await write.findExisting();
        if (existing !== undefined) return existing;
      }
      write?.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
      let response: Response;
      try {
        response = await fetch(root + path, {
          method: write ? "POST" : "GET", signal, redirect: "error",
          headers: {
            Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
            ...(write ? { "Content-Type": "application/json" } : {}),
          },
          body: write ? JSON.stringify(write.payload) : undefined,
        });
        if (response.ok) return await response.json();
        await response.body?.cancel();
      } catch {
        // Neither transport exceptions nor JSON parser excerpts are safe to propagate.
        throw new Error(signal.aborted ? "GitHub request timed out." : "GitHub request or JSON decoding failed.");
      }
      const { status } = response;
      if (path.startsWith("/commits/") && (status === 404 || status === 422)) {
        throw new CommitNotFound(`GitHub request failed (HTTP ${status}).`);
      }
      const quota = status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"));
      const retryable = quota || status === 429 || (status >= 500 && status < 600);
      if (!retryable || attempt >= retries) throw new Error(`GitHub request failed (HTTP ${status}).`);
      const delay = retryDelay(response, attempt);
      if (options.sleep) await options.sleep(delay);
      else await sleep(delay, undefined, { signal: cancel });
    }
  }

  async function findPullRequestByHead(branch: string, includeClosed = false, signal?: AbortSignal): Promise<GitHubPullRequest | undefined> {
    const query = new URLSearchParams({ state: includeClosed ? "all" : "open", head: `${owner}:${branch}` });
    const pulls = await request(`/pulls?${query}`, undefined, signal);
    if (!Array.isArray(pulls)) throw new Error("Invalid GitHub pull request list.");
    if (!pulls.length) return undefined;
    const first: unknown = pulls[0];
    assertPullRequest(first);
    return first;
  }

  return {
    async getDefaultBranch(signal) {
      const data = await request("", undefined, signal);
      if (!isRecord(data) || typeof data.default_branch !== "string" || !data.default_branch.trim()) {
        throw new Error("Invalid GitHub default branch.");
      }
      return data.default_branch;
    },

    async getLatestCommit(branch, signal) {
      const data = await request(`/commits/${segment(branch)}`, undefined, signal);
      if (!isRecord(data) || typeof data.sha !== "string" || !data.sha.trim()) {
        throw new Error("Invalid GitHub commit SHA.");
      }
      return data.sha;
    },

    findPullRequestByHead,

    async openDraftPullRequest({ branch, base, title, body, signal, includeClosed }) {
      const pull = await request("/pulls", {
        signal, payload: { head: branch, base, title, body, draft: true },
        findExisting: () => findPullRequestByHead(branch, includeClosed, signal),
      });
      assertPullRequest(pull);
      return pull;
    },

    async commentOnPullRequest(number, body) {
      if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid GitHub pull request number.");
      const path = `/issues/${number}/comments`;
      await request(path, {
        payload: { body },
        async findExisting() {
          for (let page = 1; page <= 100; page++) {
            const comments = await request(`${path}?per_page=100&page=${page}`);
            if (!Array.isArray(comments)) throw new Error("Invalid GitHub comment list.");
            const match = comments.find((comment) => isRecord(comment) && comment.body === body);
            if (match || comments.length < 100) return match;
          }
          throw new Error("GitHub comment search exceeded its page limit.");
        },
      });
    },
  };
}
