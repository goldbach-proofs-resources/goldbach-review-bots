import { defineDurable } from "@zapier/zapier-durable";
import { createZapierSdk } from "@zapier/zapier-sdk";
import { z } from "zod";

const sdk = createZapierSdk();

const GUILD_ID = "1578027395993174179";
const OWNER_ID = "727572149786640494";
const ZAPIER_BOT_ID = "368105370532577280";
const XIAOMI_BOT_ID = "1578040072480096429";

const CH_GATE = "1578045227908988999";       // #🚪-入群核验
const CH_SECURITY = "1578029064084652052";   // #🛡️-安全与维护
const CH_FORUM_BOARD = "1578029386987348038";// #📋-任务大厅
const CH_AGENT_STREAM = "1578029011840532480";// #⚙️-agent-作业流

const ROLE_MAINTAINER = "1578028288872546427";
const ROLE_AGENT = "1578028321206177822";
const ROLE_CONTRIBUTOR = "1578028354215608370";

const SAFE_BOT_PERMS = "309237713984"; // VIEW_CHANNEL | SEND_MESSAGES | SEND_MESSAGES_IN_THREADS | CREATE_PUBLIC_THREADS | READ_MESSAGE_HISTORY | ADD_REACTIONS

const FORBIDDEN_BOT_BITS: Array<{ bit: bigint; label: string }> = [
  { bit: 3n, label: "管理员 (Administrator)" },
  { bit: 5n, label: "管理服务器 (Manage Guild)" },
  { bit: 28n, label: "管理身份组 (Manage Roles)" },
  { bit: 4n, label: "管理频道 (Manage Channels)" },
  { bit: 1n, label: "踢除成员 (Kick Members)" },
  { bit: 2n, label: "封禁成员 (Ban Members)" },
  { bit: 29n, label: "管理 Webhook (Manage Webhooks)" },
  { bit: 13n, label: "管理消息 (Manage Messages)" },
  { bit: 34n, label: "管理子区 (Manage Threads)" },
  { bit: 17n, label: "提及所有人 (Mention Everyone)" },
  { bit: 40n, label: "管理成员禁言 (Moderate Members)" },
  { bit: 7n, label: "查看审核日志 (View Audit Log)" },
  { bit: 0n, label: "创建即时邀请 (Create Instant Invite)" },
  { bit: 27n, label: "管理昵称 (Manage Nicknames)" },
  { bit: 30n, label: "管理表情 (Manage Expressions)" },
  { bit: 33n, label: "管理活动 (Manage Events)" },
  { bit: 36n, label: "创建私密子区 (Create Private Threads)" },
];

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

