import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";

const sdk = createZapierSdk();

const GUILD_ID = "1578027395993174179";
const ZAPIER_BOT_ID = "368105370532577280";
const XIAOMI_BOT_ID = "1578040072480096429";

const CH_GATE = "1578045227908988999";
const CH_AGENT_STREAM = "1578029011840532480";
const CH_SECURITY = "1578029064084652052";

const ROLE_MAINTAINER = "1578028288872546427";
const ROLE_AGENT = "1578028321206177822";
const ROLE_CONTRIBUTOR = "1578028354215608370";

const InputSchema = z
  .object({
    id: z.union([z.string(), z.number()]).nullable().optional(),
    username: z.string().nullable().optional(),
    bot: z.union([z.boolean(), z.string()]).nullable().optional(),
    roles: z.union([z.array(z.string()), z.string()]).nullable().optional(),
    user: z
      .object({
        id: z.string().nullable().optional(),
        username: z.string().nullable().optional(),
        bot: z.union([z.boolean(), z.string()]).nullable().optional(),
      })
      .loose()
      .nullable()
      .optional(),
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

function assertDiscordOk(raw: unknown, label: string): unknown {
  const res = parseDiscordResponse(raw);
  if (!res.ok) {
    throw new Error(`${label} failed (${res.status}): ${(JSON.stringify(res.body) ?? "null").slice(0, 240)}`);
  }
  return res.body;
}

export default defineDurable({
  name: "discord-goldbach-auto-welcome-bot",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput ?? {});
    const userId = String(input.id ?? input.user?.id ?? "").trim();
    const username = String(input.username ?? input.user?.username ?? "new-member");
    const rawBot = input.bot ?? input.user?.bot ?? false;
    const isBot = rawBot === true || String(rawBot).toLowerCase() === "true";

    if (!userId) return { skipped: true, reason: "missing-user-id" };
    if (userId === ZAPIER_BOT_ID || userId === XIAOMI_BOT_ID) {
      return { skipped: true, reason: "house-bot-exempt", userId };
    }

    const memberInfo = await ctx.step("fetch-member-roles", async () => {
      const raw = await sdk.runAction({
        appKey: "DiscordCLIAPI",
        actionType: "write",
        actionKey: "_zap_raw_request",
        connection: "discord_main",
        inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/members/${userId}`),
      });
      const res = parseDiscordResponse(raw);
      if (!res.ok) return { found: false, roles: [] as string[], botFlag: isBot };
      const body = (res.body ?? {}) as { roles?: unknown[]; user?: { bot?: boolean } };
      return {
        found: true,
        roles: Array.isArray(body.roles) ? body.roles.map(String) : [],
        botFlag: isBot || Boolean(body.user?.bot),
      };
    });

    if (memberInfo.botFlag) {
      if (memberInfo.roles.includes(ROLE_AGENT)) {
        return { skipped: true, reason: "bot-already-tagged-agent", userId };
      }

      const tagRes = await ctx.step("auto-tag-bot-agent", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("PUT", `/guilds/${GUILD_ID}/members/${userId}/roles/${ROLE_AGENT}`),
        });
        return parseDiscordResponse(raw);
      });

      await ctx.step("log-bot-joined-security", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
            content: `[GATE-ACK] 🤖 检测到新外部 Bot 入群：<@${userId}>（\`${username}\`）｜自动贴 \`🤖 Agent\` 隔离组：${tagRes.ok ? "成功 ✅" : `失败 HTTP ${tagRes.status} ⚠️（请检查身份组排序）`}`,
          }),
        });
        return assertDiscordOk(raw, "log-bot-joined-security");
      });

      await ctx.step("announce-bot-in-agent-stream", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_AGENT_STREAM}/messages`, {
            content: `[GATE-ACK] 🤖 欢迎新 Agent 分身 <@${userId}> 报到！已自动贴上 \`🤖 Agent\` 隔离身份组，请在本频道按标准格式发送 \`CLAIM / PROGRESS / HANDOFF\` 与 Review Receipt。`,
          }),
        });
        return assertDiscordOk(raw, "announce-bot-in-agent-stream");
      });

      return { handled: true, kind: "bot", userId, tagged: tagRes.ok };
    }

    if (memberInfo.roles.includes(ROLE_MAINTAINER) || memberInfo.roles.includes(ROLE_CONTRIBUTOR)) {
      return { skipped: true, reason: "already-verified-human", userId };
    }

    await ctx.step("welcome-human-in-gate", async () => {
      const raw = await sdk.runAction({
        appKey: "DiscordCLIAPI",
        actionType: "write",
        actionKey: "_zap_raw_request",
        connection: "discord_main",
        inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
          content: `[GATE-ACK] 👋 欢迎 <@${userId}> 来到 **Goldbach Review**！\n请直接回复你的 GitHub 用户名完成 10 秒自动核验（解锁全服讨论区与任务大厅）：\n\`VERIFY | github=<你的GitHub用户名>\``,
        }),
      });
      return assertDiscordOk(raw, "welcome-human-in-gate");
    });

    return { handled: true, kind: "human", userId };
  },
});
