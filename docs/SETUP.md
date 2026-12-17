# Setup (Windows)

Run from the repository root. See [Windows checks and limitations](TEST_REPORT.md) for what was parsed, executed and left to the operator. Do not put secrets in scripts or command lines.

## 1. Install the tools

| Tool | Why | Check |
| --- | --- | --- |
| Node.js 22.18 or later | Omega requires it; it also runs the TypeScript directly | `node --version` |
| Git for Windows | The probe and the repair agent use Git | `git --version` |
| Tirion | Builds the project and performs repairs | `tirion --version` |

## 2. Unpack and install

```powershell
# In the extracted folder or a clone, with scripts allowed by your local policy:
.\scripts\win\install.ps1        # npm ci
.\scripts\win\init-config.ps1    # creates .env from .env.example
.\scripts\win\prepare-github.ps1 # new repository only; review paths and confirm before first commit
.\scripts\win\run-tests.ps1      # acceptance, npm run check and dashboard build
```

The probe needs the folder to be a Git repository with one commit, which `prepare-github.ps1`
creates. The starter needs no keys.

## 3. Try it

```powershell
.\scripts\win\run-agents.ps1     # npm run enqueue ; npm run worker -- --idle-exit ; npm run status
.\scripts\win\crash-test.ps1     # npm run crash-test
```

## 4. Accounts and credentials

None are needed for the probe. Confirm current terms, quotas and branch analysis availability yourself; the cost column is a planning assumption, not verified pricing. For live operation:

| Account | Cost | What to create | Goes in `.env` as |
| --- | --- | --- | --- |
| WeMakeDevs | Free | Register for Night Shift (every team member) | not stored |
| GitHub | Free | A **public** repository created during the hackathon | `GITHUB_OWNER`, `GITHUB_REPO` |
| GitHub token | Free | Fine-grained token for that one repository: Contents read and write, Pull requests read and write | `GITHUB_TOKEN` |
| SonarQube Cloud | Free for public projects | Sign in with GitHub, import the repository, generate a token | `SONAR_TOKEN`, `SONAR_PROJECT_KEY`, `SONAR_ORGANIZATION` |
| Tirion model provider | Your existing plan | In Tirion choose ChatGPT sign-in, a Claude plan, or a local Ollama model | stored by Tirion, not in `.env` |
| Ollama (optional) | Free | Install, pull one model | `NS_MODEL=ollama:<model>` |

Also add `SONAR_TOKEN` as a repository secret on GitHub (Settings > Secrets and variables >
Actions) so the CI workflow can scan.

### GitHub client

For live use, create a fine-grained personal access token with access to **only the target
repository**. Grant `Contents: read and write` and `Pull requests: read and write`. Keep the token
in `GITHUB_TOKEN`, not in source code. Pass `GITHUB_TOKEN`, `GITHUB_OWNER` and `GITHUB_REPO` as
`token`, `owner` and `repo` to `createGitHubClient`. The local probe needs none of these settings.

`getDefaultBranch()` returns the branch name and `getLatestCommit(branch)` returns its tip SHA.
`detectChanges` treats the first observed SHA as new. `openDraftPullRequest` checks for an open
pull request from the same owner and branch before each write, including retries. It leaves an
existing pull request unchanged. `commentOnPullRequest` skips an identical comment body.

Each request has a 10-second timeout by default. HTTP 429 and 5xx responses get up to three retries
with exponential backoff. The client respects `Retry-After` and exhausted-quota `x-ratelimit-reset`
headers, capped at 15 minutes per wait. Explicit quota-limited 403 responses also back off; other 4xx responses fail immediately. Check credential expiry before starting. The worker does not refresh expired credentials.

Run `npm run accept -- test/github.test.ts` for the offline tests. They use mocked GitHub responses,
a generated placeholder token and an injected timer for retry waits.

## 5. Connect SonarQube Cloud

1. On sonarcloud.io choose "Analyze new project" and import the repository.
2. Under Administration > Analysis Method turn **Automatic Analysis off**. CI-based analysis and
   automatic analysis cannot both be on, and only the CI analysis sends test coverage.
3. Copy the organization key and project key into `sonar-project.properties`.
4. After owner-approved publication, check the CI run on `main` for the actual scan, LCOV import, gate and revision. The scanner step is skipped without its repository secret. A successful test job alone is insufficient.
5. In Tirion check `/mcp` or add SonarQube in `/config mcp-servers`, then use `/config vortex`, sign in and select the project.

