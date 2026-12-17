import fs from "node:fs";
import path from "node:path";
import type { PullRequestProposal } from "../contracts.ts";
import type { GitHubClient, GitHubPullRequest } from "../integrations/github.ts";
import { writeJsonAtomic } from "../kernel/store.ts";
import { redactDeep } from "../redact.ts";

// draft describes the original proposal (contract); readyForReview records a later transition.
type Proposal = PullRequestProposal & { repoId: string; commit: string; readyForReview?: boolean };

export class UnknownProposal extends Error {}
export class ProposalConflict extends Error {}

function proposals(dataDir: string): Proposal[] {
  const file = path.join(dataDir, "proposals.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
}

export function saveProposal(dataDir: string, proposal: Proposal) {
  const rows = proposals(dataDir);
  const existing = rows.find((row) => row.findingKey === proposal.findingKey);
  if (existing && (proposal.number !== existing.number || proposal.commit !== existing.commit)) {
    throw new Error("Proposal identity changed");
  }
  if (existing && proposal.approval === "awaiting-approval") return existing;
  const next = redactDeep(proposal);
  writeJsonAtomic(path.join(dataDir, "proposals.json"), [...rows.filter((row) => row !== existing), next]);
  return next;
}

export async function decideProposal(dataDir: string, repoId: string, findingKey: string, decision: "approve" | "reject",
  github: GitHubClient, ready: (pull: GitHubPullRequest) => Promise<boolean>) {
  const row = proposals(dataDir).find((proposal) => proposal.findingKey === findingKey);
  if (!row?.number || row.repoId !== repoId) throw new UnknownProposal("Unknown proposal for this repository");
  const approval = decision === "approve" ? "approved" : "rejected";
  if (row.approval === approval) return row;
  if (row.approval !== "awaiting-approval") throw new ProposalConflict("Proposal already decided");
  if (row.testsPassed !== true || row.qualityGate !== "OK" || row.draft !== true
      || !/^nightsentinel\/fix-[a-z0-9-]+$/.test(row.branch) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(row.commit)) {
    throw new ProposalConflict("Missing validated draft evidence");
  }
  const pull = await github.findPullRequestByHead(row.branch);
  if (pull?.number !== row.number || pull.state === "closed" || (pull.head && pull.head.sha !== row.commit)
      || (decision === "reject" && !pull.draft) || await github.getLatestCommit(row.branch) !== row.commit) {
    throw new ProposalConflict("Proposal no longer matches the open pull request");
  }
  const readyForReview = decision === "approve" && await ready(pull);
  await github.commentOnPullRequest(row.number, `NightSentinel: ${approval} by a human. No automatic merge.`);
  return saveProposal(dataDir, { ...row, approval, readyForReview });
}
