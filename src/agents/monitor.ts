import type { GitHubClient } from "../integrations/github.ts";

export async function monitoredTip(client: Pick<GitHubClient, "getDefaultBranch" | "getLatestCommit">, signal?: AbortSignal) {
  const branch = await client.getDefaultBranch(signal);
  return { branch, head: await client.getLatestCommit(branch, signal) };
}

/** Treat the first observed commit as new; the scheduler owns the last-seen SHA. */
export async function detectChanges(
  client: Pick<GitHubClient, "getDefaultBranch" | "getLatestCommit">,
  lastSeenSha?: string | null,
): Promise<boolean> {
  return (await monitoredTip(client)).head !== lastSeenSha;
}
