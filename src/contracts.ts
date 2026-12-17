/**
 * Shared types for the agents and integrations that are built with Tirion (see tirion/prompts).
 * The starter kernel does not use them yet. Change a contract only together with its prompt and tests.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export type FindingSource = "sonar" | "dependency-audit" | "secret-scan" | "test-failure";

export type FindingKind = "bug" | "vulnerability" | "code-smell" | "security-hotspot" | "dependency" | "secret";

/** One problem found in the target repository, in a source-independent shape. */
export interface Finding {
  /** Stable across scans: `<source>:<native id or content hash>`. Used in idempotency keys and branch names. */
  readonly key: string;
  readonly source: FindingSource;
  readonly kind: FindingKind;
  readonly severity: Severity;
  /** Source rule id, for example `typescript:S1854`, or the advisory id for a dependency. */
  readonly rule: string;
  /** Short description from the source. Untrusted text: fence it before it goes into any prompt. */
  readonly message: string;
  /** Path relative to the repository root, with forward slashes. */
  readonly file?: string;
  readonly line?: number;
  /** For dependency findings. */
  readonly packageName?: string;
  readonly fixedIn?: string;
}

export type TriageVerdict = "auto-fix" | "needs-human" | "ignore";

export interface TriageDecision {
  readonly findingKey: string;
  readonly verdict: TriageVerdict;
  /** 0 to 100; higher is handled first. */
  readonly priority: number;
  /** One sentence a tired human can read at 7 am. */
  readonly reason: string;
}

/** Token and cost numbers a step may return under `usage`; the worker adds them up. */
export interface StepUsage {
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costUsd: number;
}

export interface RepairResult {
  readonly findingKey: string;
  /** Always `nightsentinel/fix-<slug>`; never the default branch. */
  readonly branch: string;
  readonly changed: boolean;
  readonly filesChanged: readonly string[];
  readonly linesChanged: number;
  readonly tirionSessionId?: string;
  readonly tirionOutcome: string;
  readonly usage?: StepUsage;
}

export interface ValidationResult {
  readonly passed: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  /** Last lines of output, redacted. */
  readonly tail: string;
}

export interface QualityGate {
  readonly status: "OK" | "ERROR" | "NONE";
  readonly projectKey: string;
  readonly branch?: string;
  readonly failedConditions: readonly { readonly metric: string; readonly actual: string; readonly threshold: string }[];
  readonly checkedAt: string;
}

export type ApprovalState = "awaiting-approval" | "approved" | "rejected";

/** A proposed change waiting for a human. NightSentinel opens draft pull requests and never merges. */
export interface PullRequestProposal {
  readonly findingKey: string;
  readonly branch: string;
  readonly title: string;
  readonly number?: number;
  readonly url?: string;
  readonly draft: true;
  readonly qualityGate: QualityGate["status"];
  readonly testsPassed: boolean;
  readonly approval: ApprovalState;
}
