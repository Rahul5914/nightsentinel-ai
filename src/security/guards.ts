import type { ChildProcess } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";
import { TOKEN_PATTERNS } from "../redact.ts";

/** Resolve a repository path under a trusted root, even if the file does not exist yet. */
export function safePath(root: string, relative: string): string {
  if (relative.includes("\0") || path.win32.isAbsolute(relative) || /^[a-z]:/i.test(relative)) {
    throw new Error("Expected a relative path without NUL bytes");
  }
  const parts = relative.split(/[\\/]/);
  // Windows also treats trailing dots/spaces and alternate streams as aliases.
  if (parts.some((part) => /^\.git[. ]*(?::|$)/i.test(part))) {
    throw new Error("Git metadata is off limits");
  }
  const base = path.resolve(root);
  const target = path.resolve(base, parts.join(path.sep));
  const fromRoot = path.relative(base, target);
  if (fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    throw new Error("Path escapes the repository");
  }
  // Lexical containment alone misses links to other trees, including dangling links.
  let current = base;
  for (const part of fromRoot.split(path.sep)) {
    current = path.join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) break;
    if (entry.isSymbolicLink()) throw new Error("Repository path crosses a symbolic link");
  }
  return target;
}

const GIT = new Set(["status", "diff", "log", "rev-parse", "ls-files", "fetch", "worktree", "checkout", "branch", "add", "commit", "push"]);
const NPM = new Set(["test", "ci", "audit", "run"]);
const UNSAFE_ARGUMENT = /[;&|`$\r\n\u2028\u2029]/;

function allowedPush(args: readonly string[]): boolean {
  const [, remote = "", branch = ""] = args;
  return args.length === 3 && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(remote)
    && /^nightsentinel\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(branch)
    && !branch.includes("..") && !branch.endsWith(".") && !branch.endsWith(".lock");
}

function allowedGit(args: readonly string[]): boolean {
  const [subcommand = "", ...options] = args;
  if (subcommand === "remote") {
    return options[0] === "get-url" && options.at(-1) === "origin" && options.at(-2) === "--all"
      && (options.length === 3 || (options.length === 4 && options[1] === "--push"));
  }
  if (!GIT.has(subcommand)) return false;
  // Reject force even in short option bundles. Never let a read-only log redirect to a file.
  if (options.some((arg) => /^(?:--force|-[a-zA-Z]*f|--output(?:=|$))/.test(arg))) return false;
  switch (subcommand) {
    case "push":
      return allowedPush(args);
    case "fetch":
      // Only fetch and push take refspecs. Colons in commit messages and drive paths are data.
      return !options.some((arg) => /:|^\+|^--(?:upload-pack|exec)/.test(arg));
    case "branch":
      return !options.some((arg) => /^-[a-zA-Z]*[dDmMC]|^--(?:del|move)/.test(arg));
    case "commit":
      return !options.includes("--amend");
    case "checkout":
    case "worktree":
      return !options.some((arg) => /^-[a-zA-Z]*B/.test(arg));
    default:
      return true;
  }
}

/** Validate the argument array passed to execFile. Never include untrusted arguments in errors. */
export function assertAllowedCommand(command: string, args: readonly string[], child?: ChildProcess): void {
  if (command === "tirion") return;
  // Only the validator holding the live subprocess can request this exact tree shutdown.
  if (command === "taskkill" && child?.pid && child.pid > 0 && child.exitCode === null && child.signalCode === null
      && args.length === 4 && args[0] === "/pid" && args[1] === String(child.pid) && args[2] === "/T" && args[3] === "/F") return;
  if (args.some((arg) => UNSAFE_ARGUMENT.test(arg))) throw new Error("Unsafe command argument");
  if (command === "git" && allowedGit(args)) return;
  if (command === "npm" && NPM.has(args[0] ?? "")) return;
  throw new Error("Command is not on the allowlist");
}

export function wrapUntrusted(label: string, text: string): string {
  const source = label.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const body = text.replace(/<(?=\/untrusted\b)/gi, "&lt;");
  return `<untrusted source="${source}">\n${body}\n</untrusted>`;
}

const INSTRUCTIONS = [
  /^[ \t]*system[ \t]*:/im,
  /\b(?:ignore|disregard)\s+(?:(?:all|any|the)\s+)*(?:previous|prior|above)\s+instructions?\b/i,
  /\byou\s+are\s+now\b/i,
  /\b(?:disable|bypass|skip|remove|turn\s+off)\s+(?:(?:all|the|security|safety|quality|ci)\s+)*(?:checks?|gates?|tests?|validation|guardrails?)\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return INSTRUCTIONS.some((pattern) => pattern.test(text));
}

/** One finding per token kind per line. No matched text or environment values leave the scanner. */
export function findSecrets(text: string): { line: number; kind: string }[] {
  const findings: { line: number; kind: string }[] = [];
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    for (const { kind, pattern } of TOKEN_PATTERNS) {
      // search ignores the shared global pattern's lastIndex, including on consecutive lines.
      if (line.search(pattern) !== -1) findings.push({ line: index + 1, kind });
    }
  }
  return findings;
}
