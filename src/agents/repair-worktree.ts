import fs from "node:fs";
import path from "node:path";
import { childEnvironment, runCommand } from "../integrations/command.ts";
import { NonRetryableError } from "../kernel/pipeline.ts";
import { redact } from "../redact.ts";
import { findSecrets, safePath } from "../security/guards.ts";

function refuse(reason: string): never {
  throw new NonRetryableError(`Repair refused: ${reason}`);
}

function gitAt(cwd: string, signal: AbortSignal) {
  const env = {
    ...childEnvironment(process.env), GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1",
    GIT_AUTHOR_NAME: "NightSentinel", GIT_AUTHOR_EMAIL: "nightsentinel@localhost",
    GIT_COMMITTER_NAME: "NightSentinel", GIT_COMMITTER_EMAIL: "nightsentinel@localhost",
    // Avoid inherited filters, hooks, filesystem monitors and implicit object downloads.
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_COUNT: "4", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "core.fsmonitor", GIT_CONFIG_VALUE_1: "false",
    GIT_CONFIG_KEY_2: "commit.gpgSign", GIT_CONFIG_VALUE_2: "false",
    GIT_CONFIG_KEY_3: "gc.auto", GIT_CONFIG_VALUE_3: "0",
  };
  return async (...args: string[]) => {
    const { code, stdout } = await runCommand("git", args, { cwd, signal, timeout: 30_000, env });
    if (code !== 0) refuse(`Git ${args[0]} failed or exceeded its limit`);
    return stdout;
  };
}

type Git = ReturnType<typeof gitAt>;

async function identity(git: Git, cwd: string) {
  const [top, common, head, ref] = (await git("rev-parse", "--show-toplevel", "--path-format=absolute",
    "--git-common-dir", "HEAD", "--symbolic-full-name", "HEAD")).trimEnd().split(/\r?\n/);
  if (!top || !common || !head || !ref || path.relative(cwd, top) !== "") refuse("not a repository root");
  return { common: fs.realpathSync(common), head, ref };
}

const CONFIG = /^(?:sonar-project.*|jenkinsfile.*|azure-pipelines.*|dockerfile.*|makefile|package(?:-lock)?\.json|npm-shrinkwrap\.json|.*config(?:\..*)?|.*\.(?:ini|toml|conf|ya?ml|properties|lock))$/i;
const MANIFEST = /^(?:requirements.*\.txt|setup\.py|pipfile|go\.(?:mod|sum)|pom\.xml|.*\.gradle(?:\.kts)?|composer\.json|gemfile|deno\.jsonc?)$/i;
const TEST = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:spec|test)\.[\w]+$/i;

