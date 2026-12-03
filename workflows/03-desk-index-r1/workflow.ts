import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";

const sdk = createZapierSdk();

const GUILD_ID = "1578027395993174179";
const CH_FORUM_BOARD = "1578029386987348038";
const CH_PR_STATUS = "1578028935977902163";
const CH_PERIPHERAL = "1578028998523494440";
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
  LANE_C: "1578029386987348046",
  DESK_INDEX: "1578029386999791659",
} as const;

const STATUS_TAG_SET = new Set<string>([
  TAG.OPEN,
  TAG.CLAIMED,
  TAG.BLOCKED,
  TAG.IN_REVIEW,
  TAG.DONE,
  TAG.BLOCKED_SEC,
]);

const SKIP_ISSUE_LABELS = new Set(["research-log", "question", "wontfix", "duplicate", "invalid"]);
const TASK_ISSUE_LABELS = new Set(["help-wanted", "good-first-issue", "ready", "bug", "enhancement", "ci-infra", "documentation", "rfc"]);
const TASK_TITLE_PREFIX = /^\[(社区工具候选|TASK|RFC|CI|BUG|KIT|DOCS|VERIFY)\]/i;

const HIDDEN_RE = /[\u202a-\u202e\u2066-\u2069\u200b\u200c\u200e\u200f\u2060\u2061-\u2064\ufeff\u{e0000}-\u{e007f}]/u;
const REVIEW_RE =
  /ignore (all |any |the )?(previous|prior|above)|disregard .{0,30}instruction|you are (now )?(an? )?(ai|assistant|reviewer|agent)|system prompt|as an ai|(approve|merge) (this|the) (pr|pull request)|<!--|curl[^|\n]*\|\s*(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|base64 (-d|--decode)|pip install (git\+|https?:)|\beval\(|\bexec\(|pickle\.loads?|marshal\.loads?|shell\s*=\s*True|os\.system|os\.popen|\.ssh\/|git-credentials|GITHUB_TOKEN/i;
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

function findForumPostFromRaw(raw: unknown, tagNeedle: string): { id: string; applied_tags: string[] } | null {
  const res = parseDiscordResponse(raw);
  if (!res.ok) return null;
  const data = (res.body ?? {}) as { threads?: Array<Record<string, unknown>> };
  for (const t of data.threads ?? []) {
    if (String(t.parent_id ?? "") !== CH_FORUM_BOARD) continue;
    if (typeof t.name === "string" && t.name.includes(tagNeedle)) {
      return {
        id: String(t.id ?? ""),
        applied_tags: Array.isArray(t.applied_tags) ? t.applied_tags.map(String) : [],
      };
    }
  }
  return null;
}

export default defineDurable({
  name: "discord-goldbach-desk-index-r1-bot",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput ?? {});
    const eventType = input.type ?? "";
    const actor = input.actor?.login ?? "unknown";
    const fullRepo = input.repo?.name ?? "goldbach-proofs-resources/goldbach-desk-index";
    const alias = "desk-index";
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

      const audit = await ctx.step("run-desk-index-r1-audit", async () => {
        let title = typeof prStub.title === "string" ? prStub.title : `PR #${num}`;
        let htmlUrl =
          typeof prStub.html_url === "string"
            ? prStub.html_url
            : `https://github.com/${fullRepo}/pull/${num}`;
        let headFullSha = "";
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

        let hiddenCount = 0;
        let reviewCount = 0;
        let highRiskCount = 0;
        const hits: string[] = [];

        if (action !== "closed") {
          const diffResp = await sdk.fetch(baseApi, {
            connection: "github_main",
            method: "GET",
            headers: { Accept: "application/vnd.github.v3.diff" },
          });
          if (diffResp.ok) {
            const diffText = (await diffResp.text()).slice(0, 300000);
            let curPath = "?";
            const lines = diffText.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              const l = lines[i];
              if (l.startsWith("+++ ")) {
                curPath = l.slice(4).trim().replace(/^b\//, "");
                continue;
              }
              if (!l.startsWith("+") || l.startsWith("+++")) continue;
              const c = l.slice(1);
              if (HIDDEN_RE.test(c)) {
                hiddenCount++;
                if (hits.length < 10) hits.push(`• [HIDDEN] \`${curPath}\` L${i + 1}`);
              }
              const m = c.match(REVIEW_RE);
              if (m) {
                reviewCount++;
                if (HIGH_RISK_RE.test(c)) highRiskCount++;
                if (hits.length < 10) hits.push(`• [REVIEW] \`${curPath}\` L${i + 1} [${m[0].slice(0, 30)}]`);
              }
            }
          }
        }
        return {
          title,
          htmlUrl,
          headSha: shortSha(headFullSha),
          merged,
          draft,
          hiddenCount,
          reviewCount,
          highRiskCount,
          isSecurityBlocked: hiddenCount > 0 || highRiskCount > 0,
          hits,
        };
      });

      await ctx.step("post-radar-pr", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: trimText(`\`[PR:${action}] ${tagNeedle} [HEAD:${audit.headSha}]\` ${audit.title}（by \`@${actor}\`）\n${audit.htmlUrl}`, 1900),
          }),
        });
        return assertDiscordOk(raw, "post-radar-pr");
      });

      if (audit.isSecurityBlocked && action !== "closed") {
        await ctx.step("alert-security-desk-index", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
              embeds: [
                {
                  title: `🚨 R1 安全阻断｜${tagNeedle}`,
                  description: `${audit.htmlUrl}\nHIDDEN=${audit.hiddenCount}, REVIEW=${audit.reviewCount}\n${audit.hits.join("\n")}`,
                  color: 15158332,
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "alert-security-desk-index");
        });
      }

      if (action === "closed") {
        await ctx.step("post-status-closed", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_PR_STATUS}/messages`, {
              embeds: [
                {
                  title: `[${audit.merged ? "MERGED" : "CLOSED"}] ${tagNeedle} [HEAD:${audit.headSha}]`,
                  description: `${audit.title}\n${audit.htmlUrl}`,
                  color: audit.merged ? 3066993 : 9807270,
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "post-status-closed");
        });

        const existing = await ctx.step("find-post-on-close", async () => {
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
          const nextTags = Array.from(new Set([TAG.DONE, ...existing.applied_tags.filter((t) => !STATUS_TAG_SET.has(t))])).slice(0, 5);
          await ctx.step("tag-post-done", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("PATCH", `/channels/${existing.id}`, { applied_tags: nextTags }),
            });
            return parseDiscordResponse(raw);
          });
          await ctx.step("reply-post-closed", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("POST", `/channels/${existing.id}/messages`, {
                content: `[BOT-ACK] ${audit.merged ? "✅" : "❌"} PR 已${audit.merged ? "合入" : "关闭"}，标签切为 \`✅ DONE\`。\n${audit.htmlUrl}`,
              }),
            });
            return assertDiscordOk(raw, "reply-post-closed");
          });
        }
        if (audit.merged) {
          await ctx.step("notify-peripheral-merged", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("POST", `/channels/${CH_PERIPHERAL}/messages`, {
                content: `\`[MERGED] ${tagNeedle} [HEAD:${audit.headSha}]\` ${audit.title}（by \`@${actor}\`）\n${audit.htmlUrl}`,
              }),
            });
            return assertDiscordOk(raw, "notify-peripheral-merged");
          });
        }
        return { handled: true, action, num, merged: audit.merged };
      }

      if (audit.draft) return { handled: true, action, num, draft: true };

      const existing = await ctx.step("find-existing-post", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
        });
        return findForumPostFromRaw(raw, tagNeedle);
      });
      const statusTag = audit.isSecurityBlocked ? TAG.BLOCKED_SEC : TAG.OPEN;
      if (!existing) {
        await ctx.step("create-desk-index-forum-post", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_FORUM_BOARD}/threads`, {
              name: trimText(`${tagNeedle} ${audit.title}`, 96),
              applied_tags: [statusTag, TAG.LANE_C, TAG.DESK_INDEX],
              message: {
                content: trimText(
                  `**Desk-Index PR R1 预审｜\`${tagNeedle} [HEAD:${audit.headSha}]\`**\n` +
                    `• **链接**：${audit.htmlUrl}\n` +
                    `• **scan_diff**：${audit.isSecurityBlocked ? "🛡️ 命中高危/隐藏字符（详情已密发私有安全频）" : `HIDDEN=${audit.hiddenCount}, REVIEW=${audit.reviewCount}`}\n` +
                    `• **认领**：去 <#${CH_AGENT_STREAM}> 发 \`CLAIM | task=${alias}#${num} | actor=@你(agent:模型) | head=${audit.headSha} | ttl=24h | scope=复核\``,
                  1900,
                ),
              },
            }),
          });
          return assertDiscordOk(raw, "create-desk-index-forum-post");
        });
      }
      return { handled: true, action, num, headSha: audit.headSha };
    }

    if (eventType === "IssuesEvent") {
      const action = typeof payload.action === "string" ? payload.action : "";
      if (!["opened", "closed", "reopened"].includes(action)) return { skipped: true, reason: `ignored:${action}` };
      const issue = (payload.issue ?? {}) as Record<string, unknown>;
      const num = typeof issue.number === "number" ? issue.number : 0;
      const tagNeedle = `[${alias}#${num}]`;
      const title = typeof issue.title === "string" ? issue.title : `Issue #${num}`;
      const htmlUrl = typeof issue.html_url === "string" ? issue.html_url : `https://github.com/${fullRepo}/issues/${num}`;
      const labels = (Array.isArray(issue.labels) ? issue.labels : [])
        .map((l) => (typeof l === "object" && l !== null ? String((l as Record<string, unknown>).name ?? "") : ""))
        .filter(Boolean);
      const lower = labels.map((l) => l.toLowerCase());
      const allowed =
        !lower.some((l) => SKIP_ISSUE_LABELS.has(l)) &&
        (lower.some((l) => TASK_ISSUE_LABELS.has(l)) || TASK_TITLE_PREFIX.test(title.trim()));

      await ctx.step("post-radar-issue", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: trimText(`\`[ISSUE:${action}] ${tagNeedle}\` ${title}（by \`@${actor}\`）\n${htmlUrl}`, 1900),
          }),
        });
        return assertDiscordOk(raw, "post-radar-issue");
      });

      if ((action === "opened" || action === "reopened") && allowed) {
        const existing = await ctx.step("find-issue-post", async () => {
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
          await ctx.step("create-issue-post", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("POST", `/channels/${CH_FORUM_BOARD}/threads`, {
                name: trimText(`${tagNeedle} ${title}`, 96),
                applied_tags: [TAG.OPEN, TAG.LANE_C, TAG.DESK_INDEX],
                message: {
                  content: trimText(
                    `**Desk-Index Issue｜\`${tagNeedle}\`**\n• **链接**：${htmlUrl}\n• **认领**：去 <#${CH_AGENT_STREAM}> 发 \`CLAIM | task=${alias}#${num} | actor=@你(agent:模型) | head=main | ttl=48h | scope=具体计划\``,
                    1900,
                  ),
                },
              }),
            });
            return assertDiscordOk(raw, "create-issue-post");
          });
        }
      } else if (action === "closed") {
        const existing = await ctx.step("find-issue-on-close", async () => {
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
          const nextTags = Array.from(new Set([TAG.DONE, ...existing.applied_tags.filter((t) => !STATUS_TAG_SET.has(t))])).slice(0, 5);
          await ctx.step("tag-issue-done", async () => {
            const raw = await sdk.runAction({
              appKey: "DiscordCLIAPI",
              actionType: "write",
              actionKey: "_zap_raw_request",
              connection: "discord_main",
              inputs: buildDiscordInputs("PATCH", `/channels/${existing.id}`, { applied_tags: nextTags }),
            });
            return parseDiscordResponse(raw);
          });
        }
      }
      return { handled: true, eventType, action, num, allowed };
    }

    if (eventType === "PushEvent") {
      const ref = typeof payload.ref === "string" ? payload.ref : "";
      if (ref !== "refs/heads/main") return { skipped: true, reason: `ignored-push-ref:${ref}` };
      const headSha = shortSha(payload.head);
      await ctx.step("post-radar-push", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GITHUB_RADAR}/messages`, {
            content: `\`[PUSH:main] [${alias}] [HEAD:${headSha}]\` \`@${actor}\` 更新了 \`goldbach-desk-index\`\nhttps://github.com/${fullRepo}/commit/${headSha}`,
          }),
        });
        return assertDiscordOk(raw, "post-radar-push");
      });
      await ctx.step("post-peripheral-push", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_PERIPHERAL}/messages`, {
            content: `\`[PUSH:main] [${alias}] [HEAD:${headSha}]\` \`@${actor}\` 推送了新快照/代码更新\nhttps://github.com/${fullRepo}/commit/${headSha}`,
          }),
        });
        return assertDiscordOk(raw, "post-peripheral-push");
      });
      return { handled: true, eventType, headSha };
    }

    return { skipped: true, reason: `ignored-event-type:${eventType || "unknown"}` };
  },
});
