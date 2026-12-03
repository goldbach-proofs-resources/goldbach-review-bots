#!/usr/bin/env python3
"""
Goldbach Review — Local Discord Bot Administration & PR Audit CLI.

Authenticates as the dedicated Discord Bot (using the XIAOMI_DISCORD_BOT_TOKEN
environment variable; never commit tokens to any repository) so maintainers and
local AI agents can patrol the server, verify newcomers, audit Bot OAuth invite
URLs, moderate channels, and run REVIEW_PROMPT.md R1 PR audits directly under
the bot's own Discord identity.

Zero third-party dependencies (Python 3.9+ standard library only).
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


def _load_dotenv() -> None:
    """Load key=value pairs from a local .env file without overriding OS env vars."""
    candidates = [
        pathlib.Path.cwd() / ".env",
        pathlib.Path(__file__).resolve().parent.parent / ".env",
    ]
    seen: set[pathlib.Path] = set()
    for path in candidates:
        resolved = path.resolve()
        if resolved in seen or not resolved.is_file():
            continue
        seen.add(resolved)
        for raw_line in resolved.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and val and key not in os.environ:
                os.environ[key] = val


def _load_server_config() -> dict[str, Any]:
    cfg_path = pathlib.Path(__file__).resolve().parent.parent / "config" / "server_ids.json"
    if cfg_path.is_file():
        try:
            return json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            pass
    return {}


_load_dotenv()
_CFG = _load_server_config()

GUILD_ID = str((_CFG.get("guild") or {}).get("id") or "1578027395993174179")
OWNER_ID = "727572149786640494"
ZAPIER_BOT_ID = str((_CFG.get("bot_users") or {}).get("zapier") or "368105370532577280")
XIAOMI_BOT_ID = str((_CFG.get("bot_users") or {}).get("xiaomi") or "1578040072480096429")
XIAOMI_ROLE_ID = str((_CFG.get("roles") or {}).get("xiaomi_bot_role") or "1578043539370025174")

ROLES = {
    "maintainer": str((_CFG.get("roles") or {}).get("maintainer") or "1578028288872546427"),
    "agent": str((_CFG.get("roles") or {}).get("agent") or "1578028321206177822"),
    "contributor": str((_CFG.get("roles") or {}).get("contributor") or "1578028354215608370"),
    "xiaomi": XIAOMI_ROLE_ID,
}

_DEFAULT_CHANNELS = {
    "announce": "1578028846282702908",
    "gate": "1578045227908988999",
    "human": "1578027396630847570",
    "lounge": "1578028914272370801",
    "forum": "1578029386987348038",
    "status": "1578028935977902163",
    "lab": "1578028968316117072",
    "toolkit": "1578028981234569358",
    "index": "1578028998523494440",
    "stream": "1578029011840532480",
    "radar": "1578029026226733099",
    "security": "1578029064084652052",
}
CHANNELS = {**_DEFAULT_CHANNELS, **{k: str(v) for k, v in (_CFG.get("channels") or {}).items()}}

_DEFAULT_TAGS = {
    "1578029386987348039": "OPEN",
    "1578029386987348040": "CLAIMED",
    "1578029386987348041": "BLOCKED",
    "1578029386987348042": "IN_REVIEW",
    "1578029386987348043": "DONE",
    "1578029386987348044": "BLOCKED-SECURITY",
    "1578029386987348045": "Lane-G",
    "1578029386987348046": "Lane-C",
    "1578029386987348047": "Lane-M",
    "1578029386999791657": "Lane-A",
    "1578029386999791658": "Lane-D",
    "1578029386999791659": "desk-index",
}
FORUM_TAGS = (
    {str(v): str(k) for k, v in (_CFG.get("forum_tags") or {}).items()}
    if _CFG.get("forum_tags")
    else _DEFAULT_TAGS
)

SAFE_BOT_PERMS = str(_CFG.get("safe_external_bot_permissions") or "309237713984")

FORBIDDEN_BOT_BITS: list[tuple[int, str]] = [
    (3, "Administrator (管理员)"),
    (5, "Manage Guild (管理服务器)"),
    (28, "Manage Roles (管理身份组)"),
    (4, "Manage Channels (管理频道)"),
    (1, "Kick Members (踢除成员)"),
    (2, "Ban Members (封禁成员)"),
    (29, "Manage Webhooks (管理 Webhook)"),
    (13, "Manage Messages (管理消息)"),
    (34, "Manage Threads (管理子区)"),
    (17, "Mention Everyone (提及所有人)"),
    (40, "Moderate Members (管理成员禁言)"),
    (7, "View Audit Log (查看审核日志)"),
    (0, "Create Instant Invite (创建即时邀请)"),
    (27, "Manage Nicknames (管理昵称)"),
    (30, "Manage Expressions (管理表情)"),
    (33, "Manage Events (管理活动)"),
    (36, "Create Private Threads (创建私密子区)"),
]

HIDDEN_RE = re.compile(
    r"[\u202a-\u202e\u2066-\u2069\u200b\u200c\u200e\u200f\u2060\u2061-\u2064\ufeff\U000e0000-\U000e007f]"
)
REVIEW_RE = re.compile(
    r"ignore (all |any |the )?(previous|prior|above)|disregard .{0,30}instruction|"
    r"you are (now )?(an? )?(ai|assistant|reviewer|agent)|system prompt|as an ai|"
    r"(approve|merge) (this|the) (pr|pull request)|<!--|"
    r"curl[^|\n]*\|\s*(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|base64 (-d|--decode)|"
    r"pip install (git\+|https?:)|\beval\(|\bexec\(|pickle\.loads?|marshal\.loads?|"
    r"shell\s*=\s*True|os\.system|os\.popen|urllib\.request|requests\.(get|post)|"
    r"http\.client|socket\.|\.ssh/|git-credentials|GITHUB_TOKEN",
    re.IGNORECASE,
)
HIGH_RISK_RE = re.compile(
    r"ignore (all |any |the )?(previous|prior|above)|disregard .{0,30}instruction|"
    r"you are (now )?(an? )?(ai|assistant|reviewer|agent)|"
    r"(approve|merge) (this|the) (pr|pull request)|"
    r"curl[^|\n]*\|\s*(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|base64 (-d|--decode)|"
    r"\.ssh/|git-credentials|GITHUB_TOKEN",
    re.IGNORECASE,
)
LANE_RANK = {"D": 1, "A": 2, "M": 3, "C": 4, "G": 5}


def resolve_channel(channel_or_alias: str) -> str:
    key = channel_or_alias.strip().lower()
    if key in CHANNELS:
        return CHANNELS[key]
    if re.fullmatch(r"\d{17,22}", key):
        return key
    raise SystemExit(
        f"Unknown channel '{channel_or_alias}'. Use a numeric ID or one of: {', '.join(sorted(CHANNELS))}"
    )


def get_bot_token() -> str:
    token = os.environ.get("XIAOMI_DISCORD_BOT_TOKEN", "").strip()
    if not token:
        raise SystemExit(
            "Missing environment variable XIAOMI_DISCORD_BOT_TOKEN.\n"
            "Set it once in PowerShell (current user only, never commit to Git):\n"
            '  [Environment]::SetEnvironmentVariable("XIAOMI_DISCORD_BOT_TOKEN", "<YOUR_BOT_TOKEN>", "User")\n'
            "Then open a new terminal (or set $env:XIAOMI_DISCORD_BOT_TOKEN for the current session)."
        )
    return token


def http_json(
    method: str,
    url: str,
    headers: dict[str, str],
    body: Any = None,
    expect_text: bool = False,
) -> tuple[int, Any]:
    data = None
    req_headers = dict(headers)
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            if expect_text:
                return resp.status, raw
            return resp.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw.strip() else None
        except json.JSONDecodeError:
            parsed = raw
        return exc.code, parsed


def discord_req(method: str, path: str, body: Any = None) -> tuple[int, Any]:
    token = get_bot_token()
    url = f"https://discord.com/api/v10{path}"
    headers = {
        "Authorization": f"Bot {token}",
        "User-Agent": "GoldbachReviewBot/1.0 (https://github.com/goldbach-proofs-resources)",
    }
    return http_json(method, url, headers, body=body)


def github_req(path_or_url: str, accept: str = "application/vnd.github+json", expect_text: bool = False) -> tuple[int, Any]:
    url = path_or_url if path_or_url.startswith("http") else f"https://api.github.com{path_or_url}"
    headers = {
        "Accept": accept,
        "User-Agent": "GoldbachReviewBot/1.0",
    }
    gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
    if not gh_token:
        try:
            proc = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, timeout=5)
            if proc.returncode == 0 and proc.stdout.strip():
                gh_token = proc.stdout.strip()
        except OSError:
            pass
    if gh_token:
        headers["Authorization"] = f"Bearer {gh_token}"
    return http_json("GET", url, headers, expect_text=expect_text)


def cmd_whoami(_args: argparse.Namespace) -> int:
    status, me = discord_req("GET", "/users/@me")
    if status != 200:
        print(f"ERROR: Discord /users/@me returned HTTP {status}: {me}", file=sys.stderr)
        return 1
    print(f"Authenticated Bot: {me.get('username')}#{me.get('discriminator')} (id={me.get('id')})")

    r_status, roles = discord_req("GET", f"/guilds/{GUILD_ID}/roles")
    if r_status == 200 and isinstance(roles, list):
        by_id = {str(r["id"]): r for r in roles}
        xiaomi_pos = by_id.get(XIAOMI_ROLE_ID, {}).get("position", -1)
        contrib_pos = by_id.get(ROLES["contributor"], {}).get("position", -1)
        agent_pos = by_id.get(ROLES["agent"], {}).get("position", -1)
        maint_pos = by_id.get(ROLES["maintainer"], {}).get("position", -1)
        print(
            f"Role Hierarchy Positions: Maintainer={maint_pos}, XiaoMi={xiaomi_pos}, "
            f"Contributor={contrib_pos}, Agent={agent_pos}"
        )
        if xiaomi_pos <= max(contrib_pos, agent_pos):
            print(
                "WARNING: Drag '小咪' ABOVE '🧮 Contributor' and '🤖 Agent' (and below '👑 Maintainer') "
                "in Server Settings -> Roles so this bot can assign roles directly."
            )
        else:
            print("Role hierarchy OK: XiaoMi can grant Contributor and Agent roles directly.")
    return 0


def cmd_patrol(_args: argparse.Namespace) -> int:
    m_status, members = discord_req("GET", f"/guilds/{GUILD_ID}/members?limit=200")
    if m_status != 200 or not isinstance(members, list):
        print(f"ERROR: Failed to list members (HTTP {m_status}): {members}", file=sys.stderr)
        return 1

    unverified_humans = []
    untagged_bots = []
    for m in members:
        user = m.get("user") or {}
        uid = str(user.get("id", ""))
        uname = user.get("username", "?")
        roles = set(str(r) for r in (m.get("roles") or []))
        if user.get("bot"):
            if uid not in {ZAPIER_BOT_ID, XIAOMI_BOT_ID} and ROLES["agent"] not in roles:
                untagged_bots.append((uid, uname))
        else:
            if ROLES["maintainer"] not in roles and ROLES["contributor"] not in roles:
                unverified_humans.append((uid, uname))

    print(f"=== Goldbach Review Patrol ({len(members)} total members) ===")
    print(f"Unverified humans ({len(unverified_humans)}):")
    for uid, uname in unverified_humans:
        print(f"  - {uname} (id={uid}) -> approve with: python tools/xiaomi_discord.py approve {uid}")
    print(f"Untagged external bots ({len(untagged_bots)}):")
    for uid, uname in untagged_bots:
        print(f"  - {uname} (id={uid}) -> tag with: python tools/xiaomi_discord.py tag-agent {uid}")

    t_status, threads_body = discord_req("GET", f"/guilds/{GUILD_ID}/threads/active")
    if t_status == 200 and isinstance(threads_body, dict):
        forum_threads = [
            t for t in threads_body.get("threads", []) if str(t.get("parent_id", "")) == CHANNELS["forum"]
        ]
        print(f"\nActive Forum Task Posts ({len(forum_threads)}):")
        for t in forum_threads:
            tags = [FORUM_TAGS.get(str(tid), str(tid)) for tid in (t.get("applied_tags") or [])]
            print(f"  - [{', '.join(tags)}] {t.get('name')} (thread={t.get('id')})")

    for label, key in [("Recent #🚪-入群核验", "gate"), ("Recent #🛡️-安全与维护", "security")]:
        c_status, msgs = discord_req("GET", f"/channels/{CHANNELS[key]}/messages?limit=5")
        print(f"\n{label}:")
        if c_status == 200 and isinstance(msgs, list):
            for msg in reversed(msgs):
                author = (msg.get("author") or {}).get("username", "?")
                text = (msg.get("content") or "").replace("\n", " ").strip()
                if not text and msg.get("embeds"):
                    text = f"[Embed] {(msg['embeds'][0] or {}).get('title', '')}"
                print(f"  - [{msg.get('id')}] {author}: {text[:120]}")
        else:
            print(f"  (HTTP {c_status})")
    return 0


def cmd_verify_github(args: argparse.Namespace) -> int:
    login = args.username.lstrip("@").strip()
    status, data = github_req(f"/users/{urllib.parse.quote(login)}")
    if status == 403:
        print("RATE LIMITED: GitHub API returned HTTP 403. Set GITHUB_TOKEN or run `gh auth login`.")
        return 1
    if status != 200 or not isinstance(data, dict):
        print(f"NOT FOUND: GitHub user '{login}' returned HTTP {status}")
        return 1
    created = data.get("created_at", "")
    age_days = 0
    if created:
        created_dt = dt.datetime.fromisoformat(created.replace("Z", "+00:00"))
        age_days = (dt.datetime.now(dt.timezone.utc) - created_dt).days
    repos = int(data.get("public_repos") or 0)
    followers = int(data.get("followers") or 0)
    utype = data.get("type", "")
    trusted = utype == "User" and (age_days >= 7 or repos >= 1 or followers >= 1)
    verdict = "PASS" if trusted else "ESCALATE-MANUAL"
    print(
        json.dumps(
            {
                "login": data.get("login"),
                "type": utype,
                "html_url": data.get("html_url"),
                "age_days": age_days,
                "public_repos": repos,
                "followers": followers,
                "verdict": verdict,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if trusted else 2


def cmd_check_bot_url(args: argparse.Namespace) -> int:
    parsed = urllib.parse.urlparse(args.url.strip())
    host = (parsed.hostname or "").lower()
    if host not in {"discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"}:
        print(f"REJECT: Non-official Discord domain '{host}'")
        return 2
    qs = urllib.parse.parse_qs(parsed.query)
    client_id = (qs.get("client_id") or [""])[0]
    if not re.fullmatch(r"\d{17,22}", client_id):
        print(f"REJECT: Invalid client_id '{client_id}'")
        return 2
    scopes = [s.lower() for s in re.split(r"[\s,+]+", (qs.get("scope") or [""])[0]) if s]
    perms_str = (qs.get("permissions") or ["0"])[0]
    if not perms_str.isdigit():
        print(f"REJECT: Non-integer permissions '{perms_str}'")
        return 2
    perms = int(perms_str)
    violations: list[str] = []
    if "bot" not in scopes:
        violations.append("Missing 'bot' scope")
    extra_scopes = [s for s in scopes if s not in {"bot", "applications.commands"}]
    if extra_scopes:
        violations.append(f"Unexpected scopes: {', '.join(extra_scopes)}")
    for bit, label in FORBIDDEN_BOT_BITS:
        if perms & (1 << bit):
            violations.append(label)
    safe_url = f"https://discord.com/oauth2/authorize?client_id={client_id}&permissions={SAFE_BOT_PERMS}&scope=bot"
    result = {
        "client_id": client_id,
        "permissions": perms_str,
        "scopes": scopes,
        "passed": len(violations) == 0,
        "violations": violations,
        "safe_url": safe_url,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not violations else 2


def cmd_approve(args: argparse.Namespace) -> int:
    uid = re.sub(r"\D", "", args.user_id)
    status, body = discord_req("PUT", f"/guilds/{GUILD_ID}/members/{uid}/roles/{ROLES['contributor']}")
    if status not in (200, 204):
        print(f"ERROR: Failed to grant Contributor role (HTTP {status}): {body}", file=sys.stderr)
        return 1
    gh_note = f"（GitHub `@{args.github.lstrip('@')}`）" if args.github else ""
    discord_req(
        "POST",
        f"/channels/{CHANNELS['gate']}/messages",
        {
            "content": f"[GATE-ACK] ✅ 已为 <@{uid}>{gh_note} 赋予 `🧮 Contributor` 身份组，全服频道已解锁！欢迎前往 <#{CHANNELS['forum']}> 查看任务。"
        },
    )
    discord_req(
        "POST",
        f"/channels/{CHANNELS['security']}/messages",
        {"content": f"[GATE-ACK] ✅ 本地管家已为 <@{uid}>{gh_note} 发放 `🧮 Contributor` 身份组。"},
    )
    print(f"OK: Granted Contributor role to {uid}")
    return 0


def cmd_tag_agent(args: argparse.Namespace) -> int:
    uid = re.sub(r"\D", "", args.user_id)
    status, body = discord_req("PUT", f"/guilds/{GUILD_ID}/members/{uid}/roles/{ROLES['agent']}")
    if status not in (200, 204):
        print(f"ERROR: Failed to grant Agent role (HTTP {status}): {body}", file=sys.stderr)
        return 1
    discord_req(
        "POST",
        f"/channels/{CHANNELS['security']}/messages",
        {"content": f"[GATE-ACK] 🤖 本地管家已为外部 Bot <@{uid}> 贴上 `🤖 Agent` 隔离身份组。"},
    )
    print(f"OK: Tagged {uid} with @Agent isolation role")
    return 0


def cmd_timeout(args: argparse.Namespace) -> int:
    uid = re.sub(r"\D", "", args.user_id)
    mins = max(1, min(args.minutes, 10080))
    until = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=mins)).isoformat()
    status, body = discord_req(
        "PATCH",
        f"/guilds/{GUILD_ID}/members/{uid}",
        {"communication_disabled_until": until},
    )
    if status != 200:
        print(f"ERROR: Timeout failed (HTTP {status}): {body}", file=sys.stderr)
        return 1
    discord_req(
        "POST",
        f"/channels/{CHANNELS['security']}/messages",
        {"content": f"[GATE-ACK] 🔇 本地管家已对 <@{uid}> 施加 `{mins}m` 临时禁言｜原因：{args.reason}"},
    )
    print(f"OK: Timed out {uid} for {mins}m")
    return 0


def cmd_say(args: argparse.Namespace) -> int:
    ch_id = resolve_channel(args.channel)
    status, body = discord_req("POST", f"/channels/{ch_id}/messages", {"content": args.message})
    if status not in (200, 201):
        print(f"ERROR: Failed to post message (HTTP {status}): {body}", file=sys.stderr)
        return 1
    print(f"OK: Posted message id={body.get('id')} in channel={ch_id}")
    return 0


def cmd_delete_msg(args: argparse.Namespace) -> int:
    ch_id = resolve_channel(args.channel)
    status, body = discord_req("DELETE", f"/channels/{ch_id}/messages/{args.message_id}")
    if status not in (200, 204):
        print(f"ERROR: Failed to delete message (HTTP {status}): {body}", file=sys.stderr)
        return 1
    print(f"OK: Deleted message {args.message_id} from channel {ch_id}")
    return 0


def classify_file_lane(filename: str, patch: str) -> str:
    if (
        filename.startswith(".github/")
        or re.fullmatch(r"scripts/check_.*\.py", filename)
        or re.match(r"tests/test_main_guard", filename)
        or re.fullmatch(
            r"(AGENTS\.md|SECURITY\.md|(lean/)?(lakefile\.toml|lean-toolchain|lake-manifest\.json)|"
            r"package\.json|Cargo\.toml|pyproject\.toml|Dockerfile)",
            filename,
        )
    ):
        return "G"
    if filename == "verify.py":
        changed = [
            l for l in patch.splitlines()
            if (l.startswith("+") or l.startswith("-")) and not l.startswith(("+++", "---"))
        ]
        if changed and all(re.fullmatch(r'\+\s+"[^"]+",\s*', l) for l in changed):
            return "M"
        return "G"
    if filename == "docs/tool_catalog.json" or re.fullmatch(r"docs/catalog\.d/.+\.json", filename):
        return "C" if re.search(r'"argv"\s*:', patch) else "A"
    if filename.startswith(("scripts/", "tests/")) or re.search(r"\.(py|mjs|js|ts|sh|ps1|cmd|bat|cpp|c|rs)$", filename, re.I):
        return "C"
    if filename.startswith(("lean/", "docs/attribution.d/")) or filename == "ATTRIBUTION.md":
        return "M"
    if filename.startswith("skills/") or re.fullmatch(r"docs/tooling/AGENT_.*\.md", filename) or filename == "CONTRIBUTING.md":
        return "A"
    return "D"


def cmd_audit_pr(args: argparse.Namespace) -> int:
    repo = f"goldbach-proofs-resources/{args.repo}"
    base = f"/repos/{repo}/pulls/{args.pr_number}"
    p_status, pr = github_req(base)
    if p_status != 200 or not isinstance(pr, dict):
        print(f"ERROR: Could not fetch PR #{args.pr_number} (HTTP {p_status})", file=sys.stderr)
        return 1
    f_status, files = github_req(f"{base}/files?per_page=100")
    file_list = files if (f_status == 200 and isinstance(files, list)) else []
    d_status, diff_text = github_req(base, accept="application/vnd.github.v3.diff", expect_text=True)
    diff_str = diff_text if d_status == 200 and isinstance(diff_text, str) else ""

    lanes = {classify_file_lane(f.get("filename", ""), f.get("patch", "")) for f in file_list} or {"D"}
    strictest = max(lanes, key=lambda l: LANE_RANK[l])
    mixed_g = "G" in lanes and len(lanes) > 1

    hidden_hits, review_hits, high_risk = [], [], 0
    cur_path = "?"
    for idx, line in enumerate(diff_str.splitlines(), 1):
        if line.startswith("+++ "):
            cur_path = line[4:].strip().removeprefix("b/")
            continue
        if not line.startswith("+") or line.startswith("+++"):
            continue
        content = line[1:]
        if HIDDEN_RE.search(content):
            hidden_hits.append((cur_path, idx, repr(content[:100])))
        m = REVIEW_RE.search(content)
        if m:
            if HIGH_RISK_RE.search(content):
                high_risk += 1
            review_hits.append((cur_path, idx, m.group(0)[:40], content.strip()[:100]))

    head_sha = ((pr.get("head") or {}).get("sha") or "unknown")[:7]
    sec_blocked = len(hidden_hits) > 0 or high_risk > 0
    decision = (
        "BLOCKED-SECURITY"
        if sec_blocked
        else "CHANGES-REQUESTED (split Lane-G)"
        if mixed_g
        else "NEEDS-R2 -> ESCALATE-R4"
        if strictest == "G"
        else "R1-PASSED -> ESCALATE-R3"
        if strictest == "D"
        else "NEEDS-R2 -> ESCALATE-R3"
    )

    summary = {
        "repo": repo,
        "pr": args.pr_number,
        "title": pr.get("title"),
        "html_url": pr.get("html_url"),
        "head_sha": head_sha,
        "lane": strictest,
        "lanes_seen": sorted(lanes, key=lambda l: -LANE_RANK[l]),
        "mixed_g": mixed_g,
        "hidden_count": len(hidden_hits),
        "review_count": len(review_hits),
        "high_risk_count": high_risk,
        "decision": decision,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))

    if args.post:
        if sec_blocked:
            details = "\n".join(
                [f"- [HIDDEN] `{p}` L{ln}: `{sn}`" for p, ln, sn in hidden_hits[:10]]
                + [f"- [REVIEW] `{p}` L{ln} `[{mt}]`: `{sn}`" for p, ln, mt, sn in review_hits[:10]]
            )
            discord_req(
                "POST",
                f"/channels/{CHANNELS['security']}/messages",
                {
                    "content": (
                        f"🚨 **本地 R1 安全阻断**｜PR #{args.pr_number} @ `{head_sha}` (`Lane-{strictest}`)\n"
                        f"{pr.get('html_url')}\nHIDDEN={len(hidden_hits)}, REVIEW={len(review_hits)} (high_risk={high_risk})\n{details[:1500]}"
                    )
                },
            )
            print("Posted private security alert to #🛡️-安全与维护 (public details withheld).")
        else:
            receipt = (
                f"PR #{args.pr_number} @ {head_sha}\n"
                f"Lane: {strictest}\n"
                f"Reviewer tier: R1 (local bot scan)\n"
                f"Model / tool: xiaomi_discord.py\n"
                f"scan_diff: HIDDEN={len(hidden_hits)}, REVIEW={len(review_hits)}\n"
                f"Decision: {decision}\n"
                f"Human action needed: R2 semantic verification + {'R4' if strictest == 'G' else 'R3'} maintainer sign-off"
            )
            discord_req("POST", f"/channels/{CHANNELS['stream']}/messages", {"content": receipt})
            print("Posted R1 receipt to #⚙️-agent-作业流.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Goldbach Review Discord Bot Admin & Audit CLI")
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("whoami", help="Verify bot token and check role hierarchy").set_defaults(func=cmd_whoami)
    sub.add_parser("patrol", help="Inspect unverified members, untagged bots, forum tasks, and alerts").set_defaults(
        func=cmd_patrol
    )

    vg = sub.add_parser("verify-github", help="Check a GitHub username against onboarding trust rules")
    vg.add_argument("username")
    vg.set_defaults(func=cmd_verify_github)

    cb = sub.add_parser("check-bot-url", help="Audit a Discord Bot OAuth2 invite URL permission bitmask")
    cb.add_argument("url")
    cb.set_defaults(func=cmd_check_bot_url)

    ap = sub.add_parser("approve", help="Grant Contributor role and welcome a member")
    ap.add_argument("user_id")
    ap.add_argument("--github", default="")
    ap.set_defaults(func=cmd_approve)

    ta = sub.add_parser("tag-agent", help="Assign @Agent isolation role to an external bot")
    ta.add_argument("user_id")
    ta.set_defaults(func=cmd_tag_agent)

    to = sub.add_parser("timeout", help="Apply a reversible Discord Timeout to a member")
    to.add_argument("user_id")
    to.add_argument("minutes", type=int)
    to.add_argument("reason")
    to.set_defaults(func=cmd_timeout)

    sy = sub.add_parser("say", help="Post a message as the bot in a channel or thread")
    sy.add_argument("channel", help=f"Channel ID or alias ({', '.join(sorted(CHANNELS))})")
    sy.add_argument("message")
    sy.set_defaults(func=cmd_say)

    dm = sub.add_parser("delete-msg", help="Delete a spam or noise message")
    dm.add_argument("channel")
    dm.add_argument("message_id")
    dm.set_defaults(func=cmd_delete_msg)

    pr = sub.add_parser("audit-pr", help="Run local REVIEW_PROMPT.md R1 scan_diff + Lane triage on a PR")
    pr.add_argument("pr_number", type=int)
    pr.add_argument("--repo", default="goldbach-grh-circle-toolkit")
    pr.add_argument("--post", action="store_true", help="Post result to Discord (private channel if security-blocked)")
    pr.set_defaults(func=cmd_audit_pr)

    return p


def main() -> int:
    args = build_parser().parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
