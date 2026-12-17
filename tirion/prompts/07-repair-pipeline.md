# Step 07: the repair pipeline and the model-backed agents

Follow `tirion/RULES.md`. This step wires steps 01 to 06 into the kernel.

## Build

1. `src/chores/scan.ts`: pipeline kind `scan` with steps `fetch` (monitor: update the local clone,
   record HEAD), `sonar_issues` (security: step 03 client), `dependency_audit` (security:
   `npm audit --json`), `secret_scan` (security), `triage` (triage: step 02 policy), `enqueue`
   (triage: one `repair` task per `auto-fix` finding with `taskKeyFor` as the idempotency key, so
   a finding is never queued twice; record `needs-human` findings in
   `<dataDir>/findings.json`).
2. `src/chores/repair.ts`: pipeline kind `repair` with steps `repair` (05), `validate` (06),
   `push_branch` (allowed push of the `nightsentinel/` branch only), `quality_gate` (03, on that
   branch; wait for the analysis with a bounded poll), `propose` (04: draft pull request whose body
   holds the finding, test result and gate status; write a `PullRequestProposal` with
   `approval: "awaiting-approval"` to `<dataDir>/proposals.json`).
   A red gate or failed tests end the task without a pull request and record why.
   Cap repairs per night with `NS_MAX_REPAIRS_PER_NIGHT` (default 5) so a subscription-backed
   Tirion model is not exhausted; findings over the cap stay queued for the next night and are
   listed in the report.
3. Register both pipelines in `src/cli.ts`; night mode enqueues a `scan` per new commit (keep the
   probe pipeline for the crash demo).
4. Model-backed Omega agents, optional and off by default (`NS_MODEL` unset means deterministic
   only):
   - First write a five-line spike proving `agentStep` runs with an Ollama model on this machine
     (`NS_MODEL=ollama:<model>`), then add the verified calls to `docs/OMEGA_VERIFIED_API.md`.
   - `triage_review`: an Omega agent that reads the fenced findings and may downgrade `auto-fix`
     to `needs-human` with a reason. Enforce in code that it cannot upgrade.
   - Report token usage in the step output `usage`.
   - If the model is unreachable, log it and continue with the deterministic result.
5. Approval: `node src/cli.ts approve <findingKey>` and `reject <findingKey>` update
   `proposals.json` and comment on the pull request. Approval marks the draft "ready for review".
   It does not merge. Add the "ready for review" call to the GitHub client only if the API
   supports it without merge permissions; otherwise approval is recorded and commented only.

## Acceptance

- `test/scan-repair.test.ts`, end to end with fakes for Sonar, GitHub and Tirion on a temporary
  repository: scan queues one repair per auto-fix finding; re-running the scan queues nothing new;
  repair opens exactly one draft pull request; red gate opens none; a simulated crash between
  `push_branch` and `propose` (run the pipeline twice with a thrown error) produces one pull
  request, not two.
- `npm run crash-test` still passes, and add `--kind repair` to `scripts/crash-test.ts` so the same
  test can kill a repair task mid-step with the fakes.
- `npm run check`.
