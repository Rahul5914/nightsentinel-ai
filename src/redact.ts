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
const ASSIGNMENT = /\b(pass(?:word|wd)?|secret|token|api[_-]?key)(\s{0,3}[:=]\s{0,3})(["']?)[^\s"',;]{6,512}\3/gi;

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
  return out.replace(ASSIGNMENT, (_match, name: string, sep: string) => `${name}${sep}${REDACTED}`);
}

/** Redacts every string inside a JSON-like value. Keys are kept. */
export function redactDeep<T>(value: T, secrets: readonly string[] = envSecrets()): T {
  if (typeof value === "string") {
    return redact(value, secrets) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item, secrets)) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactDeep(item, secrets);
    }
    return out as T;
  }
  return value;
}
