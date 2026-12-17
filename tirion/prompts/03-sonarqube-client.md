# Step 03: SonarQube Cloud client and quality gate agent

Follow `tirion/RULES.md`.

## Build

`src/integrations/sonar.ts`, a small client over the SonarQube Cloud Web API:

- `createSonarClient({ hostUrl, token, projectKey, organization?, fetch?, timeoutMs?, retries? })`.
  `hostUrl` defaults to `https://sonarcloud.io`. `fetch` is injectable for tests.
- `getQualityGate(branch?: string): Promise<QualityGate>` calls
  `GET /api/qualitygates/project_status?projectKey=...&branch=...` with
  `Authorization: Bearer <token>`. Map `projectStatus.status` and the failed `conditions`.
- `searchIssues({ branch?, statuses? }): Promise<unknown[]>` calls `GET /api/issues/search`
  with `componentKeys`, paging with `p` and `ps=100` up to 500 issues.
- Each request has a timeout (`AbortSignal.timeout`). Retry 429 and 5xx with exponential backoff up
  to `retries` (default 3); never retry other 4xx. Errors must not contain the token.
- Before relying on a parameter name, check the current Web API documentation for SonarQube Cloud
  and note the page you used in a comment.

`src/agents/quality.ts`: a pipeline step factory `qualityGateStep(client)` (a `StepDef` with agent
`quality`) that returns the `QualityGate` and throws when the status is `ERROR`, so nothing
proceeds past a red gate.

`package.json` script `sonar:gate`: prints the gate for the configured project and exits non-zero
when it is not `OK` or when `SONAR_TOKEN` / `SONAR_PROJECT_KEY` are missing (say which).

## Acceptance

- `test/sonar.test.ts` with a fake `fetch`: OK gate, ERROR gate with conditions, paging, 429 then
  success, 401 not retried, timeout, and a check that a thrown error never includes the token.
- `npm run check`.
- Manual, with real credentials in `.env`: `npm run sonar:gate` prints the real gate status.
  Report the actual output in your final answer; do not paste invented output.
