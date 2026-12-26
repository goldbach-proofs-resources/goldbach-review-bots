#!/usr/bin/env python3
"""
Goldbach Review — Zero-Quota Discord & GitHub R1 Automation Engine.

Replaces all 6 Zapier Durable Workflows with a stateless, idempotent, zero-dependency
Python 3.9+ engine designed to run on GitHub Actions (unlimited free minutes on public
repos) or any local/self-hosted cron runner under the dedicated maintainer bot identity.

Subcommands:
  - sync-gate-and-relay : Auto-welcome, auto-tag external Bots (@Agent), #🚪-入群核验
                          GitHub verification & Bot OAuth2 permission auditing, and
                          #⚙️-agent-作业流 command / Section 8 Review Receipt relay.
  - sync-github-r1      : R1 PR Lane (G>C>M>A>D) triage, REVIEW_PROMPT.md scan_diff
                          hidden-Unicode & prompt-injection audit, Forum Task Board
                          lifecycle sync, and private #🛡️-安全与维护 alert routing.
  - run-ttl-watchdog    : 6-hour watchdog scanning CLAIMED Forum Posts for 75% TTL
                          reminders and automatic expiration back to OPEN.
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
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

# Monotonic Discord snowflake baseline set at the Zapier -> GitHub Actions cutover
# (2026-12-06T06:26:38Z) so pre-migration historical messages are never replayed.
DEFAULT_BASELINE_MSG_ID = 1579021232148447303
DEFAULT_BASELINE_ISO = "2026-12-06T06:26:38Z"


def _load_dotenv() -> None:
    """Load local .env file without overriding existing OS environment variables."""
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
        for raw in resolved.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = raw.strip()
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

ROLE_MAINTAINER = str((_CFG.get("roles") or {}).get("maintainer") or "1578028288872546427")
ROLE_AGENT = str((_CFG.get("roles") or {}).get("agent") or "1578028321206177822")
ROLE_CONTRIBUTOR = str((_CFG.get("roles") or {}).get("contributor") or "1578028354215608370")
ROLE_XIAOMI = str((_CFG.get("roles") or {}).get("xiaomi") or "1578043539370025174")

_CH = _CFG.get("channels") or {}
CH_GATE = str(_CH.get("gate") or "1578045227908988999")
CH_FORUM_BOARD = str(_CH.get("forum") or "1578029386987348038")
CH_PR_STATUS = str(_CH.get("status") or "1578028935977902163")
CH_PERIPHERAL = str(_CH.get("index") or "1578028998523494440")
CH_AGENT_STREAM = str(_CH.get("stream") or "1578029011840532480")
CH_GITHUB_RADAR = str(_CH.get("radar") or "1578029026226733099")
CH_SECURITY = str(_CH.get("security") or "1578029064084652052")

_TAGS = _CFG.get("forum_tags") or {}
TAG_OPEN = str(_TAGS.get("OPEN") or "1578029386987348039")
TAG_CLAIMED = str(_TAGS.get("CLAIMED") or "1578029386987348040")
TAG_BLOCKED = str(_TAGS.get("BLOCKED") or "1578029386987348041")
TAG_IN_REVIEW = str(_TAGS.get("IN_REVIEW") or "1578029386987348042")
TAG_DONE = str(_TAGS.get("DONE") or "1578029386987348043")
TAG_BLOCKED_SEC = str(_TAGS.get("BLOCKED-SECURITY") or "1578029386987348044")
TAG_LANE_G = str(_TAGS.get("Lane-G") or "1578029386987348045")
TAG_LANE_C = str(_TAGS.get("Lane-C") or "1578029386987348046")
TAG_LANE_M = str(_TAGS.get("Lane-M") or "1578029386987348047")
TAG_LANE_A = str(_TAGS.get("Lane-A") or "1578029386999791657")
TAG_LANE_D = str(_TAGS.get("Lane-D") or "1578029386999791658")
TAG_DESK_INDEX = str(_TAGS.get("desk-index") or "1578029386999791659")

STATUS_TAG_SET = {
    TAG_OPEN,
    TAG_CLAIMED,
    TAG_BLOCKED,
    TAG_IN_REVIEW,
    TAG_DONE,
    TAG_BLOCKED_SEC,
}
LANE_RANK = {"D": 1, "A": 2, "M": 3, "C": 4, "G": 5}
LANE_TAG = {
    "G": TAG_LANE_G,
    "C": TAG_LANE_C,
    "M": TAG_LANE_M,
    "A": TAG_LANE_A,
    "D": TAG_LANE_D,
}

SAFE_BOT_PERMS = str(_CFG.get("safe_external_bot_permissions") or "309237713984")
FORBIDDEN_BOT_BITS: list[tuple[int, str]] = [
    (3, "管理员 (Administrator)"),
    (5, "管理服务器 (Manage Guild)"),
    (28, "管理身份组 (Manage Roles)"),
    (4, "管理频道 (Manage Channels)"),
    (1, "踢除成员 (Kick Members)"),
    (2, "封禁成员 (Ban Members)"),
    (29, "管理 Webhook (Manage Webhooks)"),
    (13, "管理消息 (Manage Messages)"),
    (34, "管理子区 (Manage Threads)"),
    (17, "提及所有人 (Mention Everyone)"),
    (40, "管理成员禁言 (Moderate Members)"),
    (7, "查看审核日志 (View Audit Log)"),
    (0, "创建即时邀请 (Create Instant Invite)"),
    (27, "管理昵称 (Manage Nicknames)"),
    (30, "管理表情 (Manage Expressions)"),
    (33, "管理活动 (Manage Events)"),
    (36, "创建私密子区 (Create Private Threads)"),
]

SKIP_ISSUE_LABELS = {"research-log", "question", "wontfix", "duplicate", "invalid"}
TASK_ISSUE_LABELS = {
    "help-wanted",
    "good-first-issue",
    "ready",
    "community-tool",
    "ci-infra",
    "documentation",
    "rfc",
    "research-handoff",
    "bug",
    "enhancement",
}
TASK_TITLE_PREFIX = re.compile(r"^\[(社区工具候选|TASK|RFC|CI|BUG|KIT|DOCS|VERIFY)\]", re.IGNORECASE)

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

MONITORED_REPOS = [
    ("goldbach-proofs-resources/goldbach-grh-circle-toolkit", "toolkit"),
    ("goldbach-proofs-resources/goldbach-desk-index", "desk-index"),
]


# ---------------------------------------------------------------------------
# Pure Parsing, Triage, and Audit Helpers (100% unit-testable offline)
# ---------------------------------------------------------------------------


def trim_text(text: Any, max_len: int) -> str:
    if not isinstance(text, str):
        return ""
    clean = re.sub(r"\s+", " ", text).strip()
    return f"{clean[: max_len - 1]}…" if len(clean) > max_len else clean


def short_sha(sha: Any) -> str:
    return sha[:7] if isinstance(sha, str) and len(sha) >= 7 else "unknown"


def extract_github_username(text: str) -> str | None:
    patterns = [
        re.compile(
            r"VERIFY\s*[|｜]\s*(?:github\s*[=：:]+\s*)?@?([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)",
            re.IGNORECASE,
        ),
        re.compile(
            r"https?://github\.com/([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)(?:/|$|\s|\?)",
            re.IGNORECASE,
        ),
        re.compile(
            r"github\s*[=：:]+\s*@?([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)",
            re.IGNORECASE,
        ),
    ]
    for rx in patterns:
        m = rx.search(text)
        if m:
            return m.group(1)
    return None


def audit_bot_invite_url(raw_url: str) -> dict[str, Any]:
    parsed = urllib.parse.urlparse(raw_url.strip())
    host = (parsed.hostname or "").lower()
    if host not in {"discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"}:
        return {"valid_url": False, "passed": False, "reason": f"非官方 Discord 授权域名：{host}"}
    qs = urllib.parse.parse_qs(parsed.query)
    client_id = (qs.get("client_id") or [""])[0]
    if not re.fullmatch(r"\d{17,22}", client_id):
        return {"valid_url": False, "passed": False, "reason": "缺少有效的数字 client_id"}
    scopes = [s.lower() for s in re.split(r"[\s,+]+", (qs.get("scope") or [""])[0]) if s]
    perms_str = (qs.get("permissions") or ["0"])[0]
    if not perms_str.isdigit():
        return {"valid_url": False, "passed": False, "reason": f"permissions 参数不是合法整数：{perms_str}"}

    perms = int(perms_str)
    violations: list[str] = []
    if "bot" not in scopes:
        violations.append("Scopes 缺少 `bot`")
    extra_scopes = [s for s in scopes if s not in {"bot", "applications.commands"}]
    if extra_scopes:
        violations.append(f"Scopes 含多余范围：{', '.join(extra_scopes)}")
    for bit, label in FORBIDDEN_BOT_BITS:
        if perms & (1 << bit):
            violations.append(label)

    safe_url = f"https://discord.com/oauth2/authorize?client_id={client_id}&permissions={SAFE_BOT_PERMS}&scope=bot"
    return {
        "valid_url": True,
        "passed": len(violations) == 0,
        "client_id": client_id,
        "perms_str": perms_str,
        "scopes": scopes,
        "violations": violations,
        "safe_url": safe_url,
    }


def parse_relay_command(text: str) -> tuple[str, dict[str, str]] | None:
    first_line = text.splitlines()[0].strip().strip("`").strip() if text.strip() else ""
    m = re.match(r"^(CLAIM|PROGRESS|BLOCKED|HANDOFF|RELEASE)\s*[|｜]\s*(.+)$", first_line, re.IGNORECASE)
    if not m:
        return None
    cmd = m.group(1).upper()
    fields: dict[str, str] = {}
    for part in [p.strip() for p in re.split(r"[|｜]", m.group(2)) if p.strip()]:
        if "=" in part:
            k, v = part.split("=", 1)
            k = k.strip().lower()
            v = v.strip()
            if k and v:
                fields[k] = v
        elif "task" not in fields:
            fields["task"] = part
        elif "note" not in fields:
            fields["note"] = part
    return cmd, fields


def parse_review_receipt(text: str) -> dict[str, str] | None:
    pr_m = re.search(r"PR\s*#(\d+)", text, re.IGNORECASE)
    dec_m = re.search(
        r"(?:Decision|Verdict)\s*[：:]\s*`?(BLOCKED-SECURITY|CHANGES-REQUESTED|APPROVE-RECOMMENDED|ESCALATE-R3|ESCALATE-R4|NEEDS-R2)`?",
        text,
        re.IGNORECASE,
    )
    if not pr_m or not dec_m:
        return None
    sha_m = re.search(r"@\s+`?([0-9a-f]{7,40})`?\b", text, re.IGNORECASE) or re.search(
        r"\bHEAD\s*[=：:]\s*`?([0-9a-f]{7,40})`?\b", text, re.IGNORECASE
    )
    lane_m = re.search(r"Lane\s*[：:]\s*`?(?:Lane-)?([GAMCD])\b", text, re.IGNORECASE)
    model_m = re.search(r"Model\s*/\s*tool\s*[：:]\s*(.+)", text, re.IGNORECASE)
    human_m = re.search(r"Human action needed\s*[：:]\s*(.+)", text, re.IGNORECASE)
    return {
        "pr_num": pr_m.group(1),
        "head_sha": sha_m.group(1)[:7] if sha_m else "unknown",
        "lane": lane_m.group(1).upper() if lane_m else "?",
        "decision": dec_m.group(1).upper(),
        "model": trim_text(model_m.group(1), 80) if model_m else "unspecified",
        "human_action": trim_text(human_m.group(1), 200) if human_m else "见完整回执",
    }


def classify_file_lane(filename: str, patch: str = "") -> str:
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
    if filename.startswith(("scripts/", "tests/")) or re.search(
        r"\.(py|mjs|js|ts|sh|ps1|cmd|bat|cpp|c|rs)$", filename, re.IGNORECASE
    ):
        return "C"
    if filename.startswith(("lean/", "docs/attribution.d/")) or filename == "ATTRIBUTION.md":
        return "M"
    if filename.startswith("skills/") or re.fullmatch(r"docs/tooling/AGENT_.*\.md", filename) or filename == "CONTRIBUTING.md":
        return "A"
    return "D"


def triage_pr_files(files: list[dict[str, str]]) -> dict[str, Any]:
    if not files:
        return {
            "lane": "D",
            "lanes_seen": ["D"],
            "mixed_g": False,
            "approval_required": "R3（非作者维护者）",
            "touched_summary": "（未获取到文件清单）",
        }
    seen = {classify_file_lane(f.get("filename", ""), f.get("patch", "")) for f in files}
    strictest = max(seen, key=lambda l: LANE_RANK[l])
    lanes_seen = sorted(seen, key=lambda l: -LANE_RANK[l])
    mixed_g = "G" in seen and len(seen) > 1
    approval_required = (
        "R4（@Crescent12138 + 1 维护者）"
        if strictest == "G"
        else "R3（非作者维护者读回执后批准）"
        if strictest == "D"
        else "R3（人类维护者终审；须先完成 R2 语义审查）"
    )
    names = [f.get("filename", "") for f in files[:8]]
    touched = f"{', '.join(names)} 等共 {len(files)} 个文件" if len(files) > 8 else ", ".join(names)
    return {
        "lane": strictest,
        "lanes_seen": lanes_seen,
        "mixed_g": mixed_g,
        "approval_required": approval_required,
        "touched_summary": touched,
    }


def scan_diff_text(diff_text: str) -> dict[str, Any]:
    hidden_count = 0
    review_count = 0
    high_risk_count = 0
    findings: list[dict[str, Any]] = []
    cur_path = "?"

    for idx, line in enumerate(diff_text.splitlines(), 1):
        if line.startswith("+++ "):
            cur_path = line[4:].strip().removeprefix("b/")
            continue
        if not line.startswith("+") or line.startswith("+++"):
            continue
        content = line[1:]
        if HIDDEN_RE.search(content):
            hidden_count += 1
            if len(findings) < 15:
                findings.append(
                    {
                        "kind": "HIDDEN",
                        "path": cur_path,
                        "line": idx,
                        "match": "invisible/bidi-unicode",
                        "snippet": repr(content[:100]),
                    }
                )
        m = REVIEW_RE.search(content)
        if m:
            review_count += 1
            if HIGH_RISK_RE.search(content):
                high_risk_count += 1
            if len(findings) < 15:
                findings.append(
                    {
                        "kind": "REVIEW",
                        "path": cur_path,
                        "line": idx,
                        "match": m.group(0)[:40],
                        "snippet": content.strip()[:110],
                    }
                )
    return {
        "hidden_count": hidden_count,
        "review_count": review_count,
        "high_risk_count": high_risk_count,
        "findings": findings,
    }


def should_issue_enter_task_board(title: str, label_names: list[str]) -> tuple[bool, str]:
    lower = [l.lower() for l in label_names]
    for lbl in lower:
        if lbl in SKIP_ISSUE_LABELS:
            return False, f"skip-label:{lbl}"
    for lbl in lower:
        if lbl in TASK_ISSUE_LABELS:
            return True, f"label:{lbl}"
    if TASK_TITLE_PREFIX.search(title.strip()):
        return True, "structured-title-prefix"
    return False, "no-task-label-or-prefix"


def infer_issue_lane(title: str, label_names: list[str]) -> str:
    lower = {l.lower() for l in label_names}
    if "security" in lower or "ci-infra" in lower or re.match(r"^\[CI\]", title, re.IGNORECASE):
        return "G"
    if "bug" in lower or re.match(r"^\[BUG\]", title, re.IGNORECASE):
        return "C"
    if "community-tool" in lower or "社区工具候选" in title or re.match(r"^\[KIT\]", title, re.IGNORECASE):
        return "M"
    if "documentation" in lower or re.match(r"^\[DOCS\]", title, re.IGNORECASE):
        return "D"
    return "C"


def replace_status_tag(existing: list[str], new_status_tag: str, extra_tags: list[str] | None = None) -> list[str]:
    kept = [t for t in existing if t not in STATUS_TAG_SET]
    out: list[str] = [new_status_tag]
    for t in kept + (extra_tags or []):
        if t and t not in out:
            out.append(t)
    return out[:5]


def parse_ttl_hours(raw: str | None) -> float:
    if not raw:
        return 24.0
    m = re.search(r"(\d+(?:\.\d+)?)\s*h", raw, re.IGNORECASE)
    try:
        val = float(m.group(1) if m else raw)
    except ValueError:
        return 24.0
    if val <= 0:
        return 24.0
    return min(max(val, 1.0), 336.0)


def extract_task_tag(name: str) -> str:
    m = re.search(r"\[([a-zA-Z0-9_-]+#\d+)\]", name)
    return m.group(1) if m else name[:32]


# ---------------------------------------------------------------------------
# HTTP Clients (Discord + GitHub) with Rate-Limit Handling
# ---------------------------------------------------------------------------


class HttpClient:
    def __init__(self, discord_token: str, github_token: str, dry_run: bool = False):
        self.discord_token = discord_token
        self.github_token = github_token
        self.dry_run = dry_run

    def _request(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        body: Any = None,
        expect_text: bool = False,
        retries: int = 3,
    ) -> tuple[int, Any]:
        data = None
        req_headers = dict(headers)
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")

        for attempt in range(retries):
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
                if exc.code == 429 and attempt + 1 < retries:
                    wait = 2.0
                    if isinstance(parsed, dict) and isinstance(parsed.get("retry_after"), (int, float)):
                        wait = min(float(parsed["retry_after"]) + 0.5, 15.0)
                    time.sleep(wait)
                    continue
                return exc.code, parsed
            except urllib.error.URLError:
                if attempt + 1 < retries:
                    time.sleep(1.5)
                    continue
                return 0, None
        return 0, None

    def discord(self, method: str, path: str, body: Any = None) -> tuple[int, Any]:
        if self.dry_run and method != "GET":
            print(f"[DRY-RUN] Discord {method} {path}: {str(body)[:160]}")
            return 200, {"id": "dry-run-id"}
        url = f"https://discord.com/api/v10{path}"
        headers = {
            "Authorization": f"Bot {self.discord_token}",
            "User-Agent": "GoldbachReviewBot/2.0 (https://github.com/goldbach-proofs-resources/goldbach-review-bots)",
        }
        status, parsed = self._request(method, url, headers, body=body)
        if status == 0 or status >= 400:
            if isinstance(parsed, dict):
                err_code = parsed.get("code")
                err_msg = trim_text(str(parsed.get("message", "")), 160)
                print(
                    f"[WARN] Discord {method} {path} -> HTTP {status} (code={err_code}, msg={err_msg})",
                    file=sys.stderr,
                )
            else:
                print(
                    f"[WARN] Discord {method} {path} -> HTTP {status} ({trim_text(str(parsed), 160)})",
                    file=sys.stderr,
                )
        return status, parsed

    def react(self, channel_id: str, message_id: str, emoji: str) -> None:
        encoded = urllib.parse.quote(emoji)
        self.discord("PUT", f"/channels/{channel_id}/messages/{message_id}/reactions/{encoded}/@me")

    def github(self, path_or_url: str, accept: str = "application/vnd.github+json", expect_text: bool = False) -> tuple[int, Any]:
        url = path_or_url if path_or_url.startswith("http") else f"https://api.github.com{path_or_url}"
        headers = {
            "Accept": accept,
            "User-Agent": "GoldbachReviewBot/2.0",
        }
        if self.github_token:
            headers["Authorization"] = f"Bearer {self.github_token}"
        return self._request("GET", url, headers, expect_text=expect_text)


def resolve_tokens() -> tuple[str, str]:
    discord_token = (
        os.environ.get("DISCORD_BOT_TOKEN") or os.environ.get("XIAOMI_DISCORD_BOT_TOKEN") or ""
    ).strip()
    gh_token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if not gh_token:
        try:
            proc = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, timeout=5)
            if proc.returncode == 0 and proc.stdout.strip():
                gh_token = proc.stdout.strip()
        except OSError:
            pass
    return discord_token, gh_token


def has_bot_reaction(msg: dict[str, Any]) -> bool:
    return any(bool(r.get("me")) for r in (msg.get("reactions") or []))


def list_forum_threads(client: HttpClient, include_archived: bool = False) -> list[dict[str, Any]]:
    threads: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    st, body = client.discord("GET", f"/guilds/{GUILD_ID}/threads/active")
    # R1 uses the board as its durable record. Never create cards on a partial read.
    if include_archived and (st != 200 or not isinstance(body, dict) or not isinstance(body.get("threads"), list)):
        raise RuntimeError("Cannot load active forum threads for R1 sync")
    if st == 200 and isinstance(body, dict):
        for t in body.get("threads") or []:
            if str(t.get("parent_id", "")) == CH_FORUM_BOARD:
                tid = str(t.get("id", ""))
                if tid and tid not in seen_ids:
                    seen_ids.add(tid)
                    threads.append(t)
    if include_archived:
        url = f"/channels/{CH_FORUM_BOARD}/threads/archived/public?limit=50"
        before = ""
        while True:
            path = url + ("&" + urllib.parse.urlencode({"before": before}) if before else "")
            st_a, body_a = client.discord("GET", path)
            if st_a != 200 or not isinstance(body_a, dict) or not isinstance(body_a.get("threads"), list):
                raise RuntimeError("Cannot load archived forum threads for R1 sync")
            page = body_a["threads"]
            for t in page:
                tid = str(t.get("id", ""))
                if tid and tid not in seen_ids:
                    seen_ids.add(tid)
                    threads.append(t)
            if not body_a.get("has_more"):
                break
            cursor = (page[-1].get("thread_metadata") or {}).get("archive_timestamp") if page else None
            if not cursor or (before and cursor >= before):
                raise RuntimeError("Archived forum pagination stalled")
            before = cursor
    return threads


def find_forum_post(threads: list[dict[str, Any]], task_key: str) -> dict[str, Any] | None:
    needle = task_key if task_key.startswith("[") else f"[{task_key}]"
    alt_num = task_key.lstrip("#")
    for t in threads:
        name = str(t.get("name", ""))
        if needle in name or (alt_num.isdigit() and f"#{alt_num}]" in name):
            return {
                "id": str(t.get("id", "")),
                "name": name,
                "applied_tags": [str(x) for x in (t.get("applied_tags") or [])],
                "archived": bool((t.get("thread_metadata") or {}).get("archived")),
            }
    return None


# ---------------------------------------------------------------------------
# Engine Job 1: Gatekeeper + Auto-Welcome/Bot-Tag + Forum Task Relay
# ---------------------------------------------------------------------------


def run_sync_gate_and_relay(client: HttpClient, baseline_msg_id: int) -> dict[str, int]:
    stats = {"bots_tagged": 0, "humans_welcomed": 0, "gate_handled": 0, "relay_handled": 0}

    # 1. Fetch guild members -> auto-tag new external bots & welcome unverified humans
    m_st, members = client.discord("GET", f"/guilds/{GUILD_ID}/members?limit=500")
    members_by_id: dict[str, dict[str, Any]] = {}
    if m_st == 200 and isinstance(members, list):
        for m in members:
            u = m.get("user") or {}
            uid = str(u.get("id", ""))
            if uid:
                members_by_id[uid] = m

    g_st, gate_msgs_raw = client.discord("GET", f"/channels/{CH_GATE}/messages?limit=40")
    gate_msgs = list(reversed(gate_msgs_raw)) if (g_st == 200 and isinstance(gate_msgs_raw, list)) else []
    already_mentioned_in_gate = "\n".join(str(m.get("content", "")) for m in gate_msgs)

    now_utc = dt.datetime.now(dt.timezone.utc)
    for uid, m in members_by_id.items():
        u = m.get("user") or {}
        roles = {str(r) for r in (m.get("roles") or [])}
        uname = str(u.get("username", "member"))

        if u.get("bot"):
            if uid in {ZAPIER_BOT_ID, XIAOMI_BOT_ID} or ROLE_AGENT in roles:
                continue
            r_st, _ = client.discord("PUT", f"/guilds/{GUILD_ID}/members/{uid}/roles/{ROLE_AGENT}")
            client.discord(
                "POST",
                f"/channels/{CH_SECURITY}/messages",
                {
                    "content": (
                        f"[GATE-ACK] 🤖 检测到新外部 Bot 入群：<@{uid}>（`{uname}`）｜"
                        f"自动贴 `🤖 Agent` 隔离组：{'成功 ✅' if r_st in (200, 204) else f'失败 HTTP {r_st} ⚠️（请确认小咪角色在 Agent 上方）'}"
                    )
                },
            )
            client.discord(
                "POST",
                f"/channels/{CH_AGENT_STREAM}/messages",
                {
                    "content": (
                        f"[GATE-ACK] 🤖 欢迎新 Agent 分身 <@{uid}> 报到！已自动贴上 `🤖 Agent` 隔离身份组，"
                        "请在本频道按标准格式发送 `CLAIM / PROGRESS / HANDOFF` 与 Review Receipt。"
                    )
                },
            )
            stats["bots_tagged"] += 1
        else:
            if ROLE_MAINTAINER in roles or ROLE_CONTRIBUTOR in roles:
                continue
            joined_raw = m.get("joined_at") or ""
            try:
                joined_dt = dt.datetime.fromisoformat(joined_raw.replace("Z", "+00:00"))
            except ValueError:
                continue
            if (now_utc - joined_dt).total_seconds() > 86400:
                continue
            if f"<@{uid}>" in already_mentioned_in_gate:
                continue
            client.discord(
                "POST",
                f"/channels/{CH_GATE}/messages",
                {
                    "content": (
                        f"[GATE-ACK] 👋 欢迎 <@{uid}> 来到 **Goldbach Review**！\n"
                        "请直接回复你的 GitHub 用户名完成自动核验（解锁全服讨论区与任务大厅）：\n"
                        "`VERIFY | github=<你的GitHub用户名>`"
                    )
                },
            )
            stats["humans_welcomed"] += 1

    # 2. Process new messages in #🚪-入群核验
    for msg in gate_msgs:
        mid = str(msg.get("id", ""))
        if not mid.isdigit() or int(mid) <= baseline_msg_id:
            continue
        if has_bot_reaction(msg):
            continue
        author = msg.get("author") or {}
        author_id = str(author.get("id", ""))
        author_name = str(author.get("username", "member"))
        content = str(msg.get("content") or "").strip()
        mtype = msg.get("type", 0)
        if not content or mtype not in (0, 19):
            continue
        if "[GATE-ACK]" in content or author.get("bot") or author_id in {ZAPIER_BOT_ID, XIAOMI_BOT_ID}:
            continue

        # 2a. Maintainer quick commands
        mod_m = re.match(r"^(APPROVE|TAG_AGENT|TIMEOUT)\s+<@!?(\d+)>(?:\s+(.+))?$", content, re.IGNORECASE)
        if mod_m:
            cmd = mod_m.group(1).upper()
            target_id = mod_m.group(2)
            rest = (mod_m.group(3) or "").strip()
            caller_roles = {str(r) for r in (members_by_id.get(author_id, {}).get("roles") or [])}
            if author_id != OWNER_ID and ROLE_MAINTAINER not in caller_roles:
                client.discord(
                    "POST",
                    f"/channels/{CH_GATE}/messages",
                    {"content": f"[GATE-ACK] ⛔ <@{author_id}> 仅 `👑 Maintainer` 可使用 `{cmd}` 管理指令。"},
                )
                client.react(CH_GATE, mid, "⛔")
                stats["gate_handled"] += 1
                continue

            if cmd in ("APPROVE", "TAG_AGENT"):
                role_id = ROLE_CONTRIBUTOR if cmd == "APPROVE" else ROLE_AGENT
                role_lbl = "🧮 Contributor" if cmd == "APPROVE" else "🤖 Agent"
                r_st, _ = client.discord("PUT", f"/guilds/{GUILD_ID}/members/{target_id}/roles/{role_id}")
                client.discord(
                    "POST",
                    f"/channels/{CH_GATE}/messages",
                    {
                        "content": (
                            f"[GATE-ACK] ✅ 已由维护者 <@{author_id}> 批准，向 <@{target_id}> 赋予 `{role_lbl}` 身份组！"
                            if r_st in (200, 204)
                            else f"[GATE-ACK] ⚠️ 赋予 `{role_lbl}` 失败（HTTP {r_st}），请确认角色排序中 `小咪` 高于 `{role_lbl}`。"
                        )
                    },
                )
                client.react(CH_GATE, mid, "✅" if r_st in (200, 204) else "⚠️")
            else:
                parts = rest.split()
                mins = 60
                reason = rest or "违反群规/核验异常"
                if parts and re.fullmatch(r"\d+m?", parts[0], re.IGNORECASE):
                    mins = max(1, min(int(re.sub(r"m$", "", parts[0], flags=re.IGNORECASE)), 10080))
                    reason = " ".join(parts[1:]) or "违反群规/核验异常"
                until = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=mins)).isoformat()
                t_st, _ = client.discord(
                    "PATCH",
                    f"/guilds/{GUILD_ID}/members/{target_id}",
                    {"communication_disabled_until": until},
                )
                client.discord(
                    "POST",
                    f"/channels/{CH_SECURITY}/messages",
                    {
                        "content": (
                            f"[GATE-ACK] 🔇 维护者 <@{author_id}> 对 <@{target_id}> 施加 `{mins}m` 临时禁言"
                            f"（状态：{'成功' if t_st == 200 else f'失败 {t_st}'}）｜原因：{reason}"
                        )
                    },
                )
                client.react(CH_GATE, mid, "✅" if t_st == 200 else "⚠️")
            stats["gate_handled"] += 1
            continue

        # 2b. External Bot OAuth2 URL audit
        oauth_m = re.search(
            r"https?://(?:(?:ptb|canary)\.)?discord(?:app)?\.com/oauth2/authorize[^\s>)]+",
            content,
            re.IGNORECASE,
        )
        if oauth_m or re.match(r"^BOT\s*[|｜]", content, re.IGNORECASE):
            owner_m = re.search(r"owner\s*[=：:]+\s*([^\s|｜]+)", content, re.IGNORECASE)
            owner_tag = owner_m.group(1) if owner_m else f"@{author_name}"
            if not oauth_m:
                client.discord(
                    "POST",
                    f"/channels/{CH_GATE}/messages",
                    {
                        "content": (
                            f"[GATE-ACK] <@{author_id}> 未检测到 Discord OAuth2 授权链接，请按格式发送：\n"
                            "`BOT | owner=<你的GitHub名> | url=https://discord.com/oauth2/authorize?...`"
                        )
                    },
                )
                client.react(CH_GATE, mid, "❌")
                stats["gate_handled"] += 1
                continue

            audit = audit_bot_invite_url(oauth_m.group(0))
            if not audit["valid_url"] or not audit["passed"]:
                issues = (
                    f"• {audit['reason']}"
                    if not audit["valid_url"]
                    else "\n".join(f"• ❌ 检测到禁止勾选的高危/越权项：**{v}**" for v in audit["violations"])
                )
                safe_line = (
                    f"\n\n**请改用以下安全最小权限链接重新提交**：\n{audit['safe_url']}" if audit["valid_url"] else ""
                )
                client.discord(
                    "POST",
                    f"/channels/{CH_GATE}/messages",
                    {
                        "embeds": [
                            {
                                "title": "🛡️ Bot 邀请链接权限体检未通过（已自动拦截）",
                                "description": f"<@{author_id}> 提交的 Bot 链接存在越权或格式风险：\n{issues}{safe_line}",
                                "color": 15158332,
                                "footer": {"text": "[GATE-ACK] 外部 Bot 仅允许最小 6 项权限，严禁管理类权限"},
                            }
                        ]
                    },
                )
                client.react(CH_GATE, mid, "🛡️")
            else:
                client.discord(
                    "POST",
                    f"/channels/{CH_GATE}/messages",
                    {
                        "content": (
                            f"[GATE-ACK] ✅ <@{author_id}> 提交的 Bot（`client_id={audit['client_id']}`）权限位体检通过"
                            f"（`permissions={audit['perms_str']}`，零高危权限）！已转发维护者一键授权，进群后自动贴 `🤖 Agent`。"
                        )
                    },
                )
                client.discord(
                    "POST",
                    f"/channels/{CH_SECURITY}/messages",
                    {
                        "embeds": [
                            {
                                "title": "🤖 外部 Agent Bot 权限体检通过｜待维护者一键放行",
                                "description": (
                                    f"• **申请人**：<@{author_id}>（`{owner_tag}`）\n"
                                    f"• **Bot Client ID**：`{audit['client_id']}`\n"
                                    f"• **权限整数 / Scope**：`{audit['perms_str']}` / `{', '.join(audit['scopes'])}`（零高危项）\n"
                                    f"• **一键授权链接**：{oauth_m.group(0)}\n\n"
                                    "*点击拉进服务器后，系统会自动贴上 `🤖 Agent` 隔离身份组。*"
                                ),
                                "color": 3066993,
                                "footer": {"text": "[GATE-ACK] OAuth2 权限位掩码已核验"},
                            }
                        ]
                    },
                )
                client.react(CH_GATE, mid, "✅")
            stats["gate_handled"] += 1
            continue

        # 2c. Human GitHub auto-verification
        gh_user = extract_github_username(content)
        if not gh_user:
            continue
        author_roles = {str(r) for r in (members_by_id.get(author_id, {}).get("roles") or [])}
        if ROLE_CONTRIBUTOR in author_roles or ROLE_MAINTAINER in author_roles:
            client.react(CH_GATE, mid, "✅")
            continue

        g_code, gh_data = client.github(f"/users/{urllib.parse.quote(gh_user)}")
        if g_code != 200 or not isinstance(gh_data, dict) or gh_data.get("type") != "User":
            client.discord(
                "POST",
                f"/channels/{CH_GATE}/messages",
                {
                    "content": (
                        f"[GATE-ACK] ❌ <@{author_id}> 没在 GitHub 查到个人账号 `{gh_user}`（HTTP {g_code}），"
                        "请检查拼写后重发 `VERIFY | github=<你的GitHub用户名>`。"
                    )
                },
            )
            client.react(CH_GATE, mid, "❌")
            stats["gate_handled"] += 1
            continue

        created = str(gh_data.get("created_at") or "")
        age_days = 0
        if created:
            try:
                age_days = (now_utc - dt.datetime.fromisoformat(created.replace("Z", "+00:00"))).days
            except ValueError:
                pass
        repos = int(gh_data.get("public_repos") or 0)
        followers = int(gh_data.get("followers") or 0)
        login = str(gh_data.get("login") or gh_user)
        html_url = str(gh_data.get("html_url") or f"https://github.com/{login}")

        if not (age_days >= 7 or repos >= 1 or followers >= 1):
            client.discord(
                "POST",
                f"/channels/{CH_GATE}/messages",
                {
                    "content": (
                        f"[GATE-ACK] ⏳ <@{author_id}> 查到 GitHub 账号 `@{login}`，"
                        "但该号注册不满 7 天且暂无公开仓库，已自动转维护者快速复核，请稍候~"
                    )
                },
            )
            client.discord(
                "POST",
                f"/channels/{CH_SECURITY}/messages",
                {
                    "embeds": [
                        {
                            "title": "🔍 新人核验需维护者确认（新注册空号）",
                            "description": (
                                f"• **Discord 成员**：<@{author_id}>（`@{author_name}`）\n"
                                f"• **GitHub**：{html_url}（注册 `{age_days}天` · 仓库 `{repos}` · 关注 `{followers}`）\n"
                                f"• **一键放行**：去 <#{CH_GATE}> 发送 `APPROVE <@{author_id}>`"
                            ),
                            "color": 15105570,
                        }
                    ]
                },
            )
            client.react(CH_GATE, mid, "⏳")
        else:
            r_st, _ = client.discord("PUT", f"/guilds/{GUILD_ID}/members/{author_id}/roles/{ROLE_CONTRIBUTOR}")
            ok = r_st in (200, 204)
            client.discord(
                "POST",
                f"/channels/{CH_GATE}/messages",
                {
                    "embeds": [
                        {
                            "title": "✅ 核验通过！欢迎加入 Goldbach Review" if ok else "⚠️ GitHub 已核验，但角色发放受阻",
                            "description": (
                                f"欢迎 <@{author_id}>（GitHub `@{login}`）！已赋予 **`🧮 Contributor`** 身份组并解锁全服频道：\n"
                                f"• 接任务与审稿：前往 <#{CH_FORUM_BOARD}>\n"
                                f"• 接入你的 AI Agent：查看 <#{CH_AGENT_STREAM}> 置顶教程"
                                if ok
                                else f"已核验 GitHub `@{login}`，但发角色返回 HTTP `{r_st}`（维护者需确认 `小咪` 身份组排在 `🧮 Contributor` 上方）。"
                            ),
                            "color": 3066993 if ok else 15105570,
                            "footer": {"text": "[GATE-ACK] GitHub 自动核验"},
                        }
                    ]
                },
            )
            client.discord(
                "POST",
                f"/channels/{CH_SECURITY}/messages",
                {
                    "content": (
                        f"[GATE-ACK] ✅ `[GATE:PASS]` <@{author_id}> → GitHub `@{login}`"
                        f"（注册 {age_days}d · repos={repos}）｜发 `Contributor` 结果：{'OK' if ok else f'HTTP {r_st}'}"
                    )
                },
            )
            client.react(CH_GATE, mid, "✅" if ok else "⚠️")
        stats["gate_handled"] += 1

    # 3. Process new commands & Section 8 Review Receipts in #⚙️-agent-作业流
    s_st, stream_msgs_raw = client.discord("GET", f"/channels/{CH_AGENT_STREAM}/messages?limit=30")
    stream_msgs = list(reversed(stream_msgs_raw)) if (s_st == 200 and isinstance(stream_msgs_raw, list)) else []
    active_threads: list[dict[str, Any]] | None = None

    for msg in stream_msgs:
        mid = str(msg.get("id", ""))
        if not mid.isdigit() or int(mid) <= baseline_msg_id:
            continue
        if has_bot_reaction(msg):
            continue
        author = msg.get("author") or {}
        author_id = str(author.get("id", ""))
        content = str(msg.get("content") or "").strip()
        mtype = msg.get("type", 0)
        if not content or mtype not in (0, 19):
            continue
        if "[BOT-ACK]" in content or "[GATE-ACK]" in content or author_id in {ZAPIER_BOT_ID, XIAOMI_BOT_ID}:
            continue

        sender_label = f"<@{author_id}>" if author_id else f"@{author.get('username', 'agent')}"
        msg_link = f"https://discord.com/channels/{GUILD_ID}/{CH_AGENT_STREAM}/{mid}"

        cmd_parsed = parse_relay_command(content)
        if cmd_parsed:
            cmd, fields = cmd_parsed
            if active_threads is None:
                active_threads = list_forum_threads(client, include_archived=False)
            task = fields.get("task", "未指定任务")
            actor = fields.get("actor", sender_label)
            head = fields.get("head", "未指定")
            ttl = fields.get("ttl", "24h")
            scope = fields.get("scope") or fields.get("note") or "见上文"
            status_txt = fields.get("status") or fields.get("note") or "进行中"
            next_txt = fields.get("next", "待确认")
            reason = fields.get("reason") or fields.get("note") or "见上文"
            unblock = fields.get("unblock", "待确认")
            result_txt = fields.get("result", "INFO").upper()
            evidence = fields.get("evidence", "未附链接")
            log_url = fields.get("log", msg_link)

            target = find_forum_post(active_threads, task)
            tag_by_cmd = {
                "CLAIM": TAG_CLAIMED,
                "BLOCKED": TAG_BLOCKED,
                "HANDOFF": TAG_IN_REVIEW,
                "RELEASE": TAG_OPEN,
            }
            new_tag = tag_by_cmd.get(cmd)
            if target and new_tag:
                next_tags = replace_status_tag(target["applied_tags"], new_tag)
                client.discord("PATCH", f"/channels/{target['id']}", {"applied_tags": next_tags})
                target["applied_tags"] = next_tags

            status_embed: dict[str, Any] | None = None
            if cmd == "CLAIM":
                forum_msg = f"[BOT-ACK] 👀 **已登记认领**｜认领方：{actor}｜基准提交：`{head}`｜时限：`{ttl}`\n• 范围：{scope}\n• 作业记录：{msg_link}"
                ack_msg = f"[BOT-ACK] 👀 已同步认领 `{task}` → " + (f"<#{target['id']}>（标签已切 `👀 CLAIMED`）" if target else "（未找到匹配论坛帖，已登记流水）")
            elif cmd == "PROGRESS":
                forum_msg = f"[BOT-ACK] 🛠️ **进度更新（TTL 已刷新）**｜HEAD：`{head}`｜进展：{status_txt}｜下一步：{next_txt}\n• 作业记录：{msg_link}"
                ack_msg = f"[BOT-ACK] 🛠️ 已刷新 `{task}` 进度 → " + (f"<#{target['id']}>" if target else "已记录")
            elif cmd == "BLOCKED":
                forum_msg = f"[BOT-ACK] 🚧 **已标记阻塞**｜原因：{reason}｜解锁条件：{unblock}（上报：{actor}）"
                target_ref = f"<#{target['id']}>" if target else "无"
                ack_msg = f"[BOT-ACK] 🚧 已标记 `{task}` 阻塞并同步状态墙 → " + (f"{target_ref}（标签已切 `🚧 BLOCKED`）" if target else "已同步")
                status_embed = {
                    "title": f"[BLOCKED] [{task}]",
                    "description": f"阻塞原因：{reason}\n解锁条件：{unblock}\n上报人：{actor}｜论坛帖：{target_ref}",
                    "color": 15105570,
                }
            elif cmd == "HANDOFF":
                forum_msg = f"[BOT-ACK] 🧪 **已收到交棒**｜HEAD：`{head}`｜结果：`{result_txt}`\n• 证据：{evidence}\n• 日志：{log_url}\n• 下一棒：{next_txt}"
                ack_msg = f"[BOT-ACK] 🧪 已交棒 `{task}` 并同步状态墙 → " + (f"<#{target['id']}>（标签已切 `🧪 IN_REVIEW`）" if target else "已同步")
                status_embed = {
                    "title": f"[NEED_REVIEW] [{task}] [HEAD:{head}]",
                    "description": f"交棒结果：`{result_txt}`\n下一棒：{next_txt}\n证据：{evidence}\n日志：{log_url}",
                    "color": 3447003,
                }
            else:
                forum_msg = f"[BOT-ACK] 🧊 **任务已释放，重新开放认领**｜原因：{reason}（原认领：{actor}）"
                ack_msg = f"[BOT-ACK] 🧊 已释放 `{task}` → " + (f"<#{target['id']}>（标签已切回 `🆕 OPEN`）" if target else "已记录")

            if target:
                client.discord("POST", f"/channels/{target['id']}/messages", {"content": forum_msg[:1900]})
            client.discord("POST", f"/channels/{CH_AGENT_STREAM}/messages", {"content": ack_msg[:1900]})
            if status_embed:
                client.discord("POST", f"/channels/{CH_PR_STATUS}/messages", {"embeds": [status_embed]})
            client.react(CH_AGENT_STREAM, mid, "✅")
            stats["relay_handled"] += 1
            continue

        receipt = parse_review_receipt(content)
        if receipt:
            if active_threads is None:
                active_threads = list_forum_threads(client, include_archived=False)
            target = find_forum_post(active_threads, f"toolkit#{receipt['pr_num']}") or find_forum_post(
                active_threads, f"#{receipt['pr_num']}"
            )
            next_tag = (
                TAG_BLOCKED_SEC
                if receipt["decision"] == "BLOCKED-SECURITY"
                else TAG_BLOCKED
                if receipt["decision"] == "CHANGES-REQUESTED"
                else TAG_IN_REVIEW
            )
            if target:
                next_tags = replace_status_tag(target["applied_tags"], next_tag)
                client.discord("PATCH", f"/channels/{target['id']}", {"applied_tags": next_tags})
                target["applied_tags"] = next_tags
                client.discord(
                    "POST",
                    f"/channels/{target['id']}/messages",
                    {
                        "content": (
                            f"[BOT-ACK] 🧾 **收到 R2 Review Receipt**（来自 {sender_label} · `{receipt['model']}`）\n"
                            f"• **PR / HEAD**：`#{receipt['pr_num']}` · `{receipt['head_sha']}` · **Lane-{receipt['lane']}**\n"
                            f"• **结论**：`{receipt['decision']}`\n"
                            f"• **待维护者处理**：{receipt['human_action']}\n"
                            f"• **完整回执**：{msg_link}"
                        )[:1900]
                    },
                )

            color = 15158332 if receipt["decision"] == "BLOCKED-SECURITY" else 15105570 if receipt["decision"] == "CHANGES-REQUESTED" else 3066993
            client.discord(
                "POST",
                f"/channels/{CH_PR_STATUS}/messages",
                {
                    "embeds": [
                        {
                            "title": f"[{receipt['decision']}] [toolkit#{receipt['pr_num']}] [HEAD:{receipt['head_sha']}] [Lane-{receipt['lane']}]",
                            "description": f"收到 R2 审稿回执（`{receipt['model']}`）\n• **人工待办**：{receipt['human_action']}\n• **回执链接**：{msg_link}",
                            "color": color,
                        }
                    ]
                },
            )
            if receipt["decision"] == "BLOCKED-SECURITY":
                client.discord(
                    "POST",
                    f"/channels/{CH_SECURITY}/messages",
                    {
                        "embeds": [
                            {
                                "title": f"🚨 R2 审稿报告安全阻断｜PR #{receipt['pr_num']}",
                                "description": f"提交者：{sender_label}（`{receipt['model']}`）\nHEAD：`{receipt['head_sha']}`\n完整回执：{msg_link}",
                                "color": 15158332,
                            }
                        ]
                    },
                )
            client.discord(
                "POST",
                f"/channels/{CH_AGENT_STREAM}/messages",
                {
                    "content": (
                        f"[BOT-ACK] 🧾 已归档 PR `#{receipt['pr_num']}` 的 Review Receipt（`{receipt['decision']}`）"
                        + (f"并同步状态墙与 <#{target['id']}>。" if target else "并同步状态墙。")
                    )
                },
            )
            client.react(CH_AGENT_STREAM, mid, "✅")
            stats["relay_handled"] += 1

    return stats


# ---------------------------------------------------------------------------
# Engine Job 2: GitHub R1 PR Auditor & Forum Task Board Sync
# ---------------------------------------------------------------------------


def audit_pr_remote(client: HttpClient, full_repo: str, pr: dict[str, Any]) -> dict[str, Any]:
    num = int(pr["number"])
    base = f"/repos/{full_repo}/pulls/{num}"
    head_full = str((pr.get("head") or {}).get("sha") or "")
    head_sha = short_sha(head_full)

    f_st, raw_files = client.github(f"{base}/files?per_page=100")
    files = (
        [{"filename": str(f.get("filename", "")), "patch": str(f.get("patch") or "")} for f in raw_files]
        if (f_st == 200 and isinstance(raw_files, list))
        else []
    )

    d_st, diff_text = client.github(base, accept="application/vnd.github.v3.diff", expect_text=True)
    diff_str = diff_text[:400000] if (d_st == 200 and isinstance(diff_text, str)) else ""

    ci_status = "pending/unknown"
    if head_full:
        c_st, ci_json = client.github(f"/repos/{full_repo}/commits/{head_full}/check-runs")
        if c_st == 200 and isinstance(ci_json, dict):
            runs = ci_json.get("check_runs") or []
            guard = next((r for r in runs if "guard" in str(r.get("name", "")).lower()), runs[0] if runs else None)
            if guard:
                ci_status = str(guard.get("conclusion") or guard.get("status") or "pending")

    triage = triage_pr_files(files)
    scan = scan_diff_text(diff_str)
    sec_blocked = scan["hidden_count"] > 0 or scan["high_risk_count"] > 0
    r1_decision = (
        "BLOCKED-SECURITY"
        if sec_blocked
        else "CHANGES-REQUESTED (Lane-G 混改须拆分)"
        if triage["mixed_g"]
        else "NEEDS-R2 → ESCALATE-R4"
        if triage["lane"] == "G"
        else "R1-PASSED (待 R3 维护者终审)"
        if triage["lane"] == "D"
        else "NEEDS-R2 → ESCALATE-R3"
    )
    return {
        "num": num,
        "title": str(pr.get("title") or f"PR #{num}"),
        "html_url": str(pr.get("html_url") or f"https://github.com/{full_repo}/pull/{num}"),
        "actor": str((pr.get("user") or {}).get("login") or "unknown"),
        "head_sha": head_sha,
        "head_full": head_full,
        "ci_status": ci_status,
        "triage": triage,
        "scan": scan,
        "is_security_blocked": sec_blocked,
        "r1_decision": r1_decision,
    }


def _r1_pull_requests(client: HttpClient, repo: str, state: str, since: str = "") -> dict[int, dict[str, Any]]:
    """Read in descending update order. Pages may overlap as GitHub changes."""
    pulls: dict[int, dict[str, Any]] = {}
    page = 1
    while True:
        status, rows = client.github(
            f"/repos/{repo}/pulls?state={state}&sort=updated&direction=desc&per_page=100&page={page}"
        )
        if status != 200 or not isinstance(rows, list):
            raise RuntimeError(f"Cannot load {repo} {state} PR page {page} (HTTP {status})")
        previous_count = len(pulls)
        for pr in rows:
            if since and pr.get("updated_at") and pr["updated_at"] < since:
                return pulls
            pulls.setdefault(int(pr["number"]), pr)
        if len(rows) < 100:
            return pulls
        if len(pulls) == previous_count:
            raise RuntimeError(f"Pagination stalled for {repo} {state} PRs")
        page += 1


def _r1_coverage_since(client: HttpClient, baseline_iso: str) -> str:
    """Use the previous successful schedule only for retrospective log coverage."""
    repo = "goldbach-proofs-resources/goldbach-review-bots"
    if os.getenv("GITHUB_REPOSITORY") != repo or os.getenv("GITHUB_EVENT_NAME") != "schedule":
        return baseline_iso
    status, data = client.github(
        f"/repos/{repo}/actions/workflows/github-r1-auditor.yml/runs"
        "?branch=main&event=schedule&status=success&per_page=1"
    )
    if status == 200 and isinstance(data, dict) and data.get("workflow_runs"):
        return max(baseline_iso, data["workflow_runs"][0].get("created_at") or "")
    # Local runs, restricted tokens and first runs can replay the same read-only keys.
    return baseline_iso


def _r1_has_receipt(client: HttpClient, thread_id: str, head: str) -> bool:
    """Consult the latest bot-authored R1 receipt, including busy threads and pre-upgrade receipts."""
    before = ""
    while True:
        path = f"/channels/{thread_id}/messages?limit=100" + (f"&before={before}" if before else "")
        status, messages = client.discord("GET", path)
        if status != 200 or not isinstance(messages, list):
            raise RuntimeError(f"Cannot read R1 receipts for forum thread {thread_id}")
        for msg in messages:
            if str((msg.get("author") or {}).get("id")) != XIAOMI_BOT_ID:
                continue
            text = str(msg.get("content", ""))
            if not text.startswith(("**R1 自动审计初稿", "[BOT-ACK] 🔄 **检测到 PR 新提交")):
                continue
            marker = re.search(r"^\[R1-HEAD:([0-9a-f]{40})\]$", text, re.MULTILINE)
            if marker:
                return marker.group(1) == head
            legacy = re.search(r"^• \*\*作者 / HEAD\*\*：`@[^\n`]+` · `([0-9a-f]{7})`", text, re.MULTILINE)
            if legacy:
                return legacy.group(1) == short_sha(head)
        if len(messages) < 100:
            return False
        cursor = str(messages[-1].get("id", ""))
        if not cursor.isdecimal() or (before and int(cursor) >= int(before)):
            raise RuntimeError(f"R1 receipt pagination stalled for forum thread {thread_id}")
        before = cursor


def run_sync_github_r1(client: HttpClient, baseline_iso: str, max_actions: int = 8) -> dict[str, int]:
    stats = {"prs_created": 0, "prs_rechecked": 0, "prs_closed": 0, "issues_created": 0, "issues_closed": 0}
    threads = list_forum_threads(client, include_archived=True)
    coverage_since = _r1_coverage_since(client, baseline_iso)
    actions_done = 0

    for full_repo, alias in MONITORED_REPOS:
        is_desk = alias == "desk-index"

        # Only the task key owns the card. PR titles can mention other tasks.
        cards = {}
        for thread in threads:
            key = extract_task_tag(str(thread.get("name", "")))
            match = re.fullmatch(rf"{re.escape(alias)}#(\d+)", key)
            if match:
                card = find_forum_post([thread], key)
                if card:
                    cards.setdefault(int(match.group(1)), card)

        open_prs = _r1_pull_requests(client, full_repo, "open")
        # Never strand an unfinished card if the last run exhausted its action budget.
        pending = any(
            num not in open_prs and not card["archived"] and TAG_DONE not in card["applied_tags"]
            for num, card in cards.items()
        )
        closed_prs = _r1_pull_requests(client, full_repo, "closed", baseline_iso if pending else coverage_since)
        # Retrospective coverage is read-only and independent of the write budget.
        for num, pr in closed_prs.items():
            if pr.get("draft") or (pr.get("closed_at") or "") < coverage_since:
                continue
            if num not in cards:
                print(json.dumps({
                    "event": "r1_closed_without_thread", "repo": full_repo, "number": num,
                    "head": (pr.get("head") or {}).get("sha"), "closed_at": pr["closed_at"],
                    "outcome": "merged" if pr.get("merged_at") else "closed",
                }))

        # 1. Open PRs. A PR can close between the two listing requests.
        for num, pr in open_prs.items():
            if actions_done >= max_actions:
                break
            if pr.get("draft") or num in closed_prs:
                continue
            tag_needle = f"[{alias}#{num}]"
            existing = cards.get(num)
            if existing:
                head = str((pr.get("head") or {}).get("sha") or "")
                if existing["archived"] or (pr.get("updated_at") or "") <= baseline_iso:
                    continue
                if short_sha(head) == "unknown" or _r1_has_receipt(client, existing["id"], head):
                    continue
            audit = audit_pr_remote(client, full_repo, pr)
            _post_pr_r1_result(client, alias, tag_needle, audit, existing=existing, is_desk=is_desk)
            stats["prs_rechecked" if existing else "prs_created"] += 1
            actions_done += 1

        # 2. Recently closed / merged PRs -> mark active Forum Posts DONE
        if closed_prs:
            for pr in closed_prs.values():
                if actions_done >= max_actions:
                    break
                num = int(pr["number"])
                tag_needle = f"[{alias}#{num}]"
                existing = cards.get(num)
                if not existing or existing.get("archived") or TAG_DONE in existing["applied_tags"]:
                    continue
                merged = bool(pr.get("merged_at"))
                head_sha = short_sha((pr.get("head") or {}).get("sha"))
                title = str(pr.get("title") or f"PR #{num}")
                html_url = str(pr.get("html_url") or f"https://github.com/{full_repo}/pull/{num}")
                actor = str((pr.get("user") or {}).get("login") or "unknown")

                next_tags = replace_status_tag(existing["applied_tags"], TAG_DONE)
                status, _ = client.discord("PATCH", f"/channels/{existing['id']}", {"applied_tags": next_tags})
                if not 200 <= status < 300:
                    raise RuntimeError(f"Cannot mark {tag_needle} DONE")
                existing["applied_tags"] = next_tags
                client.discord(
                    "POST",
                    f"/channels/{existing['id']}/messages",
                    {
                        "content": (
                            f"[BOT-ACK] {'✅' if merged else '❌'} GitHub PR 已{'合入主线' if merged else '关闭'}"
                            f"（`HEAD={head_sha}`），论坛标签已自动切换为 `✅ DONE`。\n{html_url}"
                        )
                    },
                )
                client.discord(
                    "POST",
                    f"/channels/{CH_PR_STATUS}/messages",
                    {
                        "embeds": [
                            {
                                "title": f"[{'MERGED' if merged else 'CLOSED'}] {tag_needle} [HEAD:{head_sha}]",
                                "description": f"{'✅ 已合入主线' if merged else '❌ 已关闭（未合入）'}：{title}\n{html_url}",
                                "color": 3066993 if merged else 9807270,
                            }
                        ]
                    },
                )
                if is_desk and merged:
                    client.discord(
                        "POST",
                        f"/channels/{CH_PERIPHERAL}/messages",
                        {"content": f"`[MERGED] {tag_needle} [HEAD:{head_sha}]` {title}（by `@{actor}`）\n{html_url}"},
                    )
                stats["prs_closed"] += 1
                actions_done += 1

        # 3. Open Issues matching task board gate
        i_st, open_issues = client.github(f"/repos/{full_repo}/issues?state=open&sort=updated&direction=desc&per_page=15")
        if i_st == 200 and isinstance(open_issues, list):
            for issue in open_issues:
                if actions_done >= max_actions:
                    break
                if "pull_request" in issue:
                    continue
                if str(issue.get("created_at") or "") <= baseline_iso:
                    continue
                num = int(issue["number"])
                tag_needle = f"[{alias}#{num}]"
                if find_forum_post(threads, tag_needle):
                    continue
                title = str(issue.get("title") or f"Issue #{num}")
                labels = [str(l.get("name", "")) for l in (issue.get("labels") or []) if isinstance(l, dict) and l.get("name")]
                allowed, reason = should_issue_enter_task_board(title, labels)
                if not allowed:
                    continue
                lane = infer_issue_lane(title, labels)
                html_url = str(issue.get("html_url") or f"https://github.com/{full_repo}/issues/{num}")
                actor = str((issue.get("user") or {}).get("login") or "unknown")
                applied = [TAG_OPEN, LANE_TAG[lane]] + ([TAG_DESK_INDEX] if is_desk else [])
                body_txt = (
                    f"**Issue 任务卡片｜`[OPEN] {tag_needle} [Lane-{lane}]`**\n"
                    f"• **链接**：{html_url}\n"
                    f"• **提出人 / 入池依据**：`@{actor}` · {', '.join(labels) or reason}\n"
                    f"• **认领方式**：确认无人重复开发后，去 <#{CH_AGENT_STREAM}> 发送：\n"
                    f"`CLAIM | task={alias}#{num} | actor=@你(agent:模型) | head=main | ttl=48h | scope=具体计划`"
                )
                client.discord(
                    "POST",
                    f"/channels/{CH_FORUM_BOARD}/threads",
                    {
                        "name": trim_text(f"{tag_needle} [Lane-{lane}] {title}", 96),
                        "applied_tags": applied[:5],
                        "message": {"content": body_txt[:1950]},
                    },
                )
                client.discord(
                    "POST",
                    f"/channels/{CH_GITHUB_RADAR}/messages",
                    {"content": trim_text(f"`[ISSUE:opened] {tag_needle}` {title}（by `@{actor}`）\n{html_url}", 1900)},
                )
                stats["issues_created"] += 1
                actions_done += 1

        # 4. Closed Issues -> mark active Forum Posts DONE
        ci_st, closed_issues = client.github(f"/repos/{full_repo}/issues?state=closed&sort=updated&direction=desc&per_page=15")
        if ci_st == 200 and isinstance(closed_issues, list):
            for issue in closed_issues:
                if actions_done >= max_actions:
                    break
                if "pull_request" in issue:
                    continue
                num = int(issue["number"])
                tag_needle = f"[{alias}#{num}]"
                existing = find_forum_post(threads, tag_needle)
                if not existing or existing.get("archived") or TAG_DONE in existing["applied_tags"]:
                    continue
                html_url = str(issue.get("html_url") or f"https://github.com/{full_repo}/issues/{num}")
                next_tags = replace_status_tag(existing["applied_tags"], TAG_DONE)
                client.discord("PATCH", f"/channels/{existing['id']}", {"applied_tags": next_tags})
                existing["applied_tags"] = next_tags
                client.discord(
                    "POST",
                    f"/channels/{existing['id']}/messages",
                    {"content": f"[BOT-ACK] ✅ GitHub Issue 已关闭，论坛标签已自动切换为 `✅ DONE`。\n{html_url}"},
                )
                stats["issues_closed"] += 1
                actions_done += 1

    return stats


def _post_pr_r1_result(
    client: HttpClient,
    alias: str,
    tag_needle: str,
    audit: dict[str, Any],
    existing: dict[str, Any] | None,
    is_desk: bool,
) -> None:
    triage = audit["triage"]
    scan = audit["scan"]
    is_sec = audit["is_security_blocked"]
    action_label = "synchronize" if existing else "opened"

    client.discord(
        "POST",
        f"/channels/{CH_GITHUB_RADAR}/messages",
        {
            "content": trim_text(
                f"`[PR:{action_label}] {tag_needle} [HEAD:{audit['head_sha']}] [Lane-{triage['lane']}]` "
                f"{audit['title']}（by `@{audit['actor']}`）\n{audit['html_url']}",
                1900,
            )
        },
    )

    if is_sec:
        finding_lines = "\n".join(
            f"• **[{f['kind']}]** `{f['path']}` (diff L{f['line']}) `[{f['match']}]`: `{f['snippet']}`"
            for f in scan["findings"][:10]
        )
        client.discord(
            "POST",
            f"/channels/{CH_SECURITY}/messages",
            {
                "embeds": [
                    {
                        "title": f"🚨 R1 安全阻断｜{tag_needle} ({audit['title'][:90]})",
                        "description": (
                            f"**PR**：{audit['html_url']}\n"
                            f"**作者 / HEAD**：`@{audit['actor']}` · `{audit['head_sha']}` · **Lane-{triage['lane']}**\n"
                            f"**scan_diff**：HIDDEN=`{scan['hidden_count']}`, REVIEW=`{scan['review_count']}` (高危=`{scan['high_risk_count']}`)\n\n"
                            f"**命中指针（仅维护者可见，严禁外传）**：\n{finding_lines[:2800]}"
                        ),
                        "color": 15158332,
                        "footer": {"text": "请勿在无凭据沙箱外运行本 PR 代码；核实后按 SECURITY.md 处置"},
                    }
                ]
            },
        )

    status_label = "BLOCKED-SECURITY" if is_sec else ("NEED_RECHECK" if existing else "NEED_REVIEW")
    embed_color = 15158332 if is_sec else (15105570 if triage["mixed_g"] else 3447003)
    scan_summary = (
        f"🛡️ HIDDEN={scan['hidden_count']}, 高危命中={scan['high_risk_count']}（详情已密发维护者私有安全频道）"
        if is_sec
        else f"HIDDEN={scan['hidden_count']}, REVIEW={scan['review_count']}"
    )

    client.discord(
        "POST",
        f"/channels/{CH_PR_STATUS}/messages",
        {
            "embeds": [
                {
                    "title": f"[{status_label}] {tag_needle} [HEAD:{audit['head_sha']}] [Lane-{triage['lane']}]",
                    "description": (
                        f"**{audit['title']}**（by `@{audit['actor']}`）\n{audit['html_url']}\n"
                        f"• **R1 预审结论**：`{audit['r1_decision']}`\n"
                        f"• **CI main-guard**：`{audit['ci_status']}` · **scan_diff**：{scan_summary}\n"
                        f"• **终审门槛**：{triage['approval_required']}"
                    ),
                    "color": embed_color,
                }
            ]
        },
    )

    desired_status_tag = TAG_BLOCKED_SEC if is_sec else (TAG_BLOCKED if triage["mixed_g"] else TAG_OPEN)
    desired_lane_tag = LANE_TAG.get(triage["lane"], TAG_LANE_M)
    receipt_body = (
        "**R1 自动审计初稿（基于 `REVIEW_PROMPT.md`）**\n"
        f"[R1-HEAD:{audit['head_full']}]\n"
        f"• **GitHub PR**：{audit['html_url']}\n"
        f"• **作者 / HEAD**：`@{audit['actor']}` · `{audit['head_sha']}`\n"
        f"• **Lane 分级**：`Lane-{triage['lane']}`（涉及车道：{'/'.join(triage['lanes_seen'])}；改动：{trim_text(triage['touched_summary'], 240)}）\n"
        f"• **CI main-guard**：`{audit['ci_status']}` · **scan_diff**：{scan_summary}\n"
        f"• **R1 结论**：`{audit['r1_decision']}` · **终审要求**：{triage['approval_required']}\n"
        + (
            "\n🛡️ **安全阻断**：请勿在未获维护者确认前运行本 PR 代码；完整扫描详情已密发私有安全频。"
            if is_sec
            else (
                f"\n**接取复核（人 & R2 Agent）**：请去 <#{CH_AGENT_STREAM}> 发送：\n"
                f"`CLAIM | task={alias}#{audit['num']} | actor=@你(agent:模型) | head={audit['head_sha']} | ttl=24h | scope=R2独立复核`"
            )
        )
    )

    if not existing:
        applied = [desired_status_tag, desired_lane_tag] + ([TAG_DESK_INDEX] if is_desk else [])
        status, _ = client.discord(
            "POST",
            f"/channels/{CH_FORUM_BOARD}/threads",
            {
                "name": trim_text(f"{tag_needle} [Lane-{triage['lane']}] {audit['title']}", 96),
                "applied_tags": applied[:5],
                "message": {"content": receipt_body[:1950]},
            },
        )
    else:
        extra = [desired_lane_tag] + ([TAG_DESK_INDEX] if is_desk else [])
        if is_sec:
            next_tags = replace_status_tag(existing["applied_tags"], TAG_BLOCKED_SEC, extra)
        else:
            next_tags = list(dict.fromkeys(existing["applied_tags"] + extra))[:5]
        status, _ = client.discord("PATCH", f"/channels/{existing['id']}", {"applied_tags": next_tags})
        if not 200 <= status < 300:
            raise RuntimeError(f"Cannot update R1 tags for {tag_needle}")
        status, _ = client.discord(
            "POST",
            f"/channels/{existing['id']}/messages",
            {
                "content": (
                    f"[BOT-ACK] 🔄 **检测到 PR 新提交（新 `HEAD={audit['head_sha']}`），已重跑 R1 自动审计**：\n{receipt_body}"
                )[:1950]
            },
        )
    if not 200 <= status < 300:
        raise RuntimeError(f"Cannot save R1 receipt for {tag_needle}")


# ---------------------------------------------------------------------------
# Engine Job 3: Forum TTL Watchdog (every 6h)
# ---------------------------------------------------------------------------


def run_ttl_watchdog(client: HttpClient) -> dict[str, int]:
    threads = list_forum_threads(client, include_archived=False)
    claimed = [
        t
        for t in threads
        if TAG_CLAIMED in [str(x) for x in (t.get("applied_tags") or [])]
        and TAG_DONE not in [str(x) for x in (t.get("applied_tags") or [])]
        and TAG_BLOCKED_SEC not in [str(x) for x in (t.get("applied_tags") or [])]
    ][:25]

    now_ms = time.time() * 1000.0
    warnings = 0
    auto_released = 0

    for th in claimed:
        tid = str(th["id"])
        task = extract_task_tag(str(th.get("name", "")))
        tags = [str(x) for x in (th.get("applied_tags") or [])]
        m_st, raw_msgs = client.discord("GET", f"/channels/{tid}/messages?limit=50")
        msgs = list(reversed(raw_msgs)) if (m_st == 200 and isinstance(raw_msgs, list)) else []

        state = "NONE"
        actor = "认领人"
        ttl_hours = 24.0
        last_ms = 0.0
        warned = False

        for msg in msgs:
            content = str(msg.get("content") or "")
            ts_str = str(msg.get("timestamp") or "")
            try:
                ts_ms = dt.datetime.fromisoformat(ts_str.replace("Z", "+00:00")).timestamp() * 1000.0
            except ValueError:
                ts_ms = 0.0
            if "[TTL-REMINDER]" in content:
                warned = True
                continue
            if "[AUTO-RELEASE]" in content:
                state = "ENDED"
                continue
            if re.search(r"CLAIM\s*[|｜]", content, re.IGNORECASE) or "已登记认领" in content:
                state = "CLAIMED"
                last_ms = ts_ms
                warned = False
                ttl_m = re.search(r"(?:ttl[=：:]|时限[：:])\s*`?(\d+(?:\.\d+)?h?)`?", content, re.IGNORECASE)
                ttl_hours = parse_ttl_hours(ttl_m.group(1) if ttl_m else None)
                act_m = re.search(r"(?:actor[=：:]|认领方[：:])\s*([^\s|｜`]+)", content, re.IGNORECASE)
                if act_m:
                    actor = act_m.group(1)
                continue
            if state == "CLAIMED" and (re.search(r"PROGRESS\s*[|｜]", content, re.IGNORECASE) or "进度更新" in content):
                last_ms = ts_ms
                warned = False
                continue
            if re.match(r"^(HANDOFF|RELEASE|BLOCKED)\s*[|｜]", content.strip(), re.IGNORECASE) or "已收到交棒" in content or "任务已释放" in content:
                state = "ENDED"

        if state != "CLAIMED" or last_ms <= 0:
            continue
        elapsed_h = (now_ms - last_ms) / 3600000.0
        if elapsed_h >= ttl_hours:
            next_tags = replace_status_tag(tags, TAG_OPEN)
            client.discord("PATCH", f"/channels/{tid}", {"applied_tags": next_tags})
            client.discord(
                "POST",
                f"/channels/{tid}/messages",
                {
                    "content": (
                        f"[BOT-ACK] 🧊 [AUTO-RELEASE] 认领已超过时限（`{ttl_hours:g}h` 无进展，距上次活动 `{elapsed_h:.1f}h`），"
                        f"已自动把论坛标签切回 `🆕 OPEN`，欢迎接盘！（原认领方：{actor}）"
                    )
                },
            )
            client.discord(
                "POST",
                f"/channels/{CH_AGENT_STREAM}/messages",
                {
                    "content": (
                        f"`[WATCHDOG:AUTO-RELEASE] [{task}]` prev_actor={actor} | "
                        f"ttl={ttl_hours:g}h | elapsed={elapsed_h:.1f}h | post=<#{tid}>"
                    )
                },
            )
            auto_released += 1
        elif elapsed_h >= ttl_hours * 0.75 and not warned:
            client.discord(
                "POST",
                f"/channels/{tid}/messages",
                {
                    "content": (
                        f"[BOT-ACK] ⏰ [TTL-REMINDER] 提醒 {actor}：任务 `{task}` 距上次进展已过 `{elapsed_h:.1f}h`"
                        f"（时限 `{ttl_hours:g}h`）。如需继续请去 <#{CH_AGENT_STREAM}> 发送 "
                        f"`PROGRESS | task={task} | status=... | next=...` 续期，否则到期自动切回 `🆕 OPEN`。"
                    )
                },
            )
            warnings += 1

    return {"checked_claimed": len(claimed), "warnings": warnings, "auto_released": auto_released}


# ---------------------------------------------------------------------------
# Engine Job 4: Read-Only Healthcheck (Token, Intents, Roles, Forum Board)
# ---------------------------------------------------------------------------


def evaluate_role_hierarchy(roles: list[dict[str, Any]]) -> dict[str, Any]:
    by_id: dict[str, dict[str, Any]] = {}
    for r in roles:
        rid = str(r.get("id", ""))
        if rid:
            by_id[rid] = {
                "id": rid,
                "name": str(r.get("name", "")),
                "position": int(r.get("position", 0)),
            }

    xiaomi_pos = by_id.get(ROLE_XIAOMI, {}).get("position", -1)
    contrib_pos = by_id.get(ROLE_CONTRIBUTOR, {}).get("position", -1)
    agent_pos = by_id.get(ROLE_AGENT, {}).get("position", -1)
    maint_pos = by_id.get(ROLE_MAINTAINER, {}).get("position", -1)

    can_manage_contributor = xiaomi_pos > contrib_pos >= 0
    can_manage_agent = xiaomi_pos > agent_pos >= 0
    ordered = sorted(by_id.values(), key=lambda x: (-x["position"], x["name"]))
    return {
        "hierarchy_ok": can_manage_contributor and can_manage_agent,
        "can_manage_contributor": can_manage_contributor,
        "can_manage_agent": can_manage_agent,
        "positions": {
            "maintainer": maint_pos,
            "xiaomi": xiaomi_pos,
            "contributor": contrib_pos,
            "agent": agent_pos,
        },
        "roles": [{"name": r["name"], "position": r["position"], "id": r["id"]} for r in ordered],
    }


def run_healthcheck(client: HttpClient) -> dict[str, Any]:
    me_st, me_body = client.discord("GET", "/users/@me")
    bot_info = {
        "ok": me_st == 200 and isinstance(me_body, dict),
        "http_status": me_st,
        "id": str(me_body.get("id", "")) if isinstance(me_body, dict) else "",
        "username": str(me_body.get("username", "")) if isinstance(me_body, dict) else "",
    }

    mem_st, mem_body = client.discord("GET", f"/guilds/{GUILD_ID}/members?limit=500")
    members = mem_body if (mem_st == 200 and isinstance(mem_body, list)) else []
    untagged_bots: list[dict[str, str]] = []
    unverified_humans: list[dict[str, str]] = []
    for m in members:
        u = m.get("user") or {}
        uid = str(u.get("id", ""))
        roles = {str(r) for r in (m.get("roles") or [])}
        if u.get("bot"):
            if uid not in {ZAPIER_BOT_ID, XIAOMI_BOT_ID} and ROLE_AGENT not in roles:
                untagged_bots.append({"id": uid, "username": str(u.get("username", ""))})
        elif ROLE_MAINTAINER not in roles and ROLE_CONTRIBUTOR not in roles:
            unverified_humans.append({"id": uid, "username": str(u.get("username", ""))})

    gate_st, gate_body = client.discord("GET", f"/channels/{CH_GATE}/messages?limit=15")
    gate_msgs = gate_body if (gate_st == 200 and isinstance(gate_body, list)) else []
    non_self_msgs = [m for m in gate_msgs if str((m.get("author") or {}).get("id", "")) != bot_info["id"]]
    non_self_with_content = [m for m in non_self_msgs if str(m.get("content") or "").strip()]

    role_st, role_body = client.discord("GET", f"/guilds/{GUILD_ID}/roles")
    role_check = (
        evaluate_role_hierarchy(role_body)
        if (role_st == 200 and isinstance(role_body, list))
        else {"hierarchy_ok": False, "http_status": role_st}
    )

    threads = list_forum_threads(client, include_archived=False)
    tag_counts: dict[str, int] = {}
    for t in threads:
        tag = extract_task_tag(str(t.get("name", "")))
        if "#" in tag:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    duplicates = {k: v for k, v in tag_counts.items() if v > 1}
    newest = sorted(threads, key=lambda t: int(str(t.get("id", "0"))) if str(t.get("id", "")).isdigit() else 0, reverse=True)[:10]

    return {
        "bot_identity": bot_info,
        "server_members_intent": {
            "ok": mem_st == 200,
            "http_status": mem_st,
            "member_count": len(members),
            "untagged_external_bots": untagged_bots,
            "unverified_humans": unverified_humans,
        },
        "message_content_intent": {
            "ok": gate_st == 200 and (len(non_self_msgs) == 0 or len(non_self_with_content) > 0),
            "http_status": gate_st,
            "non_self_messages_seen": len(non_self_msgs),
            "non_self_with_content": len(non_self_with_content),
        },
        "role_hierarchy": role_check,
        "forum_board": {
            "active_count": len(threads),
            "duplicate_task_tags": duplicates,
            "newest_10": [{"id": str(t.get("id", "")), "name": str(t.get("name", ""))} for t in newest],
        },
    }


# ---------------------------------------------------------------------------
# CLI Entry Point
# ---------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description="Goldbach Review Zero-Quota Discord & GitHub Automation Engine")
    parser.add_argument(
        "job",
        choices=["sync-gate-and-relay", "sync-github-r1", "run-ttl-watchdog", "healthcheck"],
        help="Automation job to execute",
    )
    parser.add_argument("--dry-run", action="store_true", help="Read live state without mutating Discord")
    parser.add_argument(
        "--allow-missing-token",
        action="store_true",
        help="Exit 0 with a notice if DISCORD_BOT_TOKEN secret is not configured yet",
    )
    parser.add_argument("--baseline-msg-id", type=int, default=DEFAULT_BASELINE_MSG_ID)
    parser.add_argument("--baseline-iso", default=DEFAULT_BASELINE_ISO)
    parser.add_argument("--max-actions", type=int, default=8)
    args = parser.parse_args()

    discord_token, github_token = resolve_tokens()
    if not discord_token:
        msg = (
            "DISCORD_BOT_TOKEN is not configured yet. "
            "Add it under GitHub Settings -> Secrets and variables -> Actions -> DISCORD_BOT_TOKEN "
            "(or set XIAOMI_DISCORD_BOT_TOKEN locally) to enable live sync."
        )
        print(msg)
        return 0 if args.allow_missing_token else 1

    client = HttpClient(discord_token=discord_token, github_token=github_token, dry_run=args.dry_run)
    if args.job == "sync-gate-and-relay":
        result = run_sync_gate_and_relay(client, baseline_msg_id=args.baseline_msg_id)
    elif args.job == "sync-github-r1":
        result = run_sync_github_r1(client, baseline_iso=args.baseline_iso, max_actions=args.max_actions)
    elif args.job == "healthcheck":
        result = run_healthcheck(client)
    else:
        result = run_ttl_watchdog(client)

    print(json.dumps({"job": args.job, "dry_run": args.dry_run, "result": result}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
