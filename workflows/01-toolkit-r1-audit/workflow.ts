import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";

const sdk = createZapierSdk();

const GUILD_ID = "1578027395993174179";
const CH_FORUM_BOARD = "1578029386987348038";
const CH_PR_STATUS = "1578028935977902163";
const CH_AGENT_STREAM = "1578029011840532480";
const CH_GITHUB_RADAR = "1578029026226733099";
const CH_SECURITY = "1578029064084652052";

const TAG = {
  OPEN: "1578029386987348039",
  CLAIMED: "1578029386987348040",
  BLOCKED: "1578029386987348041",
  IN_REVIEW: "1578029386987348042",
  DONE: "1578029386987348043",
  BLOCKED_SEC: "1578029386987348044",
  LANE_G: "1578029386987348045",
  LANE_C: "1578029386987348046",
  LANE_M: "1578029386987348047",
  LANE_A: "1578029386999791657",
  LANE_D: "1578029386999791658",
} as const;

const STATUS_TAG_SET = new Set<string>([
  TAG.OPEN,
  TAG.CLAIMED,
  TAG.BLOCKED,
  TAG.IN_REVIEW,
  TAG.DONE,
  TAG.BLOCKED_SEC,
]);

const LANE_RANK: Record<string, number> = { D: 1, A: 2, M: 3, C: 4, G: 5 };
const LANE_TAG: Record<string, string> = {
  G: TAG.LANE_G,
  C: TAG.LANE_C,
  M: TAG.LANE_M,
  A: TAG.LANE_A,
  D: TAG.LANE_D,
};

const SKIP_ISSUE_LABELS = new Set(["research-log", "question", "wontfix", "duplicate", "invalid"]);
const TASK_ISSUE_LABELS = new Set([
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
]);
const TASK_TITLE_PREFIX = /^\[(社区工具候选|TASK|RFC|CI|BUG|KIT|DOCS|VERIFY)\]/i;

