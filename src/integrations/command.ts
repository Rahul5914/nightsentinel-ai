import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { envSecrets } from "../redact.ts";
import { assertAllowedCommand } from "../security/guards.ts";

interface CommandOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  signal?: AbortSignal;
  maxBuffer: number;
  shell: false;
  killSignal: "SIGKILL";
}

export type CommandRunner = (
  command: string, args: readonly string[], options: CommandOptions,
) => Promise<{ stdout: string; code?: number; stderr?: string }>;

/** No inherited Git overrides, credential helpers, runtime injection flags or service tokens. */
export function childEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const secrets = envSecrets(source);
  const names = /^(PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_DATA_HOME|TIRION_HOME)$/i;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value && names.test(key) && !secrets.some((secret) => value.includes(secret))) env[key.toUpperCase()] = value;
  }
  return env;
}

// Resolve only on absolute PATH entries. In particular Windows must not prefer a git.exe or
// tirion.exe planted in the checkout over the installed program.
function executable(command: string, env: NodeJS.ProcessEnv): string {
  const name = process.platform === "win32" ? `${command}.exe` : command;
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (path.isAbsolute(dir) && existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  throw new Error(`${command} not found on PATH`);
}

const execute: CommandRunner = (command, args, options) => new Promise((resolve, reject) => {
  const child = execFile(executable(command, options.env), args, {
    ...options, windowsHide: true, encoding: "utf8",
  }, (error, stdout) => {
    if (error) reject(error);
    else resolve({ stdout });
  });
  // Tirion reads piped stdin before processing --prompt. No input is ever supplied there.
  child.stdin?.end();
});

export async function runCommand(
  command: "git" | "tirion", args: readonly string[], options: Pick<CommandOptions, "cwd" | "env" | "timeout" | "signal"> & { maxBuffer?: number },
  runner: CommandRunner = execute,
) {
  assertAllowedCommand(command, args);
  options.signal?.throwIfAborted();
  try {
    const result = await runner(command, args, { ...options, shell: false, killSignal: "SIGKILL", maxBuffer: options.maxBuffer ?? 1_048_576 });
    options.signal?.throwIfAborted();
    // Injectable runners may report a signalled exit (null), not a successful exit (0).
    const code = result.code === undefined ? 0 : result.code;
    return { code: Number.isSafeInteger(code) ? code : 1, stdout: result.stdout };
  } catch (error) {
    // Never propagate execFile's command line, output, or cause into the workflow/ledger.
    options.signal?.throwIfAborted();
    const failure = error as { code?: unknown; killed?: boolean } | null;
    const code = failure?.killed ? 143 : typeof failure?.code === "number" && failure.code > 0 ? failure.code : 1;
    return { code, stdout: "" };
  }
}
