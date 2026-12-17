import fs from "node:fs";
import type { ValidationResult } from "../contracts.ts";
import type { CommandRunner } from "../integrations/command.ts";
import { runValidationCommand } from "../integrations/validation-command.ts";
import { NonRetryableError, type StepDef } from "../kernel/pipeline.ts";
import { Ledger, type JsonObject } from "../kernel/store.ts";
import { redact } from "../redact.ts";
import { assertAllowedCommand, safePath } from "../security/guards.ts";
import { repairSlug } from "./repair.ts";
import { validationTrees } from "./repair-worktree.ts";

export interface ValidationDeps {
  targetRepo: string;
  dataDir: string;
  ledger?: Ledger;
  env?: NodeJS.ProcessEnv;
  runner?: CommandRunner;
}

export class ValidationFailure extends NonRetryableError {
  override readonly output: ValidationResult & JsonObject;

  constructor(reason: string, result: ValidationResult, findingKey: string, needsHuman = false) {
    super(`${needsHuman ? "needs-human: " : ""}${reason}`);
    this.output = { ...result, findingKey, reason, ...(needsHuman ? { verdict: "needs-human" } : {}) };
  }
}

function testArgs(raw: string) {
  const [name, ...args] = raw.trim().split(/[ \t]+/);
  try {
    assertAllowedCommand(name!, args);
    // The shared allowlist also admits Git, Tirion and npm options that can skip tests or change cwd.
    const rest = args.slice(args[0] === "run" ? 2 : 1);
    if (name === "npm" && raw.length <= 1024 && !/[\x00-\x1f\u2028\u2029]/.test(raw) && redact(raw) === raw
        && (args[0] === "test" || (args[0] === "run" && /^[\w][\w:.-]*$/.test(args[1] ?? "")))
        && (!rest.length || (rest[0] === "--" && rest.slice(1).every((arg) => /^[\w.:-]+$/.test(arg))))) return args;
  } catch { /* Do not include configured arguments in a refusal. */ }
  throw new NonRetryableError("NS_TEST_COMMAND is not on the validation allowlist");
}

function hasScript(cwd: string, name: string) {
  const file = safePath(cwd, "package.json");
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return false;
  if (entry.isFile() && entry.nlink === 1 && entry.size <= 1_048_576) {
    try {
      const script = JSON.parse(fs.readFileSync(file, "utf8"))?.scripts?.[name];
      return typeof script === "string" && Boolean(script.trim());
    } catch { /* Never expose a JSON parser excerpt. */ }
  }
  throw new NonRetryableError("Invalid or unsafe package.json for validation");
}

type Tree = Awaited<ReturnType<typeof validationTrees>>["repair"];

export function validateStep(deps: ValidationDeps): StepDef {
  const env = deps.env ?? process.env;
  const timeout = Number(env.NS_TEST_TIMEOUT_MS?.trim() || 600_000);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 7_200_000) {
    throw new NonRetryableError("NS_TEST_TIMEOUT_MS must be an integer between 1 and 7200000");
  }
  return {
    id: "validate", agent: "validator",
    // Up to two installs and two suites, plus bounded Git checks and tree shutdown.
    timeoutMs: 4 * timeout + 120_000,
    async run({ previous, task, signal }) {
      const args = testArgs(env.NS_TEST_COMMAND?.trim() ? env.NS_TEST_COMMAND : "npm test");
      const command = ["npm", ...args].join(" ");
      const script = args[0] === "run" ? args[1]! : "test";
      const { findingKey, branch, changed, commit } = previous.repair ?? {};
      const finding = (task.payload.finding ?? task.payload) as JsonObject;
      if (typeof findingKey !== "string" || !findingKey.trim() || redact(findingKey) !== findingKey || finding.key !== findingKey
          || changed !== true || branch !== `nightsentinel/fix-${repairSlug(findingKey)}` || typeof commit !== "string"
          || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
        throw new NonRetryableError("Validation requires a matching committed repair");
      }
      const { repair, parent, openBase } = await validationTrees(deps.targetRepo, deps.dataDir, repairSlug(findingKey), commit, signal);
      const ledger = deps.ledger ?? new Ledger(deps.dataDir);
      const unavailable = { passed: false, command: "", exitCode: null, durationMs: 0, tail: "" };
      if (!hasScript(repair.cwd, script)) {
        throw new ValidationFailure(`No ${script} script in package.json; no test command available`, unavailable, findingKey, true);
      }

      async function run(tree: Tree) {
        if (!fs.existsSync(safePath(tree.cwd, "node_modules"))) {
          const install = await runValidationCommand(tree.cwd, ["ci", "--ignore-scripts"], timeout, signal, deps.runner);
          if (!install.passed) return install;
          await tree.verifyCommit();
        }
        const result = await runValidationCommand(tree.cwd, args, timeout, signal, deps.runner);
        if (result.passed) await tree.verifyCommit();
        return result;
      }

      // Save baseline evidence before testing the fix, even if validation subsequently fails.
      const cached = ledger.all().find((entry) => entry.step === "validate_base" && entry.phase === "completed"
        && entry.output?.commit === parent && entry.output.command === command && entry.output.timeoutMs === timeout)?.output;
      let base: ValidationResult;
      if (cached && typeof cached.passed === "boolean" && typeof cached.exitCode === "number"
          && typeof cached.durationMs === "number" && typeof cached.tail === "string") {
        base = { passed: cached.passed, command, exitCode: cached.exitCode, durationMs: cached.durationMs, tail: cached.tail };
      } else {
        const tree = await openBase();
        if (!hasScript(tree.cwd, script)) throw new ValidationFailure("No test script on base commit", unavailable, findingKey, true);
        const result = await run(tree);
        signal.throwIfAborted();
        if (result.command !== command || result.exitCode === null) {
          throw new ValidationFailure(`Base validation unavailable: ${result.reason ?? "install failed"}`, result, findingKey, true);
        }
        base = result;
        ledger.append({ taskId: task.id, step: "validate_base", agent: "validator", phase: "completed",
          output: { ...base, commit: parent, timeoutMs: timeout } });
      }
      if (base.passed !== true || base.exitCode !== 0) {
        throw new ValidationFailure("Tests already fail on the base commit", base, findingKey, true);
      }
      // The base suite ran project code with access to the shared Git repository.
      if (!cached) await repair.verifyCommit();
      const result = await run(repair);
      if (!result.passed) {
        const reason = result.reason ?? (result.command === command ? "Repair tests failed" : "Dependency installation failed");
        throw new ValidationFailure(reason, result, findingKey);
      }
      return { ...result };
    },
  };
}
