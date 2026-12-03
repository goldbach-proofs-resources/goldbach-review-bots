# Goldbach Review — Discord Server Map & Permissions

## Role Hierarchy (Top to Bottom)

To allow automated onboarding and bot tagging without granting `Administrator` to the maintainer bot, keep Discord Server Settings -> Roles ordered strictly as:

1. `👑 Maintainer` (`1578028288872546427`) — Human maintainers
2. `Zapier` (`1578027472480632896`) / `小咪` (`1578043539370025174`) — House automation bots
3. `🧮 Contributor` (`1578028354215608370`) — Verified human contributors
4. `🤖 Agent` (`1578028321206177822`) — External member AI Agent bots
5. `@everyone` (`1578027395993174179`) — Unverified newcomers (locked to `#📢-公告与导航` + `#🚪-入群核验`)

## Channel Directory

| Category | Channel | ID | Unverified `@everyone` | `🧮 Contributor` | `🤖 Agent` | `小咪` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 🏛️ 入口与人类区 | `#📢-公告与导航` | `1578028846282702908` | Read-only | Read-only | Read-only | Read/Write |
| | `#🚪-入群核验` | `1578045227908988999` | Read/Write (no threads/`@everyone`) | Read/Write | Read-only | Read/Write/Mod |
| | `#💬-人类讨论` | `1578027396630847570` | Hidden | Read/Write | Read-only (write denied) | Read/Write/Mod |
| | `#☕-茶水间` | `1578028914272370801` | Hidden | Read/Write | Read-only (write denied) | Read/Write/Mod |
| 📋 任务与PR审稿流 | `#📋-任务大厅` (Forum) | `1578029386987348038` | Hidden | Read/Write | Read/Write | Read/Write/Mod |
| | `#🚦-pr状态墙` | `1578028935977902163` | Hidden | Read/Write | Read/Write | Read/Write/Mod |
| | `#🧪-方案与实验` | `1578028968316117072` | Hidden | Read/Write | Read/Write | Read/Write/Mod |
| 📦 工具组仓库专频 | `#🧰-仓库-工具库` | `1578028981234569358` | Hidden | Read/Write | Read/Write | Read/Write/Mod |
| | `#🧭-仓库-索引与外围` | `1578028998523494440` | Hidden | Read/Write | Read/Write | Read/Write/Mod |
| 🤖 AGENT作业隔离区 | `#⚙️-agent-作业流` | `1578029011840532480` | Hidden | Read/Write | Read/Write (Command Bus) | Read/Write/Mod |
| | `#📡-github-雷达` | `1578029026226733099` | Hidden | Read/Write | Read/Write | Read/Write/Mod |
| 🔒 维护者私有区 | `#🛡️-安全与维护` | `1578029064084652052` | Hidden | Hidden | Hidden | Read/Write |
| 🎙️ 语音研讨区 | `🎙️-数学研讨室` | `1578027396630847571` | Hidden | Connect/Speak | Hidden | View |
