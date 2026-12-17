import { createHash } from "node:crypto";
import type { Finding, FindingKind, Severity } from "../contracts.ts";
import { findSecrets } from "../security/guards.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function auditSeverity(value: unknown): Severity | undefined {
  switch (value) {
    case "moderate": return "medium";
    case "critical": case "high": case "medium": case "low": case "info": return value;
    default: return undefined;
  }
}

// npm mixes advisory objects with names of transitive dependencies in `via`.
function advisoryDetails(via: unknown, packageName: string): Pick<Finding, "rule" | "message"> {
  const advisories = Array.isArray(via) ? via.filter(isRecord) : [];
  const source = advisories.map((item) => item.source).find((id) => nonBlank(id) || Number.isSafeInteger(id));
  const titles = advisories.map((item) => item.title).filter(nonBlank);
  return {
    rule: source === undefined ? "npm-audit" : String(source),
    message: titles.length ? titles.join("; ") : `npm audit reported a vulnerability in ${packageName}.`,
  };
}

export function findingsFromNpmAudit(auditJson: unknown): Finding[] {
  if (!isRecord(auditJson) || !isRecord(auditJson.vulnerabilities)) return [];
  const findings: Finding[] = [];
  for (const [packageName, entry] of Object.entries(auditJson.vulnerabilities)) {
    if (!nonBlank(packageName) || !isRecord(entry)) continue;
    const severity = auditSeverity(entry.severity);
    if (!severity) continue;
    const version = isRecord(entry.fixAvailable) ? entry.fixAvailable.version : undefined;
    findings.push({
      key: `dependency-audit:${packageName}`,
      source: "dependency-audit",
      kind: "dependency",
      severity,
      packageName,
      ...advisoryDetails(entry.via, packageName),
      ...(nonBlank(version) ? { fixedIn: version } : {}),
    });
  }
  return findings;
}

const SONAR_SEVERITIES = new Map<string, Severity>([
  ["BLOCKER", "critical"], ["CRITICAL", "high"], ["MAJOR", "medium"], ["MINOR", "low"], ["INFO", "info"],
]);
const SONAR_KINDS = new Map<string, FindingKind>([
  ["BUG", "bug"], ["VULNERABILITY", "vulnerability"], ["CODE_SMELL", "code-smell"], ["SECURITY_HOTSPOT", "security-hotspot"],
]);

function sonarFile(component: unknown): string | undefined {
  if (!nonBlank(component)) return undefined;
  const separator = component.indexOf(":");
  if (separator < 0) return undefined;
  const file = component.slice(separator + 1);
  return nonBlank(file) ? file.replaceAll("\\", "/") : undefined;
}

export function findingsFromSonarIssues(issues: unknown[]): Finding[] {
  if (!Array.isArray(issues)) return [];
  const findings: Finding[] = [];
  for (const issue of issues) {
    if (!isRecord(issue)) continue;
    const { key, rule, message, type, severity, line } = issue;
    if (!nonBlank(key) || !nonBlank(rule) || !nonBlank(message)) continue;
    const kind = typeof type === "string" ? SONAR_KINDS.get(type) : undefined;
    const level = typeof severity === "string" ? SONAR_SEVERITIES.get(severity) : undefined;
    if (!kind || !level) continue;
    const file = sonarFile(issue.component);
    findings.push({
      key: `sonar:${key}`,
      source: "sonar",
      kind,
      severity: level,
      rule,
      message,
      ...(file ? { file } : {}),
      ...(typeof line === "number" && Number.isSafeInteger(line) && line > 0 ? { line } : {}),
    });
  }
  return findings;
}

export function findingsFromSecretScan(files: { path: string; text: string }[]): Finding[] {
  if (!Array.isArray(files)) return [];
  const findings: Finding[] = [];
  for (const file of files) {
    if (!nonBlank(file?.path) || typeof file.text !== "string") continue;
    for (const { line, kind } of findSecrets(file.text)) {
      const hash = createHash("sha256").update(`${file.path}${line}${kind}`).digest("hex");
      findings.push({
        key: `secret-scan:${hash.slice(0, 16)}`,
        source: "secret-scan",
        kind: "secret",
        severity: "high",
        rule: kind,
        message: `Possible ${kind} credential detected.`,
        file: file.path.replaceAll("\\", "/"),
        line,
      });
    }
  }
  return findings;
}

export function taskKeyFor(repoId: string, finding: Finding): string {
  // Encode the pair unambiguously even when both identifiers contain colons.
  return `repair:${JSON.stringify([repoId, finding.key])}`;
}
