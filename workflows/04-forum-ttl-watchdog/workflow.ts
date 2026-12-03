import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";

const sdk = createZapierSdk();

const GUILD_ID = "1578027395993174179";
const CH_FORUM_BOARD = "1578029386987348038";
const CH_AGENT_STREAM = "1578029011840532480";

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
    force: z.boolean().nullable().optional(),
    hour: z.union([z.string(), z.number()]).nullable().optional(),
    pretty_date: z.string().nullable().optional(),
  })
  .loose();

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

function parseTtlHours(raw?: string): number {
  if (!raw) return 24;
  const m = raw.match(/(\d+(?:\.\d+)?)\s*h/i);
  const val = m ? Number(m[1]) : Number(raw);
  if (!Number.isFinite(val) || val <= 0) return 24;
  return Math.min(Math.max(val, 1), 336);
}

function extractTaskTag(name: string): string {
  const m = name.match(/\[([a-zA-Z0-9_-]+#\d+)\]/);
  return m ? m[1] : name.slice(0, 32);
}

export default defineDurable({
  name: "discord-goldbach-forum-ttl-watchdog",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput ?? {});
    const force = Boolean(input.force);

    const clock = await ctx.step("capture-now", async () => {
      const nowMs = Date.now();
      const shanghaiHour = (new Date(nowMs).getUTCHours() + 8) % 24;
      return { nowMs, shanghaiHour };
    });

    if (!force && clock.shanghaiHour % 6 !== 0) {
      return { skipped: true, reason: "outside-6h-window", shanghaiHour: clock.shanghaiHour };
    }

    const claimedThreads = await ctx.step("fetch-claimed-forum-posts", async () => {
      const raw = await sdk.runAction({
        appKey: "DiscordCLIAPI",
        actionType: "write",
        actionKey: "_zap_raw_request",
        connection: "discord_main",
        inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/threads/active`),
      });
      const res = parseDiscordResponse(raw);
      if (!res.ok) {
        throw new Error(`Discord active threads failed (${res.status}): ${(JSON.stringify(res.body) ?? "null").slice(0, 300)}`);
      }
      const data = (res.body ?? {}) as { threads?: Array<Record<string, unknown>> };
      const out: Array<{ id: string; name: string; applied_tags: string[] }> = [];
      for (const t of data.threads ?? []) {
        if (String(t.parent_id ?? "") !== CH_FORUM_BOARD) continue;
        const tags = Array.isArray(t.applied_tags) ? t.applied_tags.map(String) : [];
        if (tags.includes(TAG.DONE) || tags.includes(TAG.BLOCKED_SEC)) continue;
        if (!tags.includes(TAG.CLAIMED)) continue;
        out.push({ id: String(t.id ?? ""), name: String(t.name ?? ""), applied_tags: tags });
        if (out.length >= 25) break;
      }
      return out;
    });

    let warnings = 0;
    let autoReleased = 0;

    for (let i = 0; i < claimedThreads.length; i++) {
      const th = claimedThreads[i];
      const task = extractTaskTag(th.name);

      const messages = await ctx.step(`fetch-post-messages-${i}`, async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("GET", `/channels/${th.id}/messages?limit=50`),
        });
        const res = parseDiscordResponse(raw);
        if (!res.ok) return [] as Array<{ content: string; timestamp: string }>;
        const arr = Array.isArray(res.body) ? (res.body as Array<Record<string, unknown>>) : [];
        return arr
          .reverse()
          .map((m) => ({
            content: typeof m.content === "string" ? m.content : "",
            timestamp: typeof m.timestamp === "string" ? m.timestamp : "",
          }));
      });

      let state: "NONE" | "CLAIMED" | "ENDED" = "NONE";
      let actor = "认领人";
      let ttlHours = 24;
      let lastActivityMs = 0;
      let warned = false;

      for (const msg of messages) {
        const tsMs = Date.parse(msg.timestamp) || 0;
        if (msg.content.includes("[TTL-REMINDER]")) {
          warned = true;
          continue;
        }
        if (msg.content.includes("[AUTO-RELEASE]")) {
          state = "ENDED";
          continue;
        }
        const claimMatch = msg.content.match(/CLAIM\s*[|｜]\s*(.+)/i) || msg.content.match(/已登记认领｜(.+)/);
        if (claimMatch) {
          state = "CLAIMED";
          lastActivityMs = tsMs;
          warned = false;
          const ttlM = msg.content.match(/ttl[=：:]\s*`?(\d+(?:\.\d+)?h?)`?/i) || msg.content.match(/时限[：:]\s*`?(\d+(?:\.\d+)?h?)`?/i);
          ttlHours = parseTtlHours(ttlM?.[1]);
          const actorM = msg.content.match(/actor[=：:]\s*([^\s|｜`]+)/i) || msg.content.match(/认领方[：:]\s*([^\s|｜]+)/);
          if (actorM?.[1]) actor = actorM[1];
          continue;
        }
        if (state === "CLAIMED" && (/PROGRESS\s*[|｜]/i.test(msg.content) || msg.content.includes("进度已记录"))) {
          lastActivityMs = tsMs;
          warned = false;
          continue;
        }
        if (/^(HANDOFF|RELEASE|BLOCKED)\s*[|｜]/i.test(msg.content.trim()) || msg.content.includes("已收到交棒") || msg.content.includes("任务已释放")) {
          state = "ENDED";
        }
      }

      if (state !== "CLAIMED" || lastActivityMs <= 0) continue;
      const elapsedHours = (clock.nowMs - lastActivityMs) / 3600000;
      const elapsedStr = elapsedHours.toFixed(1);

      if (elapsedHours >= ttlHours) {
        const nextTags = Array.from(new Set([TAG.OPEN, ...th.applied_tags.filter((t) => !STATUS_TAG_SET.has(t))])).slice(0, 5);
        await ctx.step(`retag-open-${i}`, async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("PATCH", `/channels/${th.id}`, { applied_tags: nextTags }),
          });
          return parseDiscordResponse(raw);
        });
        await ctx.step(`post-release-in-thread-${i}`, async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${th.id}/messages`, {
              content: `[BOT-ACK] 🧊 [AUTO-RELEASE] 认领已超过时限（\`${ttlHours}h\` 无进展，距上次活动 \`${elapsedStr}h\`），已自动把论坛标签切回 \`🆕 OPEN\`，欢迎接盘！（原认领方：${actor}）`,
            }),
          });
          return parseDiscordResponse(raw);
        });
        await ctx.step(`log-release-stream-${i}`, async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_AGENT_STREAM}/messages`, {
              content: `\`[WATCHDOG:AUTO-RELEASE] [${task}]\` prev_actor=${actor} | ttl=${ttlHours}h | elapsed=${elapsedStr}h | post=<#${th.id}>`,
            }),
          });
          return parseDiscordResponse(raw);
        });
        autoReleased++;
      } else if (elapsedHours >= ttlHours * 0.75 && !warned) {
        await ctx.step(`post-reminder-in-thread-${i}`, async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${th.id}/messages`, {
              content: `[BOT-ACK] ⏰ [TTL-REMINDER] 提醒 ${actor}：任务 \`${task}\` 距上次进展已过 \`${elapsedStr}h\`（时限 \`${ttlHours}h\`）。如需继续请去 <#${CH_AGENT_STREAM}> 发送 \`PROGRESS | task=${task} | status=... | next=...\` 续期，否则到期自动切回 \`🆕 OPEN\`。`,
            }),
          });
          return parseDiscordResponse(raw);
        });
        warnings++;
      }
    }

    return {
      checkedClaimedPosts: claimedThreads.length,
      warnings,
      autoReleased,
      shanghaiHour: clock.shanghaiHour,
      forced: force,
    };
  },
});
