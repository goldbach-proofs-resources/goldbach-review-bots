import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";

const sdk = createZapierSdk();

const GUILD_ID = "1578027395993174179";
const ZAPIER_BOT_ID = "368105370532577280";

const CH_FORUM_BOARD = "1578029386987348038";
const CH_PR_STATUS = "1578028935977902163";
const CH_AGENT_STREAM = "1578029011840532480";
const CH_SECURITY = "1578029064084652052";

const TAG = {
  OPEN: "1578029386987348039",
  CLAIMED: "1578029386987348040",
  BLOCKED: "1578029386987348041",
  IN_REVIEW: "1578029386987348042",
  DONE: "1578029386987348043",
  BLOCKED_SEC: "1578029386987348044",
} as const;

const STATUS_TAG_SET = new Set<string>([
  TAG.OPEN,
  TAG.CLAIMED,
  TAG.BLOCKED,
  TAG.IN_REVIEW,
  TAG.DONE,
  TAG.BLOCKED_SEC,
]);

const InputSchema = z
  .object({
    id: z.string().nullable().optional(),
    type: z.number().nullable().optional(),
    content: z.string().nullable().optional(),
    channel_id: z.string().nullable().optional(),
    author: z
      .object({
        id: z.string().nullable().optional(),
        username: z.string().nullable().optional(),
        global_name: z.string().nullable().optional(),
        bot: z.boolean().nullable().optional(),
      })
      .loose()
      .nullable()
      .optional(),
  })
  .loose();

type RelayCmd = "CLAIM" | "PROGRESS" | "BLOCKED" | "HANDOFF" | "RELEASE";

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

function parseRelayCommand(text: string): { cmd: RelayCmd; fields: Record<string, string> } | null {
  const firstLine = text.split(/\r?\n/)[0].trim().replace(/^`+|`+$/g, "").trim();
  const match = firstLine.match(/^(CLAIM|PROGRESS|BLOCKED|HANDOFF|RELEASE)\s*[|｜]\s*(.+)$/i);
  if (!match) return null;
  const cmd = match[1].toUpperCase() as RelayCmd;
  const fields: Record<string, string> = {};
  for (const part of match[2].split(/[|｜]/).map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      const k = part.slice(0, eq).trim().toLowerCase();
      const v = part.slice(eq + 1).trim();
      if (k && v) fields[k] = v;
    } else if (!fields.task) {
      fields.task = part;
    } else if (!fields.note) {
      fields.note = part;
    }
  }
  return { cmd, fields };
}

