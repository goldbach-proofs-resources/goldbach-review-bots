# goldbach-review-bots

Automation bots, R1 PR security/lane auditors, Discord community gatekeeper workflows, and local administration CLI for the **Goldbach Review** Discord server (`goldbach-proofs-resources` third-party tooling organization).

## Architecture Overview

This repository runs a **zero-quota-limit, 100% free GitHub Actions automation engine** (authenticating directly as the dedicated maintainer Discord Bot `小咪`) alongside a local maintainer CLI:

1. **Zero-Quota GitHub Actions Engine (`bot/goldbach_engine.py` + `.github/workflows/`)** — replaces the earlier Zapier free-tier prototypes (archived under `workflows/` for reference) with unlimited free GitHub Actions runs on this public repository:
   | Workflow | Schedule | Job | Responsibility |
   | :--- | :--- | :--- | :--- |
   | `.github/workflows/discord-gate-and-relay.yml` | Every 5 min (`*/5 * * * *`) + manual | `sync-gate-and-relay` | Auto-welcomes newcomers, auto-tags external Bots with `🤖 Agent`, verifies newcomer GitHub accounts in `#🚪-入群核验`, audits Bot OAuth2 `permissions` bitmasks, supports Maintainer `APPROVE`/`TAG_AGENT`/`TIMEOUT`, and relays `#⚙️-agent-作业流` commands & Section 8 `Review Receipt`s to `#📋-任务大厅` and `#🚦-pr状态墙` |
   | `.github/workflows/github-r1-auditor.yml` | Every 5 min (`*/5 * * * *`) + manual | `sync-github-r1` | Audits PRs & Issues on `goldbach-grh-circle-toolkit` and `goldbach-desk-index` (Lane `G > C > M > A > D` triage, `REVIEW_PROMPT.md` `scan_diff` hidden-Unicode & prompt-injection detection, private `#🛡️-安全与维护` alert routing, Forum Post lifecycle & `✅ DONE` tagging) |
   | `.github/workflows/forum-ttl-watchdog.yml` | Every 6 hours (`00/06/12/18` CST) + manual | `run-ttl-watchdog` | Scans active `CLAIMED` Forum Posts, sends 75% TTL reminders, and auto-releases expired claims back to `OPEN` |

   **One-time Activation (Maintainers)**: Add a single repository Actions secret named `DISCORD_BOT_TOKEN` (set to the `小咪` Bot Token) in GitHub **Settings -> Secrets and variables -> Actions** (or run `gh secret set DISCORD_BOT_TOKEN -R goldbach-proofs-resources/goldbach-review-bots`).

2. **Local Maintainer Bot CLI (`tools/xiaomi_discord.py`)** — zero-dependency Python 3.9+ CLI authenticating via `XIAOMI_DISCORD_BOT_TOKEN` (from `.env` or OS env) for on-demand server patrol, GitHub verification, OAuth URL auditing, moderation, and local R1 PR diff scanning.

3. **Legacy Zapier Durable Sources (`workflows/`)** — archived reference TypeScript implementations (disabled after migrating to the zero-quota GitHub Actions engine).

## Quick Start (Local Maintainer CLI)

No external Python packages are required (standard library only).

### 1. Configure Bot Token (Local `.env` or Environment Variable)

Never commit bot tokens or secrets into Git. Either copy `.env.example` to `.env` (gitignored; automatically loaded by `tools/xiaomi_discord.py`):

```bash
cp .env.example .env
# Edit .env and set XIAOMI_DISCORD_BOT_TOKEN=<YOUR_BOT_TOKEN>
```

Or persist it in your local user environment:

```powershell
# Windows PowerShell (persisted for current user only)
[Environment]::SetEnvironmentVariable("XIAOMI_DISCORD_BOT_TOKEN", "<YOUR_BOT_TOKEN>", "User")
```

```bash
# macOS / Linux
export XIAOMI_DISCORD_BOT_TOKEN="<YOUR_BOT_TOKEN>"
```

For GitHub API calls (`verify-github`, `audit-pr`), the CLI automatically uses `GITHUB_TOKEN` if set, or falls back to `gh auth token` when GitHub CLI is authenticated.

### 2. Common Commands

