/**
 * Secret redaction for anything that is logged, stored in the ledger or shown on the dashboard.
 * Two layers: known token shapes, and the literal values of secret-looking environment variables.
 */

const REDACTED = "[REDACTED]";

/** Token shapes. Each pattern is linear-time: one fixed prefix followed by one character class. */
export const TOKEN_PATTERNS = [
  { kind: "github-classic", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,255}\b/g },
  { kind: "github-fine-grained", pattern: /\bgithub_pat_\w{20,255}\b/g },
  { kind: "sonarqube", pattern: /\bsq[pua]_[a-f0-9]{40}\b/g },
  { kind: "sk-key", pattern: /\bsk-[A-Za-z0-9_-]{20,255}\b/g },
  { kind: "aws-access-key-id", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "bearer", pattern: /\bBearer [A-Za-z0-9._~+/-]{16,2048}=*/g },
] as const;

/** `password=...`, `api_key: ...`, `token = "..."`: keep the name, hide the value. */
const ASSIGNMENT = /\b([\w-]{0,64}(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)|pass)(["']?\s{0,8}[:=]\s{0,8})(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;"']+)/gi;
const SENSITIVE_FIELD = /(?:password|passwd|secret|token|api[-_]?key|authorization|cookie|private[-_]?key)$/i;

const SECRET_ENV_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY/i;
const MIN_ENV_SECRET_LENGTH = 8;

/** The values of environment variables whose names look like secrets, longest first. */
export function envSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const values: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= MIN_ENV_SECRET_LENGTH && SECRET_ENV_NAME.test(name)) {
      values.push(value);
    }
  }
  return values.sort((a, b) => b.length - a.length);
}

export function redact(text: string, secrets: readonly string[] = envSecrets()): string {
  let out = text;
  for (const secret of secrets) {
    out = out.split(secret).join(REDACTED);
  }
  for (const { pattern } of TOKEN_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  return out.replace(/(https?:\/\/)[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/([?&](?:auth|key)=)[^&#\s]+/gi, "$1[REDACTED]")
    .replace(/\b(?:Basic|Bearer)\s+[\w.~+/=-]+/gi, REDACTED)
    .replace(ASSIGNMENT, (_match, name: string, sep: string) => `${name}${sep}${REDACTED}`);
}

/** Redact JSON-like values, including credentials in keys and sensitive string fields. */
export function redactDeep<T>(value: T, secrets: readonly string[] = envSecrets()): T {
  if (typeof value === "string") {
    return redact(value, secrets) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, secrets)) as T;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      redact(key, secrets), SENSITIVE_FIELD.test(key) && typeof item === "string" ? REDACTED : redactDeep(item, secrets),
    ])) as T;
  }
  return value;
}