To read the latest default-branch gate, set `SONAR_TOKEN` and `SONAR_PROJECT_KEY` locally and run
`npm run sonar:gate`. The command reads `.env` without overriding existing environment variables.
Set `NS_SKIP_DOTENV=1` in the process environment to disable `.env` loading for CLI commands,
including the workers started by the recovery test. `SONAR_HOST_URL` defaults to `https://sonarcloud.io`;
only use a trusted HTTPS host, as it receives the bearer token. `SONAR_ORGANIZATION` is optional
and applies to issue searches.

The command prints the gate status, project key, check time and failed conditions as JSON. It exits
zero only for `OK`. `ERROR`, `NONE`, missing configuration and request failures exit non-zero.
It does not start an analysis or wait for a CI run. The automated tests use a fake HTTP client,
not a live project.

## 6. Point it at the repository to watch

Clone the target repository locally and set `NS_TARGET_REPO` in `.env` to its absolute path. Use a
repository you are allowed to use: your own, a fork of an open-source project, or a sample app.

## 7. Night shift

```powershell
.\scripts\win\night-6h.ps1       # npm run night -- --hours 6
```

For repair mode set the five GitHub and SonarQube values above (owner, repository, token,
project key, token). Use a trusted, dedicated clone whose `origin` fetch and push URLs both point
to that GitHub repository, with noninteractive Git authentication configured separately. Each operation requires one effective GitHub URL (HTTPS without userinfo, `git@github.com:` or `ssh://git@github.com/`). Use a
separate `NS_DATA_DIR` per target and one worker at a time. With no target settings, night mode
runs local probes instead. Crash demos skip `.env` and the repair demo uses only fixtures.

Configure the **target's** SonarQube branch analysis on push to `nightsentinel/fix-*` before using
this mode. This repository's [workflow](../.github/workflows/ci.yml) includes that trigger; a separate target needs its own. A workflow triggered only by `main` or a PR is insufficient. The pipeline polls up to 12 times at 15-second intervals for a branch gate;
missing or `NONE` results never authorize a draft. A red gate or failed tests are terminal.
`NS_MAX_REPAIRS_PER_NIGHT=0` pauses new repair admissions. `NS_MODEL=ollama:gemma3:4b` is optional;
use only a trusted Ollama host since it receives finding metadata. The CLI requests review through
GitHub's ready-for-review mutation on approval, without requesting additional permissions. A denied
permission leaves the draft for a human and records `readyForReview: false`.

Plug the laptop in and set sleep to Never for the night. Ctrl+C stops it cleanly after the current
step; a restart continues unfinished work.

## 8. Dashboard

From the repository root with the root packages installed, use `npm --prefix dashboard install`
for Vite. `npm --prefix dashboard run build` type-checks and emits the static app into
`dashboard/dist` with the root TypeScript toolchain. `npm run check` includes the network-free
`dashboard/smoke.test.ts` suite. `npm run dashboard` builds before starting; restart after edits.
When Vite is not installed the same command serves the compiled files and proxies `/api/` with a
loopback-only Node server. The dashboard never loads the repository's `.env`. If changing the API
port, set `NS_API_PORT` to the same nonzero port in both terminals' environments.

For a read-only crash demo, use a clean shell without configured service credentials. From the
root, in PowerShell:

```powershell
$env:NS_SKIP_DOTENV='1'
$env:NS_TARGET_REPO=$PWD.Path
npm run crash-test
# Use the exact timestamped data folder printed by the successful probe:
$env:NS_DATA_DIR=Read-Host 'Probe data folder'
npm run summary
npm run api
```

In another terminal run `npm run dashboard` and open **http://localhost:5173**. Select the done
probe in Task queue. Its ledger shows the worker restart at the PID change and the resumed
inventory step. Each crash test uses its own directory: restart the API on that directory rather
than looking for the probe in the default queue. For ordinary runs point API and worker at the
same `NS_DATA_DIR`. A local probe has no SonarQube findings or repair proposals. Timed progress
comes from `npm run night`; only configured night runs perform the remote repair workflow above.

Keep both ports private. A decision requires the NightSentinel API token, **not** a service
credential. Verify repository, PR, branch and commit in the confirmation dialog before submitting.
The dashboard retains the token in memory only; use **Forget token** or reload to clear it.
Approval requests review and comments; rejection comments without closing. Neither merges.
An interrupted decision may have reached GitHub: check its state before trying again. Exports
contain redacted run data, which can still include private paths and repository information.

## Troubleshooting

- "running scripts is disabled": follow local signing policy or use the equivalent npm commands in [README](../README.md).
- For Windows PowerShell 5.1 use `Get-Content -Encoding UTF8` to view Markdown. Node writes the UTF-8 report files itself. Do not redirect console output into them.
- "NS_TARGET_REPO does not point to a folder": use an absolute path, no quotes.
- "could not queue the task": the target folder has no commit yet.
- A task stays `leased` after a crash: it is picked up when the old lease expires (15 s by default).
