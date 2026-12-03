# goldbach-review-bots

Automation bots, R1 PR security/lane auditors, Discord community gatekeeper workflows, and local administration CLI for the **Goldbach Review** Discord server (`goldbach-proofs-resources` third-party tooling organization).

## Architecture Overview

This repository is the single version-controlled source of truth for both:

1. **Cloud Durable Workflows (`workflows/`)** — 6 Zapier Durable TypeScript workflows running 24/7 for `goldbach-grh-circle-toolkit`, `goldbach-desk-index`, and the `Goldbach Review` Discord server:
   | Directory | Bot | Trigger | Responsibility |
   | :--- | :--- | :--- | :--- |
   | `workflows/01-toolkit-r1-audit/` | Toolkit R1 Auto-Audit & Forum Bot | GitHub `event` (`goldbach-grh-circle-toolkit`) | Lane `G > C > M > A > D` triage, `scan_diff` hidden-Unicode & injection scanning, private `#🛡️-安全与维护` alert routing, `#🚦-pr状态墙` embeds, and `#📋-任务大厅` Forum Post lifecycle |
   | `workflows/02-forum-task-relay/` | Forum Task Relay Bot | Discord `channel_message` (`#⚙️-agent-作业流`) | Parses `CLAIM` / `PROGRESS` / `BLOCKED` / `HANDOFF` / `RELEASE` commands and Section 8 `Review Receipt` messages, updates native Forum Tags, and mirrors records into `#📋-任务大厅` |
   | `workflows/03-desk-index-r1/` | Desk-Index R1 & Forum Bot | GitHub `event` (`goldbach-desk-index`) | R1 `scan_diff` auditing, Forum Post creation (`desk-index` tag), and `main` push / PR merge updates to `#🧭-仓库-索引与外围` |
   | `workflows/04-forum-ttl-watchdog/` | Forum TTL Watchdog Bot | Schedule (`everyHour`, executes every 6h at `00/06/12/18` Asia/Shanghai) | Scans active `CLAIMED` Forum Posts, sends 75% TTL reminders, and auto-releases expired claims back to `OPEN` |
   | `workflows/05-gatekeeper-bot-audit/` | Gatekeeper & Bot-Audit Bot | Discord `channel_message` (`#🚪-入群核验`) | Auto-verifies newcomer GitHub accounts to grant `Contributor`, audits external Bot OAuth2 `permissions` bitmasks, and executes Maintainer `APPROVE` / `TAG_AGENT` / `TIMEOUT` commands |
   | `workflows/06-auto-welcome-bot-tag/` | Auto-Welcome & Bot-AutoTag Bot | Discord `list_of_users` (server join) | Welcomes new human joins in `#🚪-入群核验` and immediately assigns the `🤖 Agent` isolation role to newly invited external Bots |

2. **Local Maintainer Bot CLI (`tools/xiaomi_discord.py`)** — zero-dependency Python 3.9+ CLI authenticating via the dedicated maintainer bot token (`XIAOMI_DISCORD_BOT_TOKEN` env var) for on-demand server patrol, GitHub verification, OAuth URL auditing, moderation, and local R1 PR diff scanning.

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
