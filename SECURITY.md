# Security

NightSentinel runs unattended with a GitHub token, on code and text it did not write. This page
says what protects you today and what is still to be built. "Step NN" refers to `tirion/prompts`.

## Threat model

| Threat | Protection | State |
| --- | --- | --- |
| The agent merges or destroys something at 3 am | There is no merge, force-push, reset, clean or branch-delete code path. The probe's Git helper allows only `rev-parse`, `ls-files`, `log` | Shared command guard and stricter probe allowlist built and tested |
| | The GitHub client creates drafts only and leaves existing pull requests unchanged. It cannot merge, close, delete branches or update refs | Client tested offline (04); approval workflow pending (07) |
| Repository text or a SonarQube message carries instructions for the model (prompt injection) | Untrusted text is fenced as data; instruction-shaped findings go to a human; the diff Tirion produces is checked by code (file count, line count, paths, secrets) before it is committed | Fencing and detection built; triage and repair integration: steps 02, 05 |
| Repository content becomes a shell command | External programs run with `execFile` and an argument array, never a shell | Built for the probe; rule 5 for all steps |
| Secrets leak into logs, the ledger, reports or the dashboard | Every log and ledger entry is redacted: known token shapes, `name=value` secrets, and the literal values of secret-looking environment variables | Built, tested |
| Secrets are committed | `.env` and key files are ignored by Git; `.env.example` has no values; tests build fake tokens at run time | Built |
| A token with too much power is stolen | Fine-grained GitHub token for one repository: Contents and Pull requests only. SonarQube token for one project | Documented in `docs/SETUP.md`; your responsibility |
| Path traversal through file names from findings or API requests | `safePath` | Built and tested; integration: steps 05 and 08 |
| The dashboard API is reached from the network or another website | Loopback bind, `Host` check, token for approve and reject | Step 08 |
| A poisoned task loops forever and burns tokens | Step timeouts, attempt limit, dead-letter list; repair cap per night | Built; cap in step 07 |
| Vulnerable dependencies in this project | One runtime dependency (`@future-agi/omega-core`); `npm audit` reported 0 vulnerabilities on 17 December 2026 | Checked once; re-run `npm audit` |
| Tirion runs with your user's rights | Worktrees isolate Git state, not the operating system. Run night shifts on code you trust, and keep Tirion's access level conservative | Limitation |

## Limits to know about

- Redaction is pattern-based. It will miss a secret in an unusual format that is not also in the
  environment. Do not log raw file contents.
- The worktree is not a sandbox. Tests in the target repository run as you.
- The starter has been reviewed by its tests only. It has not had a security audit.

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