function parseReviewReceipt(text: string) {
  const prMatch = text.match(/PR\s*#(\d+)/i);
  const decisionMatch = text.match(
    /Decision:\s*(BLOCKED-SECURITY|CHANGES-REQUESTED|APPROVE-RECOMMENDED|ESCALATE-R3|ESCALATE-R4|NEEDS-R2)/i,
  );
  if (!prMatch || !decisionMatch) return null;
  const shaMatch = text.match(/@\s*([0-9a-f]{7,40})/i);
  const laneMatch = text.match(/Lane:\s*([GAMCD])/i);
  const modelMatch = text.match(/Model\s*\/\s*tool:\s*(.+)/i);
  const humanMatch = text.match(/Human action needed:\s*(.+)/i);
  return {
    prNum: prMatch[1],
    headSha: shaMatch ? shaMatch[1].slice(0, 7) : "unknown",
    lane: laneMatch ? laneMatch[1].toUpperCase() : "?",
    decision: decisionMatch[1].toUpperCase(),
    model: modelMatch ? modelMatch[1].trim().slice(0, 80) : "unspecified",
    humanAction: humanMatch ? humanMatch[1].trim().slice(0, 200) : "见完整回执",
  };
}

function findForumPostFromRaw(raw: unknown, taskKey: string): { id: string; name: string; applied_tags: string[] } | null {
  const res = parseDiscordResponse(raw);
  if (!res.ok) return null;
  const data = (res.body ?? {}) as { threads?: Array<Record<string, unknown>> };
  const needle = taskKey.startsWith("[") ? taskKey : `[${taskKey}]`;
  const altNeedle = taskKey.replace(/^#/, "");
  for (const t of data.threads ?? []) {
    if (String(t.parent_id ?? "") !== CH_FORUM_BOARD) continue;
    const name = typeof t.name === "string" ? t.name : "";
    if (name.includes(needle) || (altNeedle && name.includes(`#${altNeedle}]`))) {
      return {
        id: String(t.id ?? ""),
        name,
        applied_tags: Array.isArray(t.applied_tags) ? t.applied_tags.map(String) : [],
      };
    }
  }
  return null;
}

function buildNextTags(existingTags: string[], newStatusTag: string): string[] {
  const kept = existingTags.filter((t) => !STATUS_TAG_SET.has(t));
  return Array.from(new Set([newStatusTag, ...kept])).slice(0, 5);
}

export default defineDurable({
  name: "discord-goldbach-forum-task-relay-bot",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput ?? {});
    const content = (input.content ?? "").trim();

    if (!content) return { skipped: true, reason: "empty-content" };
    if (input.type !== undefined && input.type !== null && input.type !== 0 && input.type !== 19) {
      return { skipped: true, reason: `ignored-msg-type:${input.type}` };
    }
    if (content.includes("[BOT-ACK]") || input.author?.id === ZAPIER_BOT_ID) {
      return { skipped: true, reason: "self-bot-loop-guard" };
    }

    const senderLabel = input.author?.id
      ? `<@${input.author.id}>`
      : input.author?.username
        ? `@${input.author.username}`
        : "member/agent";
    const msgLink = input.id
      ? `https://discord.com/channels/${GUILD_ID}/${input.channel_id ?? CH_AGENT_STREAM}/${input.id}`
      : "";

    const cmdParsed = parseRelayCommand(content);
    if (cmdParsed) {
      const { cmd, fields } = cmdParsed;
      const task = fields.task ?? "未指定任务";
      const actor = fields.actor ?? senderLabel;
      const head = fields.head ?? "未指定";
      const ttl = fields.ttl ?? "24h";
      const scope = fields.scope ?? fields.note ?? "见上文";
      const status = fields.status ?? fields.note ?? "进行中";
      const next = fields.next ?? "待确认";
      const reason = fields.reason ?? fields.note ?? "见上文";
      const unblock = fields.unblock ?? "待确认";
      const result = (fields.result ?? "INFO").toUpperCase();
      const evidence = fields.evidence ?? "未附链接";
      const logUrl = fields.log ?? msgLink;

      const targetPost = await ctx.step("find-forum-post-for-cmd", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
        });
        return findForumPostFromRaw(raw, task);
      });

      const tagByCmd: Partial<Record<RelayCmd, string>> = {
        CLAIM: TAG.CLAIMED,
        BLOCKED: TAG.BLOCKED,
        HANDOFF: TAG.IN_REVIEW,
        RELEASE: TAG.OPEN,
      };
      const newTag = tagByCmd[cmd];

      if (targetPost && newTag) {
        const nextTags = buildNextTags(targetPost.applied_tags, newTag);
        await ctx.step("update-forum-status-tag", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("PATCH", `/channels/${targetPost.id}`, { applied_tags: nextTags }),
          });
          return parseDiscordResponse(raw);
        });
      }

      let forumMsg = "";
      let ackMsg = "";
      let statusWallEmbed: Record<string, unknown> | null = null;

      if (cmd === "CLAIM") {
        forumMsg = `[BOT-ACK] 👀 **已登记认领**｜认领方：${actor}｜基准提交：\`${head}\`｜时限：\`${ttl}\`\n• 范围：${scope}\n• 作业记录：${msgLink}`;
        ackMsg = `[BOT-ACK] 👀 已同步认领 \`${task}\` → ${targetPost ? `<#${targetPost.id}>（标签已切 \`👀 CLAIMED\`）` : "（未找到匹配论坛帖，已登记流水）"}`;
      } else if (cmd === "PROGRESS") {
        forumMsg = `[BOT-ACK] 🛠️ **进度更新（TTL 已刷新）**｜HEAD：\`${head}\`｜进展：${status}｜下一步：${next}\n• 作业记录：${msgLink}`;
        ackMsg = `[BOT-ACK] 🛠️ 已刷新 \`${task}\` 进度 → ${targetPost ? `<#${targetPost.id}>` : "已记录"}`;
      } else if (cmd === "BLOCKED") {
        forumMsg = `[BOT-ACK] 🚧 **已标记阻塞**｜原因：${reason}｜解锁条件：${unblock}（上报：${actor}）`;
        ackMsg = `[BOT-ACK] 🚧 已标记 \`${task}\` 阻塞并同步状态墙 → ${targetPost ? `<#${targetPost.id}>（标签已切 \`🚧 BLOCKED\`）` : "已同步"}`;
        statusWallEmbed = {
          title: `[BLOCKED] [${task}]`,
          description: `阻塞原因：${reason}\n解锁条件：${unblock}\n上报人：${actor}｜论坛帖：${targetPost ? `<#${targetPost.id}>` : "无"}`,
          color: 15105570,
        };
      } else if (cmd === "HANDOFF") {
        forumMsg = `[BOT-ACK] 🧪 **已收到交棒**｜HEAD：\`${head}\`｜结果：\`${result}\`\n• 证据：${evidence}\n• 日志：${logUrl}\n• 下一棒：${next}`;
        ackMsg = `[BOT-ACK] 🧪 已交棒 \`${task}\` 并同步状态墙 → ${targetPost ? `<#${targetPost.id}>（标签已切 \`🧪 IN_REVIEW\`）` : "已同步"}`;
        statusWallEmbed = {
          title: `[NEED_REVIEW] [${task}] [HEAD:${head}]`,
          description: `交棒结果：\`${result}\`\n下一棒：${next}\n证据：${evidence}\n日志：${logUrl}`,
          color: 3447003,
        };
      } else {
        forumMsg = `[BOT-ACK] 🧊 **任务已释放，重新开放认领**｜原因：${reason}（原认领：${actor}）`;
        ackMsg = `[BOT-ACK] 🧊 已释放 \`${task}\` → ${targetPost ? `<#${targetPost.id}>（标签已切回 \`🆕 OPEN\`）` : "已记录"}`;
      }

      if (targetPost) {
        await ctx.step("mirror-cmd-to-forum-post", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${targetPost.id}/messages`, {
              content: forumMsg.slice(0, 1900),
            }),
          });
          return assertDiscordOk(raw, "mirror-cmd-to-forum-post");
        });
      }

      await ctx.step("ack-in-agent-stream", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_AGENT_STREAM}/messages`, {
            content: ackMsg.slice(0, 1900),
          }),
        });
        return assertDiscordOk(raw, "ack-in-agent-stream");
      });

      if (statusWallEmbed) {
        await ctx.step("sync-cmd-to-status-wall", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_PR_STATUS}/messages`, {
              embeds: [statusWallEmbed],
            }),
          });
          return assertDiscordOk(raw, "sync-cmd-to-status-wall");
        });
      }

      return { handled: true, mode: "command", cmd, task, forumThreadId: targetPost?.id ?? null };
    }

    const receipt = parseReviewReceipt(content);
    if (receipt) {
      const targetPost = await ctx.step("find-forum-post-for-receipt", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
        });
        return findForumPostFromRaw(raw, `toolkit#${receipt.prNum}`);
      });

      const nextTag =
        receipt.decision === "BLOCKED-SECURITY"
          ? TAG.BLOCKED_SEC
          : receipt.decision === "CHANGES-REQUESTED"
            ? TAG.BLOCKED
            : TAG.IN_REVIEW;

      if (targetPost) {
        const nextTags = buildNextTags(targetPost.applied_tags, nextTag);
        await ctx.step("update-forum-tag-from-receipt", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("PATCH", `/channels/${targetPost.id}`, { applied_tags: nextTags }),
          });
          return parseDiscordResponse(raw);
        });
        await ctx.step("mirror-receipt-to-forum", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${targetPost.id}/messages`, {
              content:
                `[BOT-ACK] 🧾 **收到 R2 Review Receipt**（来自 ${senderLabel} · \`${receipt.model}\`）\n` +
                `• **PR / HEAD**：\`#${receipt.prNum}\` · \`${receipt.headSha}\` · **Lane-${receipt.lane}**\n` +
                `• **结论**：\`${receipt.decision}\`\n` +
                `• **待维护者处理**：${receipt.humanAction}\n` +
                `• **完整回执**：${msgLink}`,
            }),
          });
          return assertDiscordOk(raw, "mirror-receipt-to-forum");
        });
      }

      const color =
        receipt.decision === "BLOCKED-SECURITY"
          ? 15158332
          : receipt.decision === "CHANGES-REQUESTED"
            ? 15105570
            : 3066993;

      await ctx.step("sync-receipt-to-status-wall", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_PR_STATUS}/messages`, {
            embeds: [
              {
                title: `[${receipt.decision}] [toolkit#${receipt.prNum}] [HEAD:${receipt.headSha}] [Lane-${receipt.lane}]`,
                description: `收到 R2 审稿回执（\`${receipt.model}\`）\n• **人工待办**：${receipt.humanAction}\n• **回执链接**：${msgLink}`,
                color,
              },
            ],
          }),
        });
        return assertDiscordOk(raw, "sync-receipt-to-status-wall");
      });

      if (receipt.decision === "BLOCKED-SECURITY") {
        await ctx.step("alert-security-from-receipt", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
              embeds: [
                {
                  title: `🚨 R2 审稿报告安全阻断｜PR #${receipt.prNum}`,
                  description: `提交者：${senderLabel}（\`${receipt.model}\`）\nHEAD：\`${receipt.headSha}\`\n完整回执：${msgLink}`,
                  color: 15158332,
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "alert-security-from-receipt");
        });
      }

      await ctx.step("ack-receipt-in-stream", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_AGENT_STREAM}/messages`, {
            content: `[BOT-ACK] 🧾 已归档 PR \`#${receipt.prNum}\` 的 Review Receipt（\`${receipt.decision}\`）并同步状态墙${targetPost ? `与 <#${targetPost.id}>` : ""}。`,
          }),
        });
        return assertDiscordOk(raw, "ack-receipt-in-stream");
      });

      return { handled: true, mode: "receipt", prNum: receipt.prNum, decision: receipt.decision };
    }

    return { skipped: true, reason: "ordinary-log-message" };
  },
});
