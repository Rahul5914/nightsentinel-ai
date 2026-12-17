> **SAMPLE. This is not output from a real run.** Every repository name, number, link and finding
> below is invented to illustrate the concept, not the exact current format. For an actual local
> probe with a deliberate interruption, see [the real report](REAL_MORNING_REPORT.md).

# Morning report: acme/storefront, night of 18 December (SAMPLE)

**Start here:** 1 finding needs you before stand-up (a secret in the repository). 3 fixes are
ready to review. 1 fix failed and was parked.

## Needs a human

| Priority | What | Where | Why I left it |
| --- | --- | --- | --- |
| 1 | Possible access token committed | `scripts/deploy.sh` line 14 | A leaked secret has to be rotated by a person. I did not touch the file. |
| 2 | SQL built from request input (critical) | `src/orders/search.ts` line 88 | Critical security issues are never fixed unattended. |
| 3 | `left-pad-ish` has a known vulnerability, no fixed version | `package.json` | Nothing safe to upgrade to. |

## Ready to review (draft pull requests, nothing merged)

| Pull request | Fix | Tests | Quality gate |
| --- | --- | --- | --- |
| #101 (sample) | Remove unused import, `src/cart/total.ts` | passed | OK |
| #102 (sample) | Upgrade `lodash` to the fixed version | passed | OK |
| #103 (sample) | Handle a null customer in `src/account/profile.ts` | passed | OK |

## What went wrong tonight

- **One fix failed three times and was parked.** Tirion's change to `src/checkout/tax.ts` broke
  two tests each time. The branch was left for you to look at; no pull request was opened.
- **The worker was restarted once at 02:13.** It resumed the task it was on from the last
  checkpoint. No step ran twice.
- **SonarQube was unreachable for 6 minutes around 03:40.** Two checks were retried and passed.

## Numbers

| | |
| --- | --- |
| Window | 23:00 to 05:00 (6 h 0 min) |
| Commits checked | 4 |
| Findings | 11 (1 critical, 3 high, 5 medium, 2 low) |
| Sent to Tirion | 4 |
| Draft pull requests | 3 |
| Parked after retries | 1 |
| Left for a human | 7 |
| Restarts survived | 1 |
| Tokens (in / out) | 182,400 / 21,300 |

## Night log

Quiet shift. Four commits came in before midnight and then everyone, sensibly, went to bed. I
tidied what was safe to tidy, lost an argument with the tax module three times, and left you the
one thing that really matters at the top of this page.

> **SAMPLE. Not from a real run.**
