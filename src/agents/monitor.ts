import type { GitHubClient } from "../integrations/github.ts";

/** Treat the first observed commit as new; the scheduler owns the last-seen SHA. */
export async function detectChanges(
  client: Pick<GitHubClient, "getDefaultBranch" | "getLatestCommit">,
  lastSeenSha?: string | null,
): Promise<boolean> {
  const branch = await client.getDefaultBranch();
  const sha = await client.getLatestCommit(branch);
  return sha !== lastSeenSha;
}
