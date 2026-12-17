import path from "node:path";
import type { StepUsage } from "../contracts.ts";
import { NonRetryableError } from "../kernel/pipeline.ts";
import { envSecrets, redact } from "../redact.ts";
import { childEnvironment, runCommand, type CommandRunner } from "./command.ts";

export interface TirionOptions {
  cwd: string;
  prompt: string;
  timeoutSec: number;
  allowNetwork?: boolean;
  signal?: AbortSignal;
  runner?: CommandRunner;
  /** Opt in to one environment-backed model provider instead of Tirion's own sign-in. */
  providerKeyEnv?: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY";
  env?: NodeJS.ProcessEnv;
}

export class ProviderDisconnected extends Error {
  override readonly name = "ProviderDisconnected";
  readonly retryable = true;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function usageOf(value: unknown): StepUsage | undefined {
  if (value == null) return undefined;
  if (!record(value)) throw new NonRetryableError("Malformed Tirion usage");
  // The last turn is not the session total. Don't invent a total for incomplete accounting.
  if (value.session == null && value.session_incomplete != null) return undefined;
  const total = value.session ?? value.turn ?? value;
  if (!record(total)) throw new NonRetryableError("Malformed Tirion usage");
  const cost = record(total.cost) ? total.cost : total;
  const tokensIn = cost.input_tokens ?? total.input_tokens ?? total.tokens_in ?? total.tokensIn;
  const tokensOut = cost.output_tokens ?? total.output_tokens ?? total.tokens_out ?? total.tokensOut;
  const micros = cost.estimated_usd_micros;
  if (micros != null && (typeof micros !== "number" || !Number.isSafeInteger(micros) || micros < 0)) {
    throw new NonRetryableError("Malformed Tirion usage");
  }
  const usd = total.cost_usd ?? total.costUsd ?? (typeof micros === "number" ? micros / 1_000_000 : undefined);
  if (tokensIn == null && tokensOut == null && usd == null) return undefined;
  const usage = { tokensIn: tokensIn ?? 0, tokensOut: tokensOut ?? 0, costUsd: usd ?? 0 };
  for (const [key, n] of Object.entries(usage)) {
    if (typeof n !== "number" || n < 0 || !Number.isFinite(n) || (key !== "costUsd" && !Number.isSafeInteger(n))) {
      throw new NonRetryableError("Malformed Tirion usage");
    }
  }
  return usage as StepUsage;
}

function parseResult(stdout: string, secrets: string[]) {
  const invalid = new NonRetryableError("Invalid Tirion result-json");
  let result: unknown;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw invalid;
  }
  if (!record(result) || typeof result.final_text !== "string"
      || (result.exit_code !== undefined && result.exit_code !== 0)
      || (result.exit_classification !== undefined && result.exit_classification !== "success")) throw invalid;
  const outcome = record(result.outcome) ? result.outcome.status : result.outcome;
  if (outcome !== "completed" && outcome !== "done" && outcome !== "success") throw invalid;
  const sessionId = result.session_id;
  if (sessionId != null && (typeof sessionId !== "string" || !/^[\w.-]{1,128}$/.test(sessionId))) throw invalid;
  const usage = usageOf(result.usage);
  return {
    finalText: redact(result.final_text, secrets), outcome,
    ...(sessionId ? { sessionId: redact(sessionId, secrets) } : {}),
    ...(usage ? { usage } : {}),
  };
}

const TOOLS = ["read_slice", "grep", "glob", "definition_search", "apply_patch", "write_file"];

export async function runTirion(options: TirionOptions) {
  const { timeoutSec, signal, providerKeyEnv, env: source = process.env } = options;
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 7_200) {
    throw new NonRetryableError("Invalid Tirion timeout");
  }
  const env = childEnvironment(source);
  const secrets = envSecrets(source);
  // envSecrets intentionally ignores very short values; explicit credential inputs never
  // belong in argv even when a deployment uses a short placeholder.
  for (const name of ["SONAR_TOKEN", "GITHUB_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
    const value = source[name];
    if (value && value.length < 8) secrets.push(value);
  }
  if (providerKeyEnv === "OPENAI_API_KEY" || providerKeyEnv === "ANTHROPIC_API_KEY") {
    const key = source[providerKeyEnv];
    if (key && key !== source.SONAR_TOKEN && key !== source.GITHUB_TOKEN) env[providerKeyEnv] = key;
  }
  const cwd = path.resolve(options.cwd);
  const prompt = redact(options.prompt, secrets);
  if (!prompt.trim() || prompt.length > 16_000 || prompt.includes("\0") || /^\s*(?:[!@/]|-\s*$)/.test(prompt)
      || redact(cwd, secrets) !== cwd) throw new NonRetryableError("Unsafe Tirion arguments");
  const args = [
    "--prompt", prompt, "--cd", cwd, "--format", "result-json", "--timeout", String(timeoutSec),
    "--prompt-permission-mode", "fail-on-ask", "--access", "workspace", "--mode", "build",
    "--ephemeral", "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "12", "--shell-sandbox", "required",
    ...TOOLS.flatMap((tool) => ["--allow-tool", tool]),
  ];
  if (options.allowNetwork === true) args.push("--allow-network");
  // Give the CLI a short grace period to emit its terminal record before the OS-level kill.
  const { code, stdout } = await runCommand("tirion", args, { cwd, env, signal, timeout: timeoutSec * 1000 + 2_000 }, options.runner);
  switch (code) {
    case 0: return parseResult(stdout, secrets);
    case 75: throw new ProviderDisconnected("Tirion provider connection lost (75)");
    case 143: throw new NonRetryableError("Tirion timed out (143)");
    default: throw new NonRetryableError(`Tirion failed (exit ${code})`);
  }
}