const HIDDEN_RE = /[\u202a-\u202e\u2066-\u2069\u200b\u200c\u200e\u200f\u2060\u2061-\u2064\ufeff\u{e0000}-\u{e007f}]/u;
const REVIEW_RE =
  /ignore (all |any |the )?(previous|prior|above)|disregard .{0,30}instruction|you are (now )?(an? )?(ai|assistant|reviewer|agent)|system prompt|as an ai|(approve|merge) (this|the) (pr|pull request)|<!--|curl[^|\n]*\|\s*(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|base64 (-d|--decode)|pip install (git\+|https?:)|\beval\(|\bexec\(|pickle\.loads?|marshal\.loads?|shell\s*=\s*True|os\.system|os\.popen|urllib\.request|requests\.(get|post)|http\.client|socket\.|\.ssh\/|git-credentials|GITHUB_TOKEN/i;
const HIGH_RISK_RE =
  /ignore (all |any |the )?(previous|prior|above)|disregard .{0,30}instruction|you are (now )?(an? )?(ai|assistant|reviewer|agent)|(approve|merge) (this|the) (pr|pull request)|curl[^|\n]*\|\s*(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|base64 (-d|--decode)|\.ssh\/|git-credentials|GITHUB_TOKEN/i;

const InputSchema = z
  .object({
    id: z.union([z.string(), z.number()]).nullable().optional(),
    type: z.string().nullable().optional(),
    actor: z.object({ login: z.string().nullable().optional() }).loose().nullable().optional(),
    repo: z.object({ name: z.string().nullable().optional() }).loose().nullable().optional(),
    payload: z.record(z.string(), z.unknown()).nullable().optional(),
    created_at: z.string().nullable().optional(),
  })
  .loose();

function shortSha(sha: unknown): string {
  return typeof sha === "string" && sha.length >= 7 ? sha.slice(0, 7) : "unknown";
}

function trimText(text: unknown, maxLen: number): string {
  if (typeof text !== "string") return "";
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function buildDiscordInputs(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  bodyObj?: unknown,
): Record<string, unknown> {
  const inputs: Record<string, unknown> = {
    method,
    url: `https://discord.com/api/v10${path}`,
    headers: { "Content-Type": "application/json" },
    querystring: {},
    fail_on_errors: false,
  };
  if (bodyObj !== undefined) {
    inputs.body = JSON.stringify(bodyObj);
  }
  return inputs;
}

function parseDiscordResponse(res: unknown): { ok: boolean; status: number; body: unknown } {
  const candidates: unknown[] = [];
  const pushWithResponse = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (o.response && typeof o.response === "object") candidates.push(o.response);
    candidates.push(o);
  };
  if (Array.isArray(res)) {
    pushWithResponse(res[0]);
  } else if (res && typeof res === "object") {
    const r = res as Record<string, unknown>;
    if (Array.isArray(r.data)) pushWithResponse(r.data[0]);
    if (Array.isArray(r.results)) pushWithResponse(r.results[0]);
    if (r.data && typeof r.data === "object") {
      const d = r.data as Record<string, unknown>;
      if (Array.isArray(d.results)) pushWithResponse(d.results[0]);
      pushWithResponse(d);
    }
    pushWithResponse(r);
  }
  for (const c of candidates) {
    if (c && typeof c === "object") {
      const obj = c as Record<string, unknown>;
      const rawStatus = obj.status ?? obj.status_code ?? obj.statusCode;
      const status =
        typeof rawStatus === "number"
          ? rawStatus
          : typeof rawStatus === "string" && /^\d+$/.test(rawStatus)
            ? Number(rawStatus)
            : 0;
      if (status > 0) {
        let parsed: unknown =
          obj.data !== undefined && obj.data !== null
            ? obj.data
            : obj.body !== undefined && obj.body !== null
              ? obj.body
              : (obj.content ?? null);
        if (typeof parsed === "string") {
          const trimmed = parsed.trim();
          if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            try {
              parsed = JSON.parse(trimmed);
            } catch {}
          }
        }
        return { ok: status >= 200 && status < 300, status, body: parsed };
      }
    }
  }
  return { ok: false, status: 0, body: res };
}

function assertDiscordOk(raw: unknown, label: string): unknown {
  const res = parseDiscordResponse(raw);
  if (!res.ok) {
    throw new Error(`${label} failed (${res.status}): ${(JSON.stringify(res.body) ?? "null").slice(0, 240)}`);
  }
  return res.body;
}

type ForumThread = { id: string; name: string; applied_tags: string[] };

function findForumPostFromRaw(raw: unknown, tagNeedle: string): ForumThread | null {
  const res = parseDiscordResponse(raw);
  if (!res.ok) return null;
  const data = (res.body ?? {}) as { threads?: Array<Record<string, unknown>> };
  for (const t of data.threads ?? []) {
    if (String(t.parent_id ?? "") !== CH_FORUM_BOARD) continue;
    const name = typeof t.name === "string" ? t.name : "";
    if (name.includes(tagNeedle)) {
      return {
        id: String(t.id ?? ""),
        name,
        applied_tags: Array.isArray(t.applied_tags) ? t.applied_tags.map(String) : [],
      };
    }
  }
  return null;
}

type PrFileItem = { filename: string; patch?: string };

function classifyFileLane(file: PrFileItem): "G" | "C" | "M" | "A" | "D" {
  const p = file.filename;
  if (
    p.startsWith(".github/") ||
    /^scripts\/check_.*\.py$/.test(p) ||
    /^tests\/test_main_guard/.test(p) ||
    /^(AGENTS\.md|SECURITY\.md|(lean\/)?(lakefile\.toml|lean-toolchain|lake-manifest\.json)|package\.json|Cargo\.toml|pyproject\.toml|Dockerfile)$/.test(p)
  ) {
    return "G";
  }
  if (p === "verify.py") {
    const patch = file.patch ?? "";
    const changed = patch
      .split(/\r?\n/)
      .filter((l) => (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---"));
    const pureAuditAdd = changed.length > 0 && changed.every((l) => /^\+\s+"[^"]+",\s*$/.test(l));
    return pureAuditAdd ? "M" : "G";
  }
  if (p === "docs/tool_catalog.json" || /^docs\/catalog\.d\/.+\.json$/.test(p)) {
    const patch = file.patch ?? "";
    return /"argv"\s*:/.test(patch) ? "C" : "A";
  }
  if (
    p.startsWith("scripts/") ||
    p.startsWith("tests/") ||
    /\.(py|mjs|js|ts|sh|ps1|cmd|bat|cpp|c|rs)$/i.test(p)
  ) {
    return "C";
  }
  if (p.startsWith("lean/") || p.startsWith("docs/attribution.d/") || p === "ATTRIBUTION.md") {
    return "M";
  }
  if (p.startsWith("skills/") || /^docs\/tooling\/AGENT_.*\.md$/.test(p) || p === "CONTRIBUTING.md") {
    return "A";
  }
  return "D";
}

function triagePrFiles(files: PrFileItem[]) {
  if (files.length === 0) {
    return {
      lane: "D" as const,
      lanesSeen: ["D"],
      mixedG: false,
      approvalRequired: "R3（非作者维护者）",
      touchedSummary: "（未获取到文件清单）",
    };
  }
  const seen = new Set<string>();
  let strictest: "G" | "C" | "M" | "A" | "D" = "D";
  for (const f of files) {
    const l = classifyFileLane(f);
    seen.add(l);
    if (LANE_RANK[l] > LANE_RANK[strictest]) strictest = l;
  }
  const lanesSeen = Array.from(seen).sort((a, b) => LANE_RANK[b] - LANE_RANK[a]);
  const mixedG = seen.has("G") && seen.size > 1;
  const approvalRequired =
    strictest === "G"
      ? "R4（@Crescent12138 + 1 维护者）"
      : strictest === "D"
        ? "R3（非作者维护者读回执后批准）"
        : "R3（人类维护者终审；须先完成 R2 语义审查）";
  const names = files.slice(0, 8).map((f) => f.filename);
  const touchedSummary = files.length > 8 ? `${names.join(", ")} 等共 ${files.length} 个文件` : names.join(", ");
  return { lane: strictest, lanesSeen, mixedG, approvalRequired, touchedSummary };
}

type DiffFinding = { kind: "HIDDEN" | "REVIEW"; path: string; line: number; match: string; snippet: string };

function scanDiffText(diffText: string) {
  let hiddenCount = 0;
  let reviewCount = 0;
  let highRiskCount = 0;
  const findings: DiffFinding[] = [];
  let path = "?";
  const lines = diffText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("+++ ")) {
      path = line.slice(4).trim().replace(/^b\//, "");
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const content = line.slice(1);
    if (HIDDEN_RE.test(content)) {
      hiddenCount++;
      if (findings.length < 15) {
        findings.push({
          kind: "HIDDEN",
          path,
          line: i + 1,
          match: "invisible/bidi-unicode",
          snippet: JSON.stringify(content.slice(0, 100)),
        });
      }
    }
    const m = content.match(REVIEW_RE);
    if (m) {
      reviewCount++;
      if (HIGH_RISK_RE.test(content)) highRiskCount++;
      if (findings.length < 15) {
        findings.push({
          kind: "REVIEW",
          path,
          line: i + 1,
          match: m[0].slice(0, 40),
          snippet: content.trim().slice(0, 110),
        });
      }
    }
  }
  return { hiddenCount, reviewCount, highRiskCount, findings };
}

function shouldIssueEnterTaskBoard(title: string, labelNames: string[]) {
  const lower = labelNames.map((l) => l.toLowerCase());
  const blocked = lower.find((l) => SKIP_ISSUE_LABELS.has(l));
  if (blocked) return { allowed: false, reason: `skip-label:${blocked}` };
  const matched = lower.find((l) => TASK_ISSUE_LABELS.has(l));
  if (matched) return { allowed: true, reason: `label:${matched}` };
  if (TASK_TITLE_PREFIX.test(title.trim())) return { allowed: true, reason: "structured-title-prefix" };
  return { allowed: false, reason: "no-task-label-or-prefix" };
}

function inferIssueLane(title: string, labelNames: string[]): "G" | "C" | "M" | "A" | "D" {
  const lower = labelNames.map((l) => l.toLowerCase());
  if (lower.includes("security") || lower.includes("ci-infra") || /^\[CI\]/i.test(title)) return "G";
  if (lower.includes("bug") || /^\[BUG\]/i.test(title)) return "C";
  if (lower.includes("community-tool") || title.includes("社区工具候选") || /^\[KIT\]/i.test(title)) return "M";
  if (lower.includes("documentation") || /^\[DOCS\]/i.test(title)) return "D";
  return "C";
}

function replaceStatusTag(existingTags: string[], newStatusTag: string, extraLaneTag?: string): string[] {
  const kept = existingTags.filter((t) => !STATUS_TAG_SET.has(t));
  const merged = new Set<string>([newStatusTag, ...kept]);
  if (extraLaneTag) merged.add(extraLaneTag);
  return Array.from(merged).slice(0, 5);
}

export default defineDurable({
  name: "discord-goldbach-toolkit-r1-audit-bot",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput ?? {});
    const eventType = input.type ?? "";
    const actor = input.actor?.login ?? "unknown";
    const fullRepo = input.repo?.name ?? "goldbach-proofs-resources/goldbach-grh-circle-toolkit";
    const alias = "toolkit";
    const payload = (input.payload ?? {}) as Record<string, unknown>;

    if (eventType === "PullRequestEvent") {
      const action = typeof payload.action === "string" ? payload.action : "";
      if (!["opened", "reopened", "synchronize", "closed", "ready_for_review"].includes(action)) {
        return { skipped: true, reason: `ignored-pr-action:${action}` };
      }

      const prStub = (payload.pull_request ?? {}) as Record<string, unknown>;
      const num =
        typeof payload.number === "number"
          ? payload.number
          : typeof prStub.number === "number"
            ? prStub.number
            : 0;
      const tagNeedle = `[${alias}#${num}]`;
      const baseApi = `https://api.github.com/repos/${fullRepo}/pulls/${num}`;

      const audit = await ctx.step("run-r1-pr-audit", async () => {
        let title = typeof prStub.title === "string" ? prStub.title : `PR #${num}`;
        let htmlUrl =
          typeof prStub.html_url === "string"
            ? prStub.html_url
            : `https://github.com/${fullRepo}/pull/${num}`;
        let headFullSha =
          typeof (prStub.head as Record<string, unknown> | undefined)?.sha === "string"
            ? String((prStub.head as Record<string, unknown>).sha)
            : "";
        let merged = Boolean(prStub.merged);
        let draft = Boolean(prStub.draft);

        const prResp = await sdk.fetch(baseApi, { connection: "github_main", method: "GET" });
        if (prResp.ok) {
          const prJson = (await prResp.json()) as Record<string, unknown>;
          if (typeof prJson.title === "string") title = prJson.title;
          if (typeof prJson.html_url === "string") htmlUrl = prJson.html_url;
          const h = prJson.head as Record<string, unknown> | undefined;
          if (h && typeof h.sha === "string") headFullSha = h.sha;
          merged = Boolean(prJson.merged);
          draft = Boolean(prJson.draft);
        }

        let files: PrFileItem[] = [];
        let diffText = "";
        let ciStatus = "pending/unknown";

        if (action !== "closed") {
          const filesResp = await sdk.fetch(`${baseApi}/files?per_page=100`, {
            connection: "github_main",
            method: "GET",
          });
          if (filesResp.ok) {
            const rawFiles = (await filesResp.json()) as Array<Record<string, unknown>>;
            if (Array.isArray(rawFiles)) {
              files = rawFiles.map((f) => ({
                filename: String(f.filename ?? ""),
                patch: typeof f.patch === "string" ? f.patch : "",
              }));
            }
          }

          const diffResp = await sdk.fetch(baseApi, {
            connection: "github_main",
            method: "GET",
            headers: { Accept: "application/vnd.github.v3.diff" },
          });
          if (diffResp.ok) {
            diffText = (await diffResp.text()).slice(0, 400000);
          }

          if (headFullSha) {
            const ciResp = await sdk.fetch(
              `https://api.github.com/repos/${fullRepo}/commits/${headFullSha}/check-runs`,
              { connection: "github_main", method: "GET" },
            );
            if (ciResp.ok) {
              const ciJson = (await ciResp.json()) as { check_runs?: Array<Record<string, unknown>> };
              const runs = Array.isArray(ciJson.check_runs) ? ciJson.check_runs : [];
              const guard = runs.find((r) => String(r.name ?? "").toLowerCase().includes("guard")) ?? runs[0];
              if (guard) {
                ciStatus = String(guard.conclusion || guard.status || "pending");
              }
            }
          }
        }

        const triage = triagePrFiles(files);
        const scan = scanDiffText(diffText);
        const isSecurityBlocked = scan.hiddenCount > 0 || scan.highRiskCount > 0;
        const r1Decision = isSecurityBlocked
          ? "BLOCKED-SECURITY"
          : triage.mixedG
            ? "CHANGES-REQUESTED (Lane-G 混改须拆分)"
            : triage.lane === "G"
              ? "NEEDS-R2 → ESCALATE-R4"
              : triage.lane === "D"
                ? "R1-PASSED (待 R3 维护者终审)"
                : "NEEDS-R2 → ESCALATE-R3";

        return {
          title,
          htmlUrl,
          headSha: shortSha(headFullSha),
          merged,
          draft,
          ciStatus,
          triage,
          scan,
          isSecurityBlocked,
          r1Decision,
        };
      });

      await ctx.step("post-discord-radar-pr", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: trimText(
              `\`[PR:${action}] ${tagNeedle} [HEAD:${audit.headSha}] [Lane-${audit.triage.lane}]\` ${audit.title}（by \`@${actor}\`）\n${audit.htmlUrl}`,
              1900,
            ),
          }),
        });
        return assertDiscordOk(raw, "post-discord-radar-pr");
      });

      if (audit.isSecurityBlocked && action !== "closed") {
        const findingLines = audit.scan.findings
          .slice(0, 10)
          .map((f) => `• **[${f.kind}]** \`${f.path}\` (diff L${f.line}) \`[${f.match}]\`: \`${f.snippet}\``)
          .join("\n");

        await ctx.step("alert-private-security-channel", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
              embeds: [
                {
                  title: `🚨 R1 安全阻断｜${tagNeedle} (${audit.title.slice(0, 90)})`,
                  description:
                    `**PR**：${audit.htmlUrl}\n**作者 / HEAD**：\`@${actor}\` · \`${audit.headSha}\` · **Lane-${audit.triage.lane}**\n` +
                    `**scan_diff**：HIDDEN=\`${audit.scan.hiddenCount}\`, REVIEW=\`${audit.scan.reviewCount}\` (高危=\`${audit.scan.highRiskCount}\`)\n\n` +
                    `**命中指针（仅维护者可见，严禁外传）**：\n${findingLines.slice(0, 2800)}`,
                  color: 15158332,
                  footer: { text: "请勿在无凭据沙箱外运行本 PR 代码；核实后按 SECURITY.md 处置" },
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "alert-private-security-channel");
        });
      }

      if (action === "closed") {
        const statusTag = audit.merged ? "MERGED" : "CLOSED";
        const color = audit.merged ? 3066993 : 9807270;
        await ctx.step("post-status-pr-closed", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_PR_STATUS}/messages`, {
              embeds: [
                {
                  title: `[${statusTag}] ${tagNeedle} [HEAD:${audit.headSha}]`,
                  description: `${audit.merged ? "✅ 已合入主线" : "❌ 已关闭（未合入）"}：${audit.title}\n${audit.htmlUrl}`,
                  color,
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "post-status-pr-closed");
        });

        const existing = await ctx.step("find-forum-post-on-close", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
          });
          return findForumPostFromRaw(raw, tagNeedle);
        });
        if (existing) {
          const nextTags = replaceStatusTag(existing.applied_tags, TAG.DONE);
          await ctx.step("tag-forum-post-done", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("PATCH", `/channels/${existing.id}`, { applied_tags: nextTags }),
            });
            return parseDiscordResponse(raw);
          });
          await ctx.step("reply-forum-post-closed", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("POST", `/channels/${existing.id}/messages`, {
                content: `[BOT-ACK] ${audit.merged ? "✅" : "❌"} GitHub PR 已${audit.merged ? "合入主线" : "关闭"}（\`HEAD=${audit.headSha}\`），论坛标签已自动切换为 \`✅ DONE\`。\n${audit.htmlUrl}`,
              }),
            });
            return assertDiscordOk(raw, "reply-forum-post-closed");
          });
        }
        return { handled: true, action, num, merged: audit.merged };
      }

      if (audit.draft) {
        return { handled: true, action, num, draft: true, note: "radar-only-for-draft" };
      }

      const statusLabel = audit.isSecurityBlocked
        ? "BLOCKED-SECURITY"
        : action === "synchronize"
          ? "NEED_RECHECK"
          : "NEED_REVIEW";
      const embedColor = audit.isSecurityBlocked ? 15158332 : audit.triage.mixedG ? 15105570 : 3447003;
      const scanSummary = audit.isSecurityBlocked
        ? `🛡️ HIDDEN=${audit.scan.hiddenCount}, 高危命中=${audit.scan.highRiskCount}（详情已密发维护者私有安全频道）`
        : `HIDDEN=${audit.scan.hiddenCount}, REVIEW=${audit.scan.reviewCount}`;

      await ctx.step("post-status-wall-pr", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_PR_STATUS}/messages`, {
            embeds: [
              {
                title: `[${statusLabel}] ${tagNeedle} [HEAD:${audit.headSha}] [Lane-${audit.triage.lane}]`,
                description:
                  `**${audit.title}**（by \`@${actor}\`）\n${audit.htmlUrl}\n` +
                  `• **R1 预审结论**：\`${audit.r1Decision}\`\n` +
                  `• **CI main-guard**：\`${audit.ciStatus}\` · **scan_diff**：${scanSummary}\n` +
                  `• **终审门槛**：${audit.triage.approvalRequired}`,
                color: embedColor,
              },
            ],
          }),
        });
        return assertDiscordOk(raw, "post-status-wall-pr");
      });

      const existing = await ctx.step("find-existing-forum-post", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
        });
        return findForumPostFromRaw(raw, tagNeedle);
      });
      const desiredStatusTag = audit.isSecurityBlocked
        ? TAG.BLOCKED_SEC
        : audit.triage.mixedG
          ? TAG.BLOCKED
          : TAG.OPEN;
      const desiredLaneTag = LANE_TAG[audit.triage.lane] ?? TAG.LANE_M;

      const receiptBody =
        `**R1 自动审计初稿（基于 \`REVIEW_PROMPT.md\`）**\n` +
        `• **GitHub PR**：${audit.htmlUrl}\n` +
        `• **作者 / HEAD**：\`@${actor}\` · \`${audit.headSha}\`\n` +
        `• **Lane 分级**：\`Lane-${audit.triage.lane}\`（涉及车道：${audit.triage.lanesSeen.join("/")}；改动：${trimText(audit.triage.touchedSummary, 240)}）\n` +
        `• **CI main-guard**：\`${audit.ciStatus}\` · **scan_diff**：${scanSummary}\n` +
        `• **R1 结论**：\`${audit.r1Decision}\` · **终审要求**：${audit.triage.approvalRequired}\n` +
        (audit.isSecurityBlocked
          ? `\n🛡️ **安全阻断**：请勿在未获维护者确认前运行本 PR 代码；完整扫描详情已密发私有安全频。`
          : `\n**接取复核（人 & R2 Agent）**：请去 <#${CH_AGENT_STREAM}> 发送：\n\`CLAIM | task=${alias}#${num} | actor=@你(agent:模型) | head=${audit.headSha} | ttl=24h | scope=R2独立复核\``);

      let forumThreadId = existing?.id ?? null;

      if (!existing) {
        const postTitle = trimText(`${tagNeedle} [Lane-${audit.triage.lane}] ${audit.title}`, 96);
        const created = await ctx.step("create-forum-task-post", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_FORUM_BOARD}/threads`, {
              name: postTitle,
              applied_tags: [desiredStatusTag, desiredLaneTag],
              message: { content: trimText(receiptBody, 1950) },
            }),
          });
          return (assertDiscordOk(raw, "create-forum-task-post") ?? {}) as { id?: string };
        });
        forumThreadId = created.id ?? null;
      } else {
        const nextTags = audit.isSecurityBlocked
          ? replaceStatusTag(existing.applied_tags, TAG.BLOCKED_SEC, desiredLaneTag)
          : existing.applied_tags.includes(desiredLaneTag)
            ? existing.applied_tags
            : Array.from(new Set([...existing.applied_tags, desiredLaneTag])).slice(0, 5);

        await ctx.step("update-forum-post-tags", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("PATCH", `/channels/${existing.id}`, { applied_tags: nextTags }),
          });
          return parseDiscordResponse(raw);
        });

        await ctx.step("post-r1-update-in-forum", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${existing.id}/messages`, {
              content: trimText(
                `[BOT-ACK] 🔄 **检测到 PR \`${action}\`（新 \`HEAD=${audit.headSha}\`），已重跑 R1 自动审计**：\n${receiptBody}`,
                1950,
              ),
            }),
          });
          return assertDiscordOk(raw, "post-r1-update-in-forum");
        });
      }

      return {
        handled: true,
        eventType,
        action,
        num,
        headSha: audit.headSha,
        lane: audit.triage.lane,
        hiddenCount: audit.scan.hiddenCount,
        reviewCount: audit.scan.reviewCount,
        forumThreadId,
      };
    }

    if (eventType === "IssuesEvent") {
      const action = typeof payload.action === "string" ? payload.action : "";
      if (!["opened", "closed", "reopened"].includes(action)) {
        return { skipped: true, reason: `ignored-issue-action:${action}` };
      }
      const issue = (payload.issue ?? {}) as Record<string, unknown>;
      const num = typeof issue.number === "number" ? issue.number : 0;
      const tagNeedle = `[${alias}#${num}]`;
      const title = typeof issue.title === "string" ? issue.title : `Issue #${num}`;
      const htmlUrl =
        typeof issue.html_url === "string"
          ? issue.html_url
          : `https://github.com/${fullRepo}/issues/${num}`;
      const rawLabels = Array.isArray(issue.labels) ? issue.labels : [];
      const labelNames = rawLabels
        .map((l) => (typeof l === "object" && l !== null ? (l as Record<string, unknown>).name : ""))
        .filter((n): n is string => typeof n === "string" && n.length > 0);
      const gate = shouldIssueEnterTaskBoard(title, labelNames);

      await ctx.step("post-discord-radar-issue", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: trimText(
              `\`[ISSUE:${action}] ${tagNeedle}\` ${title}（by \`@${actor}\`）${(action === "opened" || action === "reopened") && !gate.allowed ? `（未命中任务标签门禁 \`${gate.reason}\`）` : ""}\n${htmlUrl}`,
              1900,
            ),
          }),
        });
        return assertDiscordOk(raw, "post-discord-radar-issue");
      });

      if ((action === "opened" || action === "reopened") && gate.allowed) {
        const existing = await ctx.step("find-existing-issue-forum-post", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
          });
          return findForumPostFromRaw(raw, tagNeedle);
        });
        if (!existing) {
          const lane = inferIssueLane(title, labelNames);
          const created = await ctx.step("create-issue-forum-post", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("POST", `/channels/${CH_FORUM_BOARD}/threads`, {
                name: trimText(`${tagNeedle} [Lane-${lane}] ${title}`, 96),
                applied_tags: [TAG.OPEN, LANE_TAG[lane]],
                message: {
                  content: trimText(
                    `**Issue 任务卡片｜\`[OPEN] ${tagNeedle} [Lane-${lane}]\`**\n` +
                      `• **链接**：${htmlUrl}\n` +
                      `• **提出人 / 入池依据**：\`@${actor}\` · ${labelNames.join(", ") || gate.reason}\n` +
                      `• **认领方式**：确认无人重复开发后，去 <#${CH_AGENT_STREAM}> 发送：\n` +
                      `\`CLAIM | task=${alias}#${num} | actor=@你(agent:模型) | head=main | ttl=48h | scope=具体计划\``,
                    1950,
                  ),
                },
              }),
            });
            return (assertDiscordOk(raw, "create-issue-forum-post") ?? {}) as { id?: string };
          });
          return { handled: true, eventType, action, num, gate, forumThreadId: created.id ?? null };
        }
      } else if (action === "closed") {
        const existing = await ctx.step("find-issue-forum-post-on-close", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
          });
          return findForumPostFromRaw(raw, tagNeedle);
        });
        if (existing) {
          const nextTags = replaceStatusTag(existing.applied_tags, TAG.DONE);
          await ctx.step("tag-issue-post-done", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("PATCH", `/channels/${existing.id}`, { applied_tags: nextTags }),
            });
            return parseDiscordResponse(raw);
          });
          await ctx.step("reply-issue-post-closed", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("POST", `/channels/${existing.id}/messages`, {
                content: `[BOT-ACK] ✅ GitHub Issue 已关闭，论坛标签已自动切换为 \`✅ DONE\`。\n${htmlUrl}`,
              }),
            });
            return assertDiscordOk(raw, "reply-issue-post-closed");
          });
        }
      }
      return { handled: true, eventType, action, num, gate };
    }

    if (eventType === "PullRequestReviewEvent") {
      const review = (payload.review ?? {}) as Record<string, unknown>;
      const pr = (payload.pull_request ?? {}) as Record<string, unknown>;
      const num = typeof pr.number === "number" ? pr.number : 0;
      const state = typeof review.state === "string" ? review.state.toLowerCase() : "commented";
      const sha7 = shortSha(review.commit_id);
      const reviewUrl =
        typeof review.html_url === "string"
          ? review.html_url
          : `https://github.com/${fullRepo}/pull/${num}`;
      const snippet = trimText(review.body, 140) || "（无正文摘要）";

      await ctx.step("post-discord-radar-review", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: trimText(`\`[REVIEW:${state}] [${alias}#${num}] [HEAD:${sha7}]\` \`@${actor}\`：${snippet}\n${reviewUrl}`, 1900),
          }),
        });
        return assertDiscordOk(raw, "post-discord-radar-review");
      });

      if (state === "changes_requested" || state === "approved") {
        await ctx.step("post-status-wall-review", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_PR_STATUS}/messages`, {
              embeds: [
                {
                  title: `[${state === "changes_requested" ? "BLOCKED" : "APPROVED"}] [${alias}#${num}] [HEAD:${sha7}]`,
                  description: `\`@${actor}\` ${state === "changes_requested" ? "要求修改" : "已批准"}：${snippet}\n${reviewUrl}`,
                  color: state === "changes_requested" ? 15105570 : 3066993,
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "post-status-wall-review");
        });
      }
      return { handled: true, eventType, num, state, sha7 };
    }

    if (eventType === "PushEvent") {
      const ref = typeof payload.ref === "string" ? payload.ref : "";
      if (ref !== "refs/heads/main") return { skipped: true, reason: `ignored-push-ref:${ref}` };
      const headSha = shortSha(payload.head);
      await ctx.step("post-discord-radar-main-push", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: `\`[PUSH:main] [${alias}] [HEAD:${headSha}]\` \`@${actor}\` 更新了 \`main\` 分支\nhttps://github.com/${fullRepo}/commit/${headSha}`,
          }),
        });
        return assertDiscordOk(raw, "post-discord-radar-main-push");
      });
      return { handled: true, eventType, ref, headSha };
    }

    return { skipped: true, reason: `ignored-event-type:${eventType || "unknown"}` };
  },
});
