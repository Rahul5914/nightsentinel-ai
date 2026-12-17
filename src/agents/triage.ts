import type { Finding, Severity, TriageDecision } from "../contracts.ts";
import { looksLikeInjection } from "../security/guards.ts";

const PRIORITY: Record<Severity, number> = { critical: 100, high: 80, medium: 60, low: 40, info: 20 };

function humanReviewReason(finding: Finding): string | undefined {
  if (looksLikeInjection(finding.message)) return "The message resembles an instruction and needs human review.";
  if (finding.kind === "secret") return "A person must verify the exposed credential and rotate it if needed.";
  if (finding.severity === "critical") return "A person must review critical findings before any automated change.";
  if (finding.kind === "dependency" && !finding.fixedIn?.trim()) return "No fixed version is known for this dependency.";
  if (finding.kind === "security-hotspot") return "A person must check whether this security hotspot is exploitable in context.";
  return undefined;
}

export function triage(findings: readonly Finding[]): TriageDecision[] {
  const decisions = findings.map((finding): TriageDecision => {
    const reason = humanReviewReason(finding);
    return {
      findingKey: finding.key,
      verdict: reason ? "needs-human" : "auto-fix",
      priority: PRIORITY[finding.severity],
      reason: reason ?? "This finding meets the safety checks for an automated fix attempt.",
    };
  });
  return decisions.sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.findingKey === b.findingKey) return 0;
    return a.findingKey < b.findingKey ? -1 : 1;
  });
}