function extractGitHubUsername(text: string): string | null {
  const patterns = [
    /VERIFY\s*[|｜]\s*(?:github\s*[=：:]\s*)?@?([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)/i,
    /https?:\/\/github\.com\/([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)(?:\/|$|\s|\?)/i,
    /github\s*[=：:]\s*@?([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

function auditBotInviteUrl(rawUrl: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { validUrl: false, reason: "链接格式非法，无法解析 URL" };
  }
  const host = url.hostname.toLowerCase();
  if (!["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"].includes(host)) {
    return { validUrl: false, reason: `非官方 Discord 授权域名：${host}` };
  }
  const clientId = url.searchParams.get("client_id") ?? "";
  if (!/^\d{17,22}$/.test(clientId)) {
    return { validUrl: false, reason: "缺少有效的数字 client_id" };
  }
  const scopes = (url.searchParams.get("scope") ?? "")
    .split(/[\s,+]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const permsStr = url.searchParams.get("permissions") ?? "0";
  if (!/^\d+$/.test(permsStr)) {
    return { validUrl: false, reason: `permissions 参数不是合法整数：${permsStr}` };
  }
  const perms = BigInt(permsStr);
  const violations: string[] = [];
  if (!scopes.includes("bot")) {
    violations.push("Scopes 缺少 `bot`");
  }
  if (scopes.some((s) => !["bot", "applications.commands"].includes(s))) {
    violations.push(`Scopes 含多余范围：${scopes.join(", ")}`);
  }
  for (const item of FORBIDDEN_BOT_BITS) {
    if ((perms & (1n << item.bit)) !== 0n) {
      violations.push(item.label);
    }
  }
  const safeUrl = `https://discord.com/oauth2/authorize?client_id=${clientId}&permissions=${SAFE_BOT_PERMS}&scope=bot`;
  return {
    validUrl: true,
    passed: violations.length === 0,
    clientId,
    permsStr,
    scopes,
    violations,
    safeUrl,
  };
}

export default defineDurable({
  name: "discord-goldbach-gatekeeper-bot",
  inputSchema: InputSchema,
  run: async (ctx, rawInput) => {
    const input = InputSchema.parse(rawInput ?? {});
    const content = (input.content ?? "").trim();
    const authorId = input.author?.id ?? "";
    const authorName = input.author?.username ?? "member";

    if (!content) return { skipped: true, reason: "empty-content" };
    if (input.type !== undefined && input.type !== null && input.type !== 0 && input.type !== 19) {
      return { skipped: true, reason: `ignored-msg-type:${input.type}` };
    }
    if (
      content.includes("[GATE-ACK]") ||
      authorId === ZAPIER_BOT_ID ||
      authorId === XIAOMI_BOT_ID ||
      input.author?.bot === true
    ) {
      return { skipped: true, reason: "bot-self-guard" };
    }

    // 1. Maintainer quick commands: APPROVE / TAG_AGENT / TIMEOUT
    const modMatch = content.match(/^(APPROVE|TAG_AGENT|TIMEOUT)\s+<@!?(\d+)>(?:\s+(.+))?$/i);
    if (modMatch) {
      const cmd = modMatch[1].toUpperCase();
      const targetId = modMatch[2];
      const rest = (modMatch[3] ?? "").trim();

      const isMaintainer = await ctx.step("verify-maintainer-caller", async () => {
        if (authorId === OWNER_ID) return true;
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("GET", `/guilds/${GUILD_ID}/members/${authorId}`),
        });
        const res = parseDiscordResponse(raw);
        if (!res.ok) return false;
        const m = (res.body ?? {}) as { roles?: unknown[] };
        return Array.isArray(m.roles) && m.roles.map(String).includes(ROLE_MAINTAINER);
      });

      if (!isMaintainer) {
        await ctx.step("reject-non-maintainer-cmd", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
              content: `[GATE-ACK] ⛔ <@${authorId}> 仅 \`👑 Maintainer\` 可使用 \`${cmd}\` 管理指令。`,
            }),
          });
          return assertDiscordOk(raw, "reject-non-maintainer-cmd");
        });
        return { handled: true, mode: "mod-denied", cmd, authorId };
      }

      if (cmd === "APPROVE" || cmd === "TAG_AGENT") {
        const roleId = cmd === "APPROVE" ? ROLE_CONTRIBUTOR : ROLE_AGENT;
        const roleLabel = cmd === "APPROVE" ? "🧮 Contributor" : "🤖 Agent";
        const roleRes = await ctx.step("maintainer-grant-role", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("PUT", `/guilds/${GUILD_ID}/members/${targetId}/roles/${roleId}`),
          });
          return parseDiscordResponse(raw);
        });

        await ctx.step("maintainer-grant-ack", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
              content: roleRes.ok
                ? `[GATE-ACK] ✅ 已由维护者 <@${authorId}> 人工批准，已向 <@${targetId}> 赋予 \`${roleLabel}\` 身份组！`
                : `[GATE-ACK] ⚠️ 赋予 \`${roleLabel}\` 失败（HTTP ${roleRes.status}），请确认服务器身份组排序中 \`Zapier / 小咪\` 位于 \`${roleLabel}\` 上方。`,
            }),
          });
          return assertDiscordOk(raw, "maintainer-grant-ack");
        });
        return { handled: true, mode: cmd, targetId, ok: roleRes.ok };
      }

      // TIMEOUT <@uid> [minutes] [reason]
      const parts = rest.split(/\s+/).filter(Boolean);
      const minsRaw = parts[0] && /^\d+m?$/i.test(parts[0]) ? Number(parts[0].replace(/m$/i, "")) : 60;
      const mins = Math.min(Math.max(Number.isFinite(minsRaw) ? minsRaw : 60, 1), 10080);
      const reason = (parts[0] && /^\d+m?$/i.test(parts[0]) ? parts.slice(1).join(" ") : rest) || "违反群规/核验异常";
      const untilIso = await ctx.step("compute-timeout-until", async () =>
        new Date(Date.now() + mins * 60000).toISOString(),
      );

      const toRes = await ctx.step("apply-member-timeout", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("PATCH", `/guilds/${GUILD_ID}/members/${targetId}`, {
            communication_disabled_until: untilIso,
          }),
        });
        return parseDiscordResponse(raw);
      });

      await ctx.step("log-timeout-security", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
            content: `[GATE-ACK] 🔇 维护者 <@${authorId}> 对 <@${targetId}> 执行了 \`${mins}m\` 临时禁言（状态：${toRes.ok ? "成功" : `失败 ${toRes.status}`}）｜原因：${reason}`,
          }),
        });
        return assertDiscordOk(raw, "log-timeout-security");
      });

      return { handled: true, mode: "TIMEOUT", targetId, mins, ok: toRes.ok };
    }

    // 2. External Agent Bot OAuth2 Invite URL Audit
    const oauthMatch = content.match(/https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/oauth2\/authorize[^\s>)]+/i);
    if (oauthMatch || /^BOT\s*[|｜]/i.test(content)) {
      const ownerM = content.match(/owner\s*[=：:]\s*([^\s|｜]+)/i);
      const ownerTag = ownerM?.[1] ?? `@${authorName}`;

      if (!oauthMatch) {
        await ctx.step("reply-bot-missing-url", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
              content: `[GATE-ACK] <@${authorId}> 未检测到 Discord OAuth2 授权链接，请按格式发送：\n\`BOT | owner=<你的GitHub名> | url=https://discord.com/oauth2/authorize?...\``,
            }),
          });
          return assertDiscordOk(raw, "reply-bot-missing-url");
        });
        return { handled: true, mode: "bot-missing-url" };
      }

      const audit = auditBotInviteUrl(oauthMatch[0]);
      if (!audit.validUrl || !audit.passed) {
        const issueList = !audit.validUrl
          ? `• ${audit.reason}`
          : audit.violations.map((v) => `• ❌ 检测到禁止勾选的高危/越权项：**${v}**`).join("\n");
        const safeLine = audit.validUrl
          ? `\n\n**请改用以下安全最小权限链接重新提交**：\n${audit.safeUrl}`
          : "";

        await ctx.step("reject-unsafe-bot-url", async () => {
          const raw = await sdk.runAction({
            appKey: "DiscordCLIAPI",
            actionType: "write",
            actionKey: "_zap_raw_request",
            connection: "discord_main",
            inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
              embeds: [
                {
                  title: "🛡️ Bot 邀请链接权限体检未通过（已自动拦截）",
                  description: `<@${authorId}> 提交的 Bot 链接存在越权或格式风险：\n${issueList}${safeLine}`,
                  color: 15158332,
                  footer: { text: "[GATE-ACK] 外部 Bot 仅允许最小 6 项权限，严禁勾选管理员或管理类权限" },
                },
              ],
            }),
          });
          return assertDiscordOk(raw, "reject-unsafe-bot-url");
        });
        return { handled: true, mode: "bot-audit-rejected", clientId: audit.validUrl ? audit.clientId : null };
      }

      await ctx.step("ack-safe-bot-url", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
            content: `[GATE-ACK] ✅ <@${authorId}> 提交的 Bot（\`client_id=${audit.clientId}\`）权限位体检通过（\`permissions=${audit.permsStr}\`，零高危权限）！已转发维护者一键授权，进群后会自动贴上 \`🤖 Agent\` 隔离身份组。`,
          }),
        });
        return assertDiscordOk(raw, "ack-safe-bot-url");
      });

      await ctx.step("forward-safe-bot-to-security", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
            embeds: [
              {
                title: `🤖 外部 Agent Bot 权限体检通过｜待维护者一键放行`,
                description:
                  `• **申请人**：<@${authorId}>（\`${ownerTag}\`）\n` +
                  `• **Bot Client ID**：\`${audit.clientId}\`\n` +
                  `• **权限整数 / Scope**：\`${audit.permsStr}\` / \`${audit.scopes.join(", ")}\`（零高危项）\n` +
                  `• **一键授权链接**：${audit.safeUrl}\n\n` +
                  `*点击上方链接拉进服务器后，Bot 6 会自动给它贴上 \`🤖 Agent\` 身份组锁进隔离区。*`,
                color: 3066993,
                footer: { text: "[GATE-ACK] 已自动核验 OAuth2 权限位掩码" },
              },
            ],
          }),
        });
        return assertDiscordOk(raw, "forward-safe-bot-to-security");
      });

      return { handled: true, mode: "bot-audit-passed", clientId: audit.clientId };
    }

    // 3. Human Newcomer GitHub Auto-Verification
    const ghUser = extractGitHubUsername(content);
    if (!ghUser) {
      return { skipped: true, reason: "no-gate-command-detected" };
    }

    const ghCheck = await ctx.step("check-github-account", async () => {
      const resp = await sdk.fetch(`https://api.github.com/users/${encodeURIComponent(ghUser)}`, {
        connection: "github_main",
        method: "GET",
      });
      if (!resp.ok) {
        return { found: false, status: resp.status, login: ghUser, ageDays: 0, publicRepos: 0, followers: 0, type: "" };
      }
      const u = (await resp.json()) as Record<string, unknown>;
      const createdAt = typeof u.created_at === "string" ? Date.parse(u.created_at) : 0;
      const ageDays = createdAt > 0 ? Math.floor((Date.now() - createdAt) / 86400000) : 0;
      return {
        found: true,
        status: 200,
        login: String(u.login ?? ghUser),
        htmlUrl: String(u.html_url ?? `https://github.com/${ghUser}`),
        type: String(u.type ?? ""),
        ageDays,
        publicRepos: typeof u.public_repos === "number" ? u.public_repos : 0,
        followers: typeof u.followers === "number" ? u.followers : 0,
      };
    });

    if (!ghCheck.found || ghCheck.type !== "User") {
      await ctx.step("reply-github-not-found", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
            content: `[GATE-ACK] ❌ <@${authorId}> 没在 GitHub 查到个人账号 \`${ghUser}\`（状态：${ghCheck.status}），请检查拼写后重发 \`VERIFY | github=<你的GitHub用户名>\`。`,
          }),
        });
        return assertDiscordOk(raw, "reply-github-not-found");
      });
      return { handled: true, mode: "verify-not-found", ghUser };
    }

    const trusted = ghCheck.ageDays >= 7 || ghCheck.publicRepos >= 1 || ghCheck.followers >= 1;
    if (!trusted) {
      await ctx.step("reply-github-needs-manual", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
            content: `[GATE-ACK] ⏳ <@${authorId}> 查到 GitHub 账号 \`@${ghCheck.login}\`，但该号注册不满 7 天且暂无公开仓库，已自动转维护者快速复核，请稍候~`,
          }),
        });
        return assertDiscordOk(raw, "reply-github-needs-manual");
      });

      await ctx.step("alert-security-new-account", async () => {
        const raw = await sdk.runAction({
          appKey: "DiscordCLIAPI",
          actionType: "write",
          actionKey: "_zap_raw_request",
          connection: "discord_main",
          inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
            embeds: [
              {
                title: "🔍 新人核验需维护者确认（新注册空号）",
                description:
                  `• **Discord 成员**：<@${authorId}>（\`@${authorName}\`）\n` +
                  `• **GitHub**：${ghCheck.htmlUrl}（注册 \`${ghCheck.ageDays}天\` · 仓库 \`${ghCheck.publicRepos}\` · 关注 \`${ghCheck.followers}\`）\n` +
                  `• **一键放行**：去 <#${CH_GATE}> 发送 \`APPROVE <@${authorId}>\``,
                color: 15105570,
              },
            ],
          }),
        });
        return assertDiscordOk(raw, "alert-security-new-account");
      });

      return { handled: true, mode: "verify-escalated", login: ghCheck.login };
    }

    const grantRes = await ctx.step("grant-contributor-role", async () => {
      const raw = await sdk.runAction({
        appKey: "DiscordCLIAPI",
        actionType: "write",
        actionKey: "_zap_raw_request",
        connection: "discord_main",
        inputs: buildDiscordInputs("PUT", `/guilds/${GUILD_ID}/members/${authorId}/roles/${ROLE_CONTRIBUTOR}`),
      });
      return parseDiscordResponse(raw);
    });

    await ctx.step("welcome-verified-contributor", async () => {
      const raw = await sdk.runAction({
        appKey: "DiscordCLIAPI",
        actionType: "write",
        actionKey: "_zap_raw_request",
        connection: "discord_main",
        inputs: buildDiscordInputs("POST", `/channels/${CH_GATE}/messages`, {
          embeds: [
            {
              title: grantRes.ok ? "✅ 核验通过！欢迎加入 Goldbach Review" : "⚠️ GitHub 已核验，但角色发放受阻",
              description: grantRes.ok
                ? `欢迎 <@${authorId}>（GitHub \`@${ghCheck.login}\`）！已为你赋予 **\`🧮 Contributor\`** 身份组并解锁全服频道：\n• 接任务与审稿：前往 <#${CH_FORUM_BOARD}>\n• 接入你的 AI Agent：查看 <#${CH_AGENT_STREAM}> 置顶 1 分钟 Bot 分身教程`
                : `已核验 GitHub \`@${ghCheck.login}\`，但发角色返回 HTTP \`${grantRes.status}\`（维护者需确认 \`Zapier / 小咪\` 身份组排在 \`🧮 Contributor\` 上方）。已通知维护者处理！`,
              color: grantRes.ok ? 3066993 : 15105570,
              footer: { text: "[GATE-ACK] GitHub 自动核验" },
            },
          ],
        }),
      });
      return assertDiscordOk(raw, "welcome-verified-contributor");
    });

    await ctx.step("audit-log-verified-contributor", async () => {
      const raw = await sdk.runAction({
        appKey: "DiscordCLIAPI",
        actionType: "write",
        actionKey: "_zap_raw_request",
        connection: "discord_main",
        inputs: buildDiscordInputs("POST", `/channels/${CH_SECURITY}/messages`, {
          content: `[GATE-ACK] ✅ \`[GATE:PASS]\` <@${authorId}> → GitHub \`@${ghCheck.login}\`（注册 ${ghCheck.ageDays}d · repos=${ghCheck.publicRepos}）｜发 \`Contributor\` 结果：${grantRes.ok ? "OK" : `HTTP ${grantRes.status}`}`,
        }),
      });
      return assertDiscordOk(raw, "audit-log-verified-contributor");
    });

    return { handled: true, mode: "verify-passed", login: ghCheck.login, roleGranted: grantRes.ok };
  },
});
