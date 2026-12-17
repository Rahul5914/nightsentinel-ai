# Step 04: GitHub client (draft pull requests only)

Follow `tirion/RULES.md`.

## Build

`src/integrations/github.ts`, over the GitHub REST API with an injectable `fetch`:

- `createGitHubClient({ token, owner, repo, fetch?, timeoutMs?, retries? })`.
- `getDefaultBranch()`, `getLatestCommit(branch)`.
- `findPullRequestByHead(branch)` returns the open pull request for `owner:branch`, if any.
- `openDraftPullRequest({ branch, base, title, body })`: first `findPullRequestByHead`; when one
  exists return it unchanged (idempotent). Otherwise create it with `draft: true`.
- `commentOnPullRequest(number, body)`.
- There is no merge, close, delete-branch or update-ref function, and none may be added.
- Token is a fine-grained personal access token limited to the one repository with
  `Contents: read and write` and `Pull requests: read and write`. Document this in `docs/SETUP.md`
  and `SECURITY.md`.
- Same timeout, retry and error-redaction rules as step 03. Respect `Retry-After` and
  `x-ratelimit-reset` with a cap of 15 minutes.

`src/agents/monitor.ts`: `detectChanges(client, lastSeenSha)` returns whether the default branch
moved, for the scheduler.

## Acceptance

- `test/github.test.ts` with a fake `fetch`: creates a draft; second call returns the existing one
  without a POST; rate-limit wait is honoured (inject the sleep function); errors never include
  the token; a search of the module source finds no `/merge` path.
- `npm run check`.
