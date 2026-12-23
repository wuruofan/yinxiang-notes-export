# 开发进度追踪

**最后更新：** 2026-12-23

## 当前状态

核心功能已完成：全量同步（含回收站过滤与 expunged 快照清理）、Markdown / ENEX 双格式导出、导出记录与前端界面重构。仓库已重置为全新历史并整理为可公开（MIT），旧设计文档归档到 `docs/archive/`；本地服务安全边界已收紧（仅本机访问、不回传明文 Token）；依赖漏洞已清零（archiver 8 / node-html-parser 9 + overrides）。

## 已完成

### 后端
- [x] Evernote 全量同步：按 `chunkHighUSN` 翻页至 `updateCount`，过滤 `deleted` 回收站笔记；全量快照下已彻底删除（expunged）的笔记与笔记本由 `replaceActiveNotes` / `replaceActiveNotebooks` 停用
- [x] SQLite 存储（`storage.service.js`）：全量同步事务内停用旧记录再写入活跃笔记本 / 笔记
- [x] 本地缓存（`cache.service.js`）：ENML 与资源、`resources.json` 元数据
- [x] 导出任务（`export.controller.js`）：逐笔记本 / 逐笔记回退 API，单任务同时产出 ENEX 与 Markdown
- [x] Markdown 转换（`converter.js`）：待办、内部链接（GUID → 相对链接）、附件、`standard` / `obsidian` 两种链接风格
- [x] Markdown 导出（`markdown-exporter.js`）：按笔记本分目录、`assets/`、frontmatter、重名去重、保留原始扩展名
- [x] ENEX 导出（`enex-exporter.js`）：通过官方 ENEX DTD 校验，UTC 时间戳
- [x] 接口：`GET /api/sync/cached`、`GET /api/export/tasks`、`DELETE /api/export/task/:taskId`
- [x] 测试隔离：`CONFIG_PATH` / `STORAGE_DB_PATH` / `PORT` 环境变量
- [x] 本地安全边界：默认仅监听 `127.0.0.1`，拒绝非本机 Host 与外部 Origin CORS；`GET /api/auth/config` 不回传明文 Token，前端不保存 Token，未传凭证时服务端回退 `config.json`
- [x] 依赖漏洞清零：`archiver` 8（ESM / `ZipArchive` 类）+ `node-html-parser` 9，并用 `overrides` 统一传递依赖（css-select 7 / css-what 8.1 / domutils 4.1 / readdir-glob 4 / minimatch 11），`npm audit` 0；Node 要求提升至 20+

### 前端
- [x] 重写 `index.html` / `style.css` / `export.module.js`：双卡片导出布局、按 stack 分组、搜索、半选状态、底部固定操作栏
- [x] 启动优先读取本地缓存（`/api/sync/cached`），「重新同步」带二次确认
- [x] 「导出记录」Tab：历史任务重下载 / 删除，任务名显示为可读时间
- [x] 右下角统一提示（普通提示 + 进度卡片堆叠）、左下角运行日志面板优化
- [x] favicon、页脚 GitHub 仓库链接、常见问题与导出说明改为无序列表

### 验证
- [x] `npm run verify:p0`（6 项）
- [x] `npm run verify:sync`（6 项，含 expunged 快照清理）
- [x] `npm run verify:markdown`（4 项）
- [x] `npm run verify:e2e`（12 项，真实 Express + mock SDK + DTD 校验 + 安全边界）
- [x] 真实账号验证：全量 3849 条 = 活跃 3585 + 回收站 264
- [x] 前端回归（无头浏览器 6 项）：无前端 Token 时可加载缓存 / 导出记录 / 设置页不回显 Token

## 待办（P1，待决定）

- [ ] 标签同步与导出（`SyncChunkFilter.includeTags` + ENEX `<tag>` + frontmatter `tags`）
- [ ] `note-attributes`（如 `sourceURL`）是否写入 frontmatter
- [ ] 将导出产物实际导入目标笔记软件做人工验证（ima 对 `assets/` 相对路径的支持）
- [ ] 重新生成 Developer Token（历史聊天记录中出现过旧 Token）

## 已知限制

- 加密内容（`en-crypt`）不导出，输出占位说明
- 复杂表格格式可能不完美
- 导出速度受印象笔记 API 限流约束
