# Step 02: findings and triage

Follow `tirion/RULES.md`. Types are in `src/contracts.ts`.

## Build

`src/agents/findings.ts`:

- `findingsFromNpmAudit(auditJson: unknown): Finding[]` parses `npm audit --json` output
  (`vulnerabilities` map). Severity `moderate` becomes `medium`. `fixedIn` is
  `fixAvailable.version` when `fixAvailable` is an object. Key: `dependency-audit:<package>`.
- `findingsFromSonarIssues(issues: unknown[]): Finding[]` maps SonarQube issue objects
  (`key`, `rule`, `severity`, `type`, `message`, `component`, `line`). `file` is the part of
  `component` after the first `:`. Severity map: BLOCKER critical, CRITICAL high, MAJOR medium,
  MINOR low, INFO info. Key: `sonar:<issue key>`.
- `findingsFromSecretScan(files: { path: string; text: string }[]): Finding[]` using `findSecrets`.
  Key: `secret-scan:<sha256 of path + line + kind, first 16 hex>`. The message must not contain
  the secret.
- `taskKeyFor(repoId: string, finding: Finding): string` is the queue idempotency key. It depends
  only on `repoId` and `finding.key`.
- Tolerate malformed input: return what can be parsed, never throw on unknown shapes.

`src/agents/triage.ts`:

- `triage(findings: readonly Finding[]): TriageDecision[]`, deterministic, sorted by priority
  (highest first; severity is the main factor).
- `needs-human` when: the message `looksLikeInjection`; kind is `secret`; severity is `critical`;
  a dependency has no `fixedIn`; kind is `security-hotspot`. Otherwise `auto-fix`.
- Every decision has a one-sentence `reason` written for a person.

This deterministic policy is the safety floor. Step 07 adds a model-backed Omega agent that may
only move a finding from `auto-fix` to `needs-human`, never the other way.

## Acceptance

```
npm run accept -- acceptance/02-findings-triage.test.ts
npm run check
```

Add `test/findings.test.ts` with malformed-input cases and the secret-scan mapping.
