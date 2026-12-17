# Security

NightSentinel runs unattended with a GitHub token, on code and text it did not write. This page
summarizes the controls reviewed in [Step 11](docs/TEST_REPORT.md) and their limits. "Step NN" refers to `tirion/prompts`.

## Threat model

| Threat | Protection | State |
| --- | --- | --- |
| The agent merges or destroys something at 3 am | There is no merge, force-push, reset, clean or branch-delete code path. The probe's Git helper allows only `rev-parse`, `ls-files`, `log` | Shared command guard and stricter probe allowlist built and tested |
| | The GitHub client creates drafts only and leaves existing pull requests unchanged. It cannot merge, close, delete branches or update refs | [Approval](src/chores/proposals.ts) can mark ready for review; tested offline only |
| Repository text or a SonarQube message carries instructions for the model (prompt injection) | Untrusted text is fenced as data; instruction-shaped findings go to a human; the diff Tirion produces is checked by code (file count, line count, paths, secrets) before it is committed | Fencing and detection built; triage and repair integration: steps 02, 05 |
| Repository content becomes a shell command | Worker adapters use guarded `execFile` argument arrays. npm test itself executes repository scripts | Trust and isolate target code; the separate crash driver launches Node subprocesses |
| Secrets leak into logs, the ledger, reports or the dashboard | Every log and ledger entry is redacted: known token shapes, `name=value` secrets, and the literal values of secret-looking environment variables | Built, tested |
| Secrets are committed | `.env` and key files are ignored by Git; `.env.example` has no values; tests build fake tokens at run time | Built |
| A token with too much power is stolen | Fine-grained GitHub token for one repository: Contents and Pull requests only. SonarQube token for one project | Documented in `docs/SETUP.md`; your responsibility |
| Path traversal through file names from findings or API requests | `safePath` | Built and tested; integration: steps 05 and 08 |
| The dashboard API is reached from the network or another website | Loopback bind, `Host` check, token for approve and reject | Step 08 |
| A poisoned task loops forever and burns tokens | Step timeouts, attempt limit, dead-letter list; repair cap per night | Built; cap in step 07 |
| Vulnerable dependencies in this project | Root runtime dependency pinned to `@future-agi/omega-core` 1.4.2 | No current live vulnerability result; review transitive dependencies and optional Vite before deployment |
| Tirion runs with your user's rights | Worktrees isolate Git state, not the operating system. Run night shifts on code you trust, and keep Tirion's access level conservative | Limitation |

## Limits to know about

- Redaction is pattern-based. It will miss a secret in an unusual format that is not also in the
  environment. Do not log raw file contents.
- The worktree is not a sandbox. Tests in the target repository run as you.
- The local source review and regression tests are not independent certification or a live Sonar analysis. Trust the Git installation, local configuration, original clone and private data directory. Use one worker and one human decision writer at a time; the API's in-flight guard is not a cross-process lock.
- [Origin checks](src/integrations/remote-git.ts) reject ambiguous or mismatched URLs before remote operations. Protect the default branch independently. A branch gate does not identify the analyzed SHA. Inspect the remote revision, tests and diff before approval.
- A crash after partial edits, a failed provider, expired credentials or exhausted attempts can require intervention. No automatic reset or credential refresh. Do not assume missing usage means zero cost. The API is readable to local processes; do not forward it.

## Handling credentials

- Use a fine-grained GitHub personal access token restricted to one target repository. Grant
  `Contents: read and write` and `Pull requests: read and write`, not organization-wide access.
  The client sends the bearer token only to `api.github.com`, rejects redirects and omits response
  bodies and transport details from errors.
- Put credentials in `.env`, which Git ignores, or in your operating system's secret store. Never in
  code, prompts, test fixtures, issue text or the ZIP.
- Before every push: `git status` and `git diff --cached` must show no `.env` and no tokens.
- If a token is exposed, revoke it at the provider first, then clean up.

## Reporting a problem

Open a GitHub issue without the sensitive details and ask for a private contact, or use GitHub's
private vulnerability reporting if it is enabled on the repository.