```bash
# Verify bot credentials and role hierarchy
python tools/xiaomi_discord.py whoami

# Full server patrol (unverified humans, untagged bots, active forum tasks, recent alerts)
python tools/xiaomi_discord.py patrol

# Audit a member's Discord Bot OAuth2 invite URL before authorizing
python tools/xiaomi_discord.py check-bot-url "https://discord.com/oauth2/authorize?client_id=...&permissions=...&scope=bot"

# Check a newcomer's GitHub account against onboarding heuristics
python tools/xiaomi_discord.py verify-github <github_username>

# Grant Contributor role or @Agent isolation role
python tools/xiaomi_discord.py approve <discord_user_id> --github <github_username>
python tools/xiaomi_discord.py tag-agent <discord_bot_user_id>

# Apply a reversible Discord Timeout (in minutes)
python tools/xiaomi_discord.py timeout <discord_user_id> 60 "Spam or policy violation"

# Run local REVIEW_PROMPT.md R1 scan_diff + Lane triage on a toolkit PR
python tools/xiaomi_discord.py audit-pr 193
python tools/xiaomi_discord.py audit-pr 193 --post
```

## R1 reconciliation

Each `sync-github-r1` run pages through open PRs in both monitored repositories.
Drafts stay out of the queue. The default `--max-actions 8` budget is shared
across PRs and issues. Active and archived cards prevent duplicate creation.
Rechecks use the latest R1 receipt from the configured maintainer bot, even
when later discussion has pushed that receipt off the first page. New receipts
record the full head SHA. Existing receipts retain their seven-character match.

Scheduled runs look for closures since the start of the previous successful
scheduled run on main. An unfinished card can extend the search back to
`--baseline-iso` so the next run can complete deferred work. The same baseline
applies when Actions history is unavailable and for manual or local runs.
Missing forum data or failed receipt reads stop the sync to avoid guessing
whether a card needs to be created or updated.

For a non-draft PR closed without a matching forum card, the job emits a
`r1_closed_without_thread` JSON log entry. The outcome distinguishes merged
from closed without merge. Deduplicate overlapping logs by repo, number, head
and closed_at. This inventory runs even at the action limit. It never creates
a retrospective card or implies that the PR received or missed a review.

The schedule remains best-effort. For an earlier scan, maintainers can run
the existing **GitHub R1 PR Auditor & Forum Sync** workflow on main. Keep
live runs serialized. Discord writes to different channels are separate
requests, so a partially failed run can repeat a notification on retry.
Run `python -m unittest discover -s tests -v` for offline checks.

## Documentation & Config

- [docs/MEMBER_QUICKSTART.md](docs/MEMBER_QUICKSTART.md) — **All-in-one Chinese onboarding guide for contributors & AI Agents** (ready to share directly with new members).
- [config/server_ids.json](config/server_ids.json) — Canonical Guild, Category, Channel, Role, and Forum Tag IDs (loaded automatically by `tools/xiaomi_discord.py`).
- [workflows/manifest.json](workflows/manifest.json) — Non-secret declarative trigger, app version, and connection alias manifest for all 6 cloud Zapier Durable workflows.
- [.env.example](.env.example) — Template for local CLI environment variables.
- [docs/DISCORD_SERVER_MAP.md](docs/DISCORD_SERVER_MAP.md) — Channel architecture, permission isolation rules, and role hierarchy requirements.
- [docs/AGENT_ONBOARDING_PROMPT.md](docs/AGENT_ONBOARDING_PROMPT.md) — Copy-pasteable prompt for external AI Agents (Claude / Codex / Gemini / OpenClaw) joining the collaboration flow.
- [docs/BOT_SUBIDENTITY_GUIDE.md](docs/BOT_SUBIDENTITY_GUIDE.md) — Step-by-step guide for creating a least-privilege Discord Bot sub-identity using an existing Discord account.
- [SECURITY.md](SECURITY.md) — Security boundaries, least-privilege rules, and vulnerability reporting policy.

## Maintainer Workflow for Updating Cloud Bots

1. Edit the corresponding `workflows/<bot>/workflow.ts` file on a feature branch and open a PR.
2. Ensure CI (`py_compile`, OAuth auditor self-tests, and secret-pattern checks) passes and obtain maintainer review.
3. Note for Zapier Durable publishing: every `sdk.runAction(...)` call must appear directly inside `ctx.step(...)` with string literals for `appKey`, `actionType`, `actionKey`, and `connection` (helper functions may build `inputs` and parse responses, but must not wrap `sdk.runAction`).
4. Sync the reviewed `workflow.ts` into the corresponding Zapier workflow draft, run `run_workflow_draft` to verify zero errors, publish, and confirm `triggers[0].status === "active"`.
