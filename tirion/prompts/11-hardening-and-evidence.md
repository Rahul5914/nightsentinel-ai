# Step 11: hardening and submission evidence

Follow `tirion/RULES.md`. Nothing in this step may be simulated.

## Do

1. Run `npm run check` and `npm run coverage`. Fix what fails.
2. Push to GitHub and get the SonarQube Cloud analysis green on `main`. Fix every issue SonarQube
   reports in this repository through Tirion's Vortex loop (`/config vortex`), not by excluding
   files or weakening the gate. Record the project link in `docs/HACKATHON_SUBMISSION.md`.
3. Pull-the-plug on the real repair pipeline: `npm run crash-test -- --kind repair`. Then once by
   hand: start `npm run night`, close the terminal during a repair step, start it again, and run
   `node scripts/crash-test.ts --verify .nightsentinel`. Save both evidence files under
   `docs/evidence/`.
4. Fifteen-minute dry run of night mode against the real target repository with real credentials.
   Fix anything that would stop a six-hour run: rate limits, token expiry, log growth, memory
   growth (compare `rssMb` in the first and last heartbeat).
5. Leave the six-hour run to the human: it must be a real, unattended run. Do not generate, edit
   or extend its log. After it finishes, copy the untouched run log and the morning report to
   `docs/evidence/` and fill in `docs/TEST_REPORT.md` with the real numbers.
6. Update `README.md`, `docs/JUDGING_CRITERIA_MAPPING.md` and `docs/HACKATHON_SUBMISSION.md` so
   every claim links to code or to a file in `docs/evidence/`. Remove any claim without evidence.
7. List every AI tool used, and for what, in the README "Tools used" section.

## Acceptance

- `npm run check` green; SonarQube quality gate `OK` on `main` (`npm run sonar:gate`).
- `docs/evidence/` holds: automated crash evidence, manual crash evidence, the fifteen-minute run
  log. The six-hour items stay marked "pending" until the human has done the run.