function checkFile(cwd: string, file: string, flagged: string) {
  const parts = file.split("/");
  if (redact(file) !== file || /[\\:;&|`$\x00-\x1f\u2028\u2029\ufffd]/.test(file)
      || parts.some((s) => !s || s.startsWith(".") || /[. ]$/.test(s))) {
    refuse("unsafe file path");
  }
  if (parts.some((s) => CONFIG.test(s) || MANIFEST.test(s) || /^(?:ci|workflows|node_modules|config)$/i.test(s))) {
    refuse("workflow or config file");
  }
  if (file !== flagged && !TEST.test(file)) refuse("outside the flagged file and tests");
  return regularFile(cwd, file);
}

function regularFile(cwd: string, file: string) {
  let target: string;
  try {
    target = safePath(cwd, file);
  } catch {
    refuse("unsafe file path or symbolic link");
  }
  const entry = fs.lstatSync(target, { throwIfNoEntry: false });
  if (entry && (!entry.isFile() || entry.nlink !== 1)) refuse("not an isolated regular file");
  return entry;
}

async function inspect(git: Git, cwd: string, flagged: string, revisions: string[]) {
  const diff = ["diff", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];
  const stats = await git(...diff, "--numstat", "-z", ...revisions, "--");
  const filesChanged: string[] = [];
  let linesChanged = 0;
  for (const row of stats.split("\0").filter(Boolean)) {
    const match = /^(\d+)\t(\d+)\t([^\t\r\n]+)$/.exec(row);
    if (!match) refuse("binary or malformed diff");
    const file = match[3]!;
    checkFile(cwd, file, flagged);
    filesChanged.push(file);
    linesChanged += Number(match[1]) + Number(match[2]);
  }
  if (filesChanged.length > 3 || linesChanged > 60) refuse("diff exceeds 3 files or 60 lines");
  if (filesChanged.length && !filesChanged.includes(flagged)) refuse("flagged file not changed");
  const patch = await git(...diff, "--patch", ...revisions, "--");
  if (findSecrets(patch).length || redact(patch) !== patch) refuse("possible secret in diff");
  if (/^(?:old mode|new mode|new file mode (?!100644)|deleted file mode (?!100[67]))/m.test(patch)) refuse("file mode change");
  return { filesChanged, linesChanged };
}

const statusArgs = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"];

function worktreePath(dataDir: string, relative: string) {
  const data = path.resolve(dataDir);
  const root = path.parse(data).root;
  try {
    // Check existing ancestors before mkdir can follow a junction into another checkout.
    safePath(root, path.relative(root, data));
    return safePath(data, relative);
  } catch {
    refuse("unsafe worktree path");
  }
}

function linkedTree(source: Git, common: string, cwd: string, signal: AbortSignal, branch?: string) {
  const git = gitAt(cwd, signal);
  async function verify() {
    const trees = await source("worktree", "list", "--porcelain", "-z");
    const registered = trees.split("\0\0").some((tree) => {
      const [root, , ref] = tree.split("\0");
      return root?.startsWith("worktree ") && path.relative(cwd, root.slice(9)) === ""
        && ref === (branch ? `branch refs/heads/${branch}` : "detached");
    });
    // Do not even run Git inside a substituted checkout. Check the back-pointer as well as
    // the source's registration: a replaced .git file could select a different index/config.
    const dotGit = path.join(cwd, ".git");
    const entry = fs.lstatSync(dotGit, { throwIfNoEntry: false });
    if (!registered || path.relative(cwd, fs.realpathSync(cwd)) !== "" || !entry?.isFile() || entry.size > 4096) {
      refuse("unregistered or substituted worktree");
    }
    const pointer = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(fs.readFileSync(dotGit, "utf8"));
    const admin = path.resolve(cwd, pointer?.[1] ?? ".");
    if (!pointer || path.relative(path.join(common, "worktrees"), path.dirname(admin)) !== ""
        || !fs.existsSync(admin) || path.relative(admin, fs.realpathSync(admin)) !== "") refuse("invalid worktree metadata");
    const current = await identity(git, cwd);
    if (current.ref !== (branch ? `refs/heads/${branch}` : "HEAD") || current.common !== common) refuse("wrong repository or branch");
    return current.head;
  }
  return { git, verify };
}

async function checkIndex(git: Git, cwd: string, existing: boolean) {
  const index = await git("ls-files", "--stage", "-v", "-z");
  for (const row of index.split("\0")) {
    if (!row) continue;
    if (!/^H 100(?:644|755) /.test(row)) refuse("linked files, submodules or hidden index entries");
    // Git status can't distinguish a clean file from a hard link to another checkout.
    if (existing) regularFile(cwd, row.slice(row.indexOf("\t") + 1));
  }
  return index;
}

// Scan the exact monitored commit without moving the operator's checkout.
export async function scanTree(targetRepo: string, dataDir: string, head: string, signal: AbortSignal) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) refuse("invalid scan commit");
  const repo = fs.realpathSync(targetRepo);
  const source = gitAt(repo, signal);
  const { common } = await identity(source, repo);
  const cwd = worktreePath(dataDir, `scans/${head}`);
  if (!fs.existsSync(cwd)) {
    fs.mkdirSync(path.dirname(cwd), { recursive: true });
    await source("worktree", "add", "--detach", cwd, head);
  }
  const { git, verify } = linkedTree(source, common, cwd, signal);
  if (await verify() !== head || await git(...statusArgs)) refuse("scan tree changed");
  const index = await checkIndex(git, cwd, true);
  if (fs.existsSync(safePath(cwd, ".npmrc"))) refuse("project npm configuration is not allowed during scan");
  return { cwd, files: index.split("\0").filter(Boolean).map((row) => row.slice(row.indexOf("\t") + 1)) };
}

export async function openRepairTree(targetRepo: string, dataDir: string, slug: string, flagged: string, signal: AbortSignal, baseCommit?: string) {
  if (!/^[a-z0-9-]+$/.test(slug)) refuse("invalid branch slug");
  const branch = `nightsentinel/fix-${slug}`;
  const repo = fs.realpathSync(targetRepo);
  const source = gitAt(repo, signal);
  const base = await identity(source, repo);
  if (baseCommit !== undefined) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseCommit)) refuse("invalid repair base");
    base.head = baseCommit;
  }
  if (base.ref === `refs/heads/${branch}`) refuse("repair branch checked out in target");
  const cwd = worktreePath(dataDir, `worktrees/${slug}`);
  const existing = fs.existsSync(cwd);
  if (!existing) {
    fs.mkdirSync(path.dirname(cwd), { recursive: true });
    const exists = await source("branch", "--list", branch);
    if (exists) await source("worktree", "add", cwd, branch);
    else await source("worktree", "add", "-b", branch, cwd, base.head);
  }
  const { git, verify } = linkedTree(source, base.common, cwd, signal, branch);
  const head = await verify();
  if (await git(...statusArgs)) refuse("pre-existing worktree changes need human review");
  const index = await checkIndex(git, cwd, existing);
  const history = await git("log", "-2", "--format=%H%x00%P%x00%s", "HEAD", "--not", base.head, "--");
  if (history) {
    const [commit, parent, subject] = history.trimEnd().split("\0");
    if (commit !== head || !parent || (baseCommit && parent !== baseCommit) || parent.includes(" ") || !subject?.startsWith("fix(")
        || !subject.endsWith(" [nightsentinel]") || history.trimEnd().includes("\n")) {
      refuse("unexpected repair branch history");
    }
    const changes = await inspect(git, cwd, flagged, [parent, head]);
    if (!changes.filesChanged.length) refuse("empty repair commit");
    return { branch, cwd, previous: { commit, ...changes } };
  }
  if (head !== base.head) refuse("stale repair branch");
  if (!checkFile(cwd, flagged, flagged)) refuse("flagged file not present");

  async function finish(message: string) {
    if (await verify() !== head) refuse("Tirion moved HEAD");
    if (await git("ls-files", "--stage", "-v", "-z") !== index) refuse("Tirion changed the index");
    const changes = (await git(...statusArgs)).split("\0").filter(Boolean);
    if (!changes.length) return { filesChanged: [], linesChanged: 0 };
    if (changes.length > 3) refuse("diff exceeds 3 files");
    for (const change of changes) {
      if (change.startsWith("!!")) refuse("ignored file changed");
      checkFile(cwd, change.slice(3), flagged);
    }
    // Intent-to-add includes untracked files in the first inspection, without storing their
    // contents as Git objects. Inspect the actual index again before committing that snapshot.
    const added = changes.filter((change) => change.startsWith("??")).map((change) => change.slice(3));
    if (added.length) await git("add", "-N", "--", ...added);
    const proposed = await inspect(git, cwd, flagged, [head]);
    if (!proposed.filesChanged.length) refuse("empty diff");
    await git("add", "-A", "--", ...proposed.filesChanged);
    const checked = await inspect(git, cwd, flagged, ["--cached", head]);
    if (!checked.filesChanged.length || await verify() !== head) refuse("unexpected index or HEAD");
    await git("commit", "-m", message);
    const commit = await verify();
    if (commit === head || await git(...statusArgs)) refuse("unexpected state after commit");
    return { ...checked, commit };
  }
  return { branch, cwd, finish };
}

/** Validate only the recorded repair and its actual parent, never the moving target HEAD. */
export async function validationTrees(targetRepo: string, dataDir: string, slug: string, commit: string, signal: AbortSignal) {
  const repo = fs.realpathSync(targetRepo);
  const source = gitAt(repo, signal);
  const { common } = await identity(source, repo);

  async function checked(cwd: string, expected: string, branch?: string) {
    const { git, verify } = linkedTree(source, common, cwd, signal, branch);
    async function verifyCommit() {
      if (await verify() !== expected) refuse("validation commit mismatch");
      const status = await git("status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=matching", "--ignore-submodules=none");
      if (status.split("\0").some((row) => row && !/^(?:\?\?|!!) node_modules\/$/.test(row))) {
        refuse("unexpected validation worktree changes");
      }
      await checkIndex(git, cwd, true);
      const modules = fs.lstatSync(safePath(cwd, "node_modules"), { throwIfNoEntry: false });
      if (modules && !modules.isDirectory()) refuse("invalid node_modules directory");
      if (fs.existsSync(safePath(cwd, ".npmrc"))) refuse("project npm configuration is not allowed during validation");
    }
    await verifyCommit();
    return { cwd, git, verifyCommit };
  }

  const repair = await checked(worktreePath(dataDir, `worktrees/${slug}`), commit, `nightsentinel/fix-${slug}`);
  const parent = (await repair.git("log", "-1", "--format=%P", "HEAD", "--")).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(parent)) refuse("expected one repair parent");
  async function openBase() {
    const cwd = worktreePath(dataDir, `bases/${parent}`);
    if (!fs.existsSync(cwd)) {
      fs.mkdirSync(path.dirname(cwd), { recursive: true });
      await source("worktree", "add", "--detach", cwd, parent);
    }
    return checked(cwd, parent);
  }
  return { repair, parent, openBase };
}
