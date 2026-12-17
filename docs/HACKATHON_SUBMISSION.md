# Hackathon submission

WeMakeDevs Night Shift, 17 to 23 December 2026. Submissions close Wednesday 23 December, 11:59 PM
IST. Check the hackathon page for the current rules before submitting.

## Project text (draft: edit to match what actually exists on submission day)

**Name:** NightSentinel AI

**Tagline:** Your autonomous overnight AI security and code reliability engineer.

**The chore:** every morning there is a pile of SonarQube issues, vulnerable dependencies and the
odd leaked secret that nobody had time for. NightSentinel works through the safe ones overnight.

**How it works:** a crew of Omega agents watches the repository. For each new commit it collects
findings, decides which are safe to fix unattended, and hands each one to Tirion on its own
branch. The fix must pass the tests and the SonarQube quality gate before a draft pull request is
opened. Risky findings go to a human untouched. Every step is checkpointed, so a crash costs one
step, not the night. In the morning there is one report: what needs you, what is ready to review,
and what went wrong.

**What it will not do:** merge, force-push, touch the default branch, or hide a failure.

## Final checklist

Tick an item only when it is true and you can point to the evidence.

### Eligibility

- [ ] Every team member registered with a WeMakeDevs account
- [ ] Repository created during the hackathon window and public
- [ ] No employer code, data or secrets; the target repository is one you may use
- [ ] `LICENSE` has your name in place of the placeholder

### Qualification

- [ ] Steps 01 to 11 built with Tirion; run record filled in (`docs/TIRION_IMPLEMENTATION.md`)
- [ ] README "Tools used" lists every AI tool, including Claude for the starter
- [ ] SonarQube Cloud connected; quality gate **passing on `main`**. Link: ______
- [ ] Tirion connected to SonarQube (`/config vortex`)
- [ ] Six-hour unattended run done for real; nobody touched it. Log: `docs/evidence/______`
- [ ] Pull-the-plug shown on the real pipeline; evidence in `docs/evidence/`
- [ ] Demo video, 3 minutes or less. Link: ______

### Submission items

- [ ] Public GitHub repository link; README explains the agents and how to run them
- [ ] SonarQube Cloud project link
- [ ] Run log with timestamps covering six hours or more
- [ ] Demo video link
- [ ] Feedback form on Tirion and Omega submitted
- [ ] Everything entered on the WeMakeDevs project page before the deadline
- [ ] Optional: X and LinkedIn posts live before close, tagging Sonar, Future AGI and WeMakeDevs
- [ ] Optional: starred Omega on GitHub (bonus draw)

### Before you push

- [ ] `git status` shows no `.env`, no `.nightsentinel/`, no tokens
- [ ] `npm run check` passes on your machine
- [ ] Every claim in the README and `docs/JUDGING_CRITERIA_MAPPING.md` has evidence, or is removed
- [ ] `docs/SAMPLE_MORNING_REPORT.md` is still labelled as a sample; a real report is added beside it

## Uploading to GitHub

Create an empty public repository on github.com (no README, no licence), then:

```powershell
cd C:\Users\vikas\NightShift-Hackathon\NightSentinel-AI
git init -b main
git add -A
git status
git commit -m "chore: NightSentinel AI starter (kernel, tests, Tirion prompt pack)"
git remote add origin https://github.com/<your-user>/nightsentinel-ai.git
git push -u origin main
```

`.\scripts\win\prepare-github.ps1` does the first four lines and the commit, and stops before
anything leaves your machine. Look at the `git status` output before committing: `.env` must not
be listed.
