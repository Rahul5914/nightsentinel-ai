# Setup (Windows)

Written for `C:\Users\vikas\NightShift-Hackathon`. The PowerShell scripts were written on Linux and
have **not been run on Windows yet**; if one fails, the plain `npm` command beside it does the
same thing.

## 1. Install the tools

| Tool | Why | Check |
| --- | --- | --- |
| Node.js 22.18 or later | Omega requires it; it also runs the TypeScript directly | `node --version` |
| Git for Windows | The probe and the repair agent use Git | `git --version` |
| Tirion | Builds the project and performs repairs | `tirion --version` |

## 2. Unpack and install

```powershell
cd C:\Users\vikas\NightShift-Hackathon
Expand-Archive .\NightSentinel-AI.zip -DestinationPath .
cd .\NightSentinel-AI
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\scripts\win\install.ps1        # npm ci
.\scripts\win\init-config.ps1    # creates .env from .env.example
.\scripts\win\prepare-github.ps1 # git init and first commit, local only
.\scripts\win\run-tests.ps1      # npm run check
```

The probe needs the folder to be a Git repository with one commit, which `prepare-github.ps1`
creates. The starter needs no keys.

## 3. Try it

```powershell
.\scripts\win\run-agents.ps1     # npm run enqueue ; npm run worker -- --idle-exit ; npm run status
.\scripts\win\crash-test.ps1     # npm run crash-test
```

## 4. Accounts and credentials

None are needed for the starter. For the full project:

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

## 5. Connect SonarQube Cloud

1. On sonarcloud.io choose "Analyze new project" and import the repository.
2. Under Administration > Analysis Method turn **Automatic Analysis off**. CI-based analysis and
   automatic analysis cannot both be on, and only the CI analysis sends test coverage.
3. Copy the organization key and project key into `sonar-project.properties`.
4. Push to `main`. The CI workflow runs the tests with coverage and the scan.
5. In Tirion run `/config vortex` (desktop app: Config > Vortex), sign in, and pick the project.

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

Plug the laptop in and set sleep to Never for the night. Ctrl+C stops it cleanly after the current
step; a restart continues unfinished work.

## Troubleshooting

- "running scripts is disabled": run the `Set-ExecutionPolicy -Scope Process` line above.
- "NS_TARGET_REPO does not point to a folder": use an absolute path, no quotes.
- "could not queue the task": the target folder has no commit yet.
- A task stays `leased` after a crash: it is picked up when the old lease expires (15 s by default).
