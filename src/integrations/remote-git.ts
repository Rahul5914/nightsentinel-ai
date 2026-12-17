import { NonRetryableError } from "../kernel/pipeline.ts";
import { childEnvironment, runCommand, type CommandRunner } from "./command.ts";

/** Only the configured clone's origin. Git authentication is independent of API credentials. */
export async function remoteGit(cwd: string, repoId: string, operation: "fetch" | "push", ref: string, signal: AbortSignal, runner?: CommandRunner) {
  const args = operation === "fetch" ? ["fetch", "--no-tags", "origin", ref] : ["push", "origin", ref];
  const env = {
    ...childEnvironment(process.env), GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "4", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "push.followTags", GIT_CONFIG_VALUE_1: "false",
    GIT_CONFIG_KEY_2: "remote.origin.mirror", GIT_CONFIG_VALUE_2: "false",
    GIT_CONFIG_KEY_3: "push.recurseSubmodules", GIT_CONFIG_VALUE_3: "no",
  };
  // Inspect the effective push URL separately: a clone can have a different pushurl, or several.
  const inspect = ["remote", "get-url", ...(operation === "push" ? ["--push"] : []), "--all", "origin"];
  const origin = await runCommand("git", inspect, { cwd, env, signal, timeout: 10_000 }, runner);
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)\/?$/i.exec(origin.stdout.trim());
  const expected = repoId.toLowerCase();
  const actual = match?.[1]?.toLowerCase();
  if (origin.code || !actual || (actual !== expected && actual !== `${expected}.git`)) {
    throw new NonRetryableError(`Refusing Git ${operation}: expected a single matching GitHub origin without credentials`);
  }
  const result = await runCommand("git", args, { cwd, env, signal, timeout: 60_000 }, runner);
  if (result.code !== 0) throw new Error(`Git ${operation} failed or timed out`);
}
