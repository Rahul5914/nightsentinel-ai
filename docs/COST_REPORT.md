# Cost report

These are planning assumptions, not verified current prices, account entitlements or a guarantee of zero charges. Check usage limits and branch-analysis availability before any live run. No purchases are required for the offline checks.

## Possible local and existing-plan options

| Item | Cost | Notes |
| --- | --- | --- |
| Omega (`@future-agi/omega-core`) | Free | Apache-2.0, runs locally |
| The starter kernel and probe | Free | Uses no model and no network |
| Tirion | Free during beta | You bring the model |
| Tirion's model: ChatGPT sign-in or Claude plan | Covered by your plan | Uses your plan's usage limits. Not unlimited, and not the same thing as API credit |
| Tirion's model: Ollama or LM Studio | Free | Runs on your laptop; slower and less capable |
| SonarQube Cloud | Free for public projects | The hackathon requires a public repository anyway |
| GitHub repository and Actions | Free for public repositories | |
| SQLite storage | Free | Node's built-in `node:sqlite`, a local file |
| Dashboard | Free | Runs locally; no hosting needed for the demo |

## Things that could cost money

| Risk | When | How to avoid |
| --- | --- | --- |
| API keys for OpenAI or Anthropic | Only if you configure Tirion or Omega with an API key instead of a plan sign-in or a local model | Do not add API keys. A subscription does not include API usage |
| Hitting your plan's usage limit overnight | Many repair attempts through a plan-backed Tirion model | Step 07 adds `NS_MAX_REPAIRS_PER_NIGHT` (default 5); or use Ollama for overnight repairs |
| Optional Omega model use | Ollama host receives task metadata; an external host could be metered | Leave `NS_MODEL` empty or use a trusted local `ollama:<model>`. Tirion has separate provider settings. |
| SonarQube Cloud on a private repository | Private projects are paid | Keep the repository public |
| GitHub Actions minutes | Only on private repositories | Keep it public |
| Hosting the dashboard | Only if you choose to deploy it | Not needed |
| Electricity and wear | A laptop awake for six hours | Plug it in |

## Token use

Heartbeat counters start at zero and cover one worker process. The morning report separately
sums completed ledger steps that recorded `usage`, once per task and step. Tirion and the Ollama
triage adapter can use zero as a placeholder for missing values; those zeros are not evidence
of free service. The report shows unknown values as `null` (Markdown: “not recorded”). A positive
recorded subtotal may still omit unmetered work. No prices are inferred from tokens. Optional
report-editor token counts, when supplied, are separate in `editorUsage`, outside the work window.
