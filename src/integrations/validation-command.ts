import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ValidationResult } from "../contracts.ts";
import { redact } from "../redact.ts";
import { assertAllowedCommand } from "../security/guards.ts";
import { childEnvironment, type CommandRunner } from "./command.ts";

const WINDOWS = process.platform === "win32";
const LIMIT = 64 * 1024;

function environment(home: string) {
  const env = childEnvironment(process.env);
  const dirs = (env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir) && !/node_modules/i.test(dir));
  return {
    PATH: [path.dirname(process.execPath), ...dirs].join(path.delimiter),
    ...(WINDOWS ? { SYSTEMROOT: env.SYSTEMROOT, WINDIR: env.WINDIR, COMSPEC: env.COMSPEC, PATHEXT: env.PATHEXT } : {}),
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMPDIR: home, TMP: home, TEMP: home,
    CI: "true", npm_config_ignore_scripts: "true", npm_config_update_notifier: "false",
    npm_config_audit: "false", npm_config_fund: "false", npm_config_cache: path.join(home, "cache"),
    npm_config_userconfig: path.join(home, "user.npmrc"), npm_config_globalconfig: path.join(home, "global.npmrc"),
  };
}

async function killTree(child: ChildProcess, env: NodeJS.ProcessEnv) {
  if (!child.pid) return;
  if (!WINDOWS) {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    return;
  }
  if (child.exitCode !== null || child.signalCode !== null) return;
  const args = ["/pid", String(child.pid), "/T", "/F"];
  assertAllowedCommand("taskkill", args, child);
  const taskkill = path.join(env.SYSTEMROOT!, "System32", "taskkill.exe");
  await new Promise<void>((resolve, reject) => {
    execFile(taskkill, args, { env, shell: false, windowsHide: true, timeout: 5000 }, (error) => {
      if (error) {
        child.kill("SIGKILL");
        reject(new Error("Could not terminate validation process tree"));
      } else resolve();
    });
  });
}

// npm.cmd requires a shell. Use the installed CLI with the current Node binary instead.
// execFile does not forward detached, so start a separate process group via setsid on Linux.
const execute: CommandRunner = (_name, args, { cwd, env, signal, maxBuffer }) => new Promise((resolve, reject) => {
  const bin = path.dirname(process.execPath);
  const cli = WINDOWS ? path.join(bin, "node_modules/npm/bin/npm-cli.js") : fs.realpathSync(path.join(bin, "npm"));
  const file = WINDOWS ? process.execPath : "/usr/bin/setsid";
  const argv = WINDOWS ? [cli, ...args] : [process.execPath, cli, ...args];
  const child = execFile(file, argv, { cwd, env, windowsHide: true, shell: false, encoding: "utf8" });
  child.stdin?.end();
  let stdout = "";
  // Replace execFile's collectors: maxBuffer would kill npm alone, orphaning its test children.
  for (const stream of [child.stdout, child.stderr]) {
    stream?.removeAllListeners("data");
    stream?.on("data", (chunk: string) => {
      if (args[0] !== "audit" || stream === child.stdout) stdout = (stdout + chunk).slice(-maxBuffer - 1);
    });
  }
  const stop = () => {
    void killTree(child, env).finally(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }).then(() => resolve({ stdout, code: 1 }), reject);
  };
  signal?.addEventListener("abort", stop, { once: true });
  child.once("error", reject);
  child.once("close", (code) => {
    signal?.removeEventListener("abort", stop);
    if (!signal?.aborted) resolve({ stdout, code: code ?? 1 });
  });
});

/** Audit exit 1 means vulnerabilities or failure. Require a complete report, not a log tail. */
export async function npmAudit(cwd: string, signal: AbortSignal, runner: CommandRunner = execute) {
  const args = ["audit", "--json"];
  assertAllowedCommand("npm", args);
  signal.throwIfAborted();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-audit-"));
  const maxBuffer = 4 * 1024 * 1024;
  try {
    const result = await runner("npm", args, {
      cwd, env: { ...environment(home), npm_config_audit: "true" }, shell: false, timeout: 60_000,
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), maxBuffer, killSignal: "SIGKILL",
    });
    if ((result.code === undefined || result.code === 0 || result.code === 1) && result.stdout.length <= maxBuffer) {
      const report = JSON.parse(result.stdout);
      if (!report?.error && report?.vulnerabilities && typeof report.vulnerabilities === "object"
          && !Array.isArray(report.vulnerabilities)) return report as unknown;
    }
  } catch { /* No parser excerpts or child output in checkpoints. */ }
  finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); }
  throw new Error("npm audit failed or returned an invalid report");
}

function tail(text: string) {
  // Drop a partial first line rather than exposing the suffix of a clipped credential.
  if (text.length > LIMIT) text = text.slice(-LIMIT).replace(/^[^\r\n]*/, "");
  return redact(text).replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").slice(-40).join("\n");
}

export async function runValidationCommand(
  cwd: string, args: readonly string[], timeout: number, signal: AbortSignal, runner: CommandRunner = execute,
): Promise<ValidationResult & { reason?: string }> {
  assertAllowedCommand("npm", args);
  signal.throwIfAborted();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-validation-"));
  const started = Date.now();
  const command = redact(["npm", ...args].join(" "));
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, timeout);
  try {
    const pending = runner("npm", args, {
      cwd, env: environment(home), shell: false, timeout, signal: controller.signal, maxBuffer: LIMIT, killSignal: "SIGKILL",
    });
    // The real runner awaits bounded tree cleanup. An injected runner may ignore cancellation.
    const result = runner === execute ? await pending : await Promise.race([pending, new Promise<Awaited<ReturnType<CommandRunner>>>((resolve) => {
      const cancel = () => resolve({ stdout: "" });
      if (controller.signal.aborted) cancel();
      else controller.signal.addEventListener("abort", cancel, { once: true });
    })]);
    const code = result.code === undefined ? 0 : result.code;
    const exitCode = controller.signal.aborted || !Number.isSafeInteger(code) ? null : code;
    const output = result.stderr ? `${result.stdout}\n${result.stderr}` : result.stdout;
    return {
      passed: exitCode === 0, command, exitCode, durationMs: Date.now() - started, tail: tail(output),
      ...(controller.signal.aborted ? { reason: signal.aborted ? "Validation cancelled" : `Timed out after ${timeout} ms` } : {}),
    };
  } catch {
    const reason = controller.signal.aborted ? "Validation stopped but process tree shutdown failed" : "Validation command could not run";
    return { passed: false, command, exitCode: null, durationMs: Date.now() - started, tail: "", reason };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
