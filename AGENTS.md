# 印象笔记逃跑计划（AGENTS.md）

面向 AI 编码助手的项目说明。改动前先读本文件与 `PROGRESS.md`。

## 项目概述

本地运行的 **印象笔记（Yinxiang / Evernote 中国区）导出 Web 工具**。核心差异是提供**可视化选择界面**：在浏览器中按笔记本浏览、搜索并勾选，只导出指定的笔记。

- **技术栈**：Node.js + Express + better-sqlite3；前端为原生 HTML / CSS / JS（无框架、无构建步骤）
- **认证**：印象笔记 Developer Token + NoteStore URL，保存在根目录 `config.json`（已忽略，含真实凭证）
- **输入**：印象笔记 Web API（`evernote` SDK，`china: true`）
- **输出**：每个导出任务同时产出 **Markdown**（核心产物，标准相对链接 / Obsidian 双链两种风格）与 **ENEX**（符合官方 DTD），打包为 ZIP 供下载
- **仓库**：`github.com/wuruofan/yinxiang-notes-export`（公开仓库，MIT 协议）
- **定位**：仅面向本机使用的工具，README 明确提示「请勿公开部署」

## 常用命令

```bash
npm start                # 启动服务（默认 http://localhost:3000）
npm run dev              # nodemon 开发模式

npm run verify:p0        # 存储 / 缓存 / 时间戳等关键修复回归
npm run verify:sync      # 同步逻辑（含回收站过滤与 expunged 快照清理）
npm run verify:markdown  # Markdown 转换与导出
npm run verify:e2e       # 端到端：真实 Express 子进程 + mock SDK + ENEX DTD 校验
```

提交前必须跑通四套 `verify:*`（当前基线：6 / 6 / 4 / 12 项）。项目没有单元测试框架，新增行为优先补到对应验证脚本。

## 目录导览

```
server/
├── index.js                  # Express 入口，注册静态资源与路由
├── config/
│   ├── app.config.js         # API 限流、队列、Feature Flags
│   └── config-service.js     # 配置读写（config.json，支持 CONFIG_PATH）
├── controllers/              # auth / sync / notebook / export / tag
├── routes/                   # 与 controllers 对应
├── middleware/               # 认证（requireAuth）、错误处理、限流
├── services/
│   ├── evernote.js           # SDK 封装、getAllSyncData 全量同步（过滤 deleted）
│   ├── converter.js          # ENML → Markdown（en-todo / en-media / 内部链接 / 链接风格）
│   ├── markdown-exporter.js  # Markdown 导出：目录结构、assets、frontmatter、重名去重
│   ├── enex-exporter.js      # ENEX 导出：DTD、UTC 时间戳、base64 资源
│   ├── cache.service.js      # ENML / 资源落盘缓存与 resources.json
│   ├── storage.service.js    # SQLite（notebooks / notes / export_tasks / ...）
│   ├── downloader.js / queue.service.js / export-tracker.js
└── utils/                    # auth-helper / logger / response

public/
├── index.html                # 单页三 Tab：导出 / 导出记录 / 设置
├── css/style.css             # 全部样式（无其他 CSS 文件）
├── favicon.svg               # 站点图标（也作为项目 icon 展示在 README）
└── js/
    ├── app.js                # 初始化入口
    ├── utils/                # helpers.js / dom.js
    └── modules/              # state / api / export / convert / settings / ui

scripts/                      # 验证脚本与 fixtures（真实 ENEX/ENML DTD、mock SDK、夹具）
docs/
├── screenshots/              # README 界面预览（当前由演示数据生成，非真实笔记）
├── assets/                   # 设计素材（如 favicon.miora 画布源文件）
└── archive/                  # 2026-04 旧实现设计文档归档，已过期，勿作为当前实现依据
```

## 关键约定与不变量

1. **凭证安全**：`config.json`、`cache/`、`.workbuddy/` 已加入 `.gitignore`。不要把真实 Token / NoteStore URL / 真实笔记标题写入代码、测试、文档或截图。测试与脚本必须通过 `CONFIG_PATH`、`STORAGE_DB_PATH`、`PORT` 环境变量隔离，不要读写真实配置或真实数据库。
2. **同步语义**：`getFilteredSyncChunk` 按 `chunkHighUSN` 翻页至 `updateCount`，不允许固定循环上限截断；带 `deleted` 时间戳的回收站笔记必须过滤。每次同步都是 USN 0 全量快照，已彻底删除（expunged）的笔记与笔记本不会出现在结果中，写入 SQLite 时必须分别通过 `storageService.replaceActiveNotebooks` / `replaceActiveNotes` 在一个事务内停用旧记录后写入活跃数据（不单独拉取 `expunged` 列表）。
3. **ENEX 规范**：只输出 DTD 允许的元素（无 `<guid>` / `<hash>` / `<attributes>` 等），时间戳用 UTC `YYYYMMDDTHHMMSSZ`，资源元数据放 `<resource-attributes><file-name>`，宽高为 0 时不输出。
4. **导出产物**：目录为 `cache/exports/{taskId}/markdown/{笔记本}/{标题}.md` 与 `cache/exports/{taskId}/enex/`；资源放各笔记本的 `assets/`；重名笔记加 ` (2)`，重名资源加 8 位 hash 前缀，保留原始附件扩展名。
5. **API 兼容**：`startExport` 对 SQLite 中缺失的笔记本/笔记逐项回退 API；缓存命中需 ENML 与资源同时存在。旧接口（`/api/export/note/:guid` 等）保留但前端只走 `/api/export/start`。
6. **鉴权与安全边界**：除 `/api/auth/*`、`/api/health` 外，接口通过 `X-Evernote-Token` / `X-Evernote-NoteStore-URL` 请求头（或 query 参数）校验，未传时回退到服务端 `config.json`。默认只监听 `127.0.0.1`，拒绝非本机 Host 与外部 Origin 的 CORS 请求；`GET /api/auth/config` 绝不回传明文 Token，前端不保存 Token（不写 localStorage、不拼到 URL），凭证只在服务端使用。`HOST` / `ALLOW_REMOTE=1` 仅用于用户显式远程场景，不作为默认放宽依据。
7. **前端**：原生 JS 模块挂在全局对象上（`StateManager`、`UIModule`、`API`、`ExportModule` 等），按 `index.html` 中的 `<script>` 顺序加载；列表用事件委托，渲染时保留滚动位置；普通提示与进度卡片统一堆叠在右下角 `#toastContainer`。
8. **图标/素材**：站点图标唯一来源是 `public/favicon.svg`，顶栏 `brand-mark` 使用同一图形；设计画布文件放 `docs/assets/`，README 直接引用 `public/favicon.svg` 展示，界面截图放 `docs/screenshots/`。

## 开发进度追踪

每次提交前检查 `PROGRESS.md`：
- 完成任务项 → 标记完成
- 发现问题 → 记录到待办
- 阶段切换 → 更新当前状态

跨设备恢复：阅读 `PROGRESS.md` + `README.md` + 本文件。
