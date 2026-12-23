# 改动记录

## 2026-04-14

### 印象笔记导出架构优化 Phase 1 实现

**改动内容：**
- **SQLite 存储层**：新增 `storage.service.js`，支持 WAL 模式并发读写、单例连接
- **ENEX 导出格式**：新增 `enex-exporter.js`，生成符合 Evernote ENEX DTD 的 XML 文件
- **文件缓存管理**：新增 `cache.service.js`，GUID 前缀分片存储、MD5 hash 校验
- **Feature Flags**：渐进迁移开关（useSqliteStorage、useEnexExport、useCache、useYarleConversion）
- **API 端点扩展**：新增 `/api/export/start`、`/api/export/download/:taskId`、`/api/export/resume/:taskId` 等
- **同步数据持久化**：sync.controller.js 支持写入 SQLite，返回 cachedCount 统计
- **服务器初始化**：server/index.js 根据 feature flag 初始化 StorageService

**涉及文件：**
- `server/services/storage.service.js` (新增)
- `server/services/enex-exporter.js` (新增)
- `server/services/cache.service.js` (新增)
- `server/config/app.config.js` (添加 features 配置)
- `server/controllers/sync.controller.js` (SQLite 写入)
- `server/controllers/export.controller.js` (新导出流程)
- `server/routes/export.js` (新 API 端点)
- `server/index.js` (Storage 初始化)
- `package.json` (better-sqlite3 依赖)
- `.gitignore` (cache/ 目录)

**说明：**
- Feature flags 默认关闭，保持完全回退能力
- Phase 2 将实现 Yarle Markdown 转换

---

## 2026-04-13

### 修复依赖安全漏洞

**改动内容：**
- **更新 lodash**: 4.17.21 → 4.18.1 (修复 CVE-2025-13465 原型污染漏洞)
- **更新 node-html-markdown**: 1.3.0 → 2.0.0 (更新依赖)
- **更新 css-select**: 1.20.4 → 7.0.0 (修复安全漏洞)
- **更新 sanitize-filename**: 1.6.3 → 1.6.4
- **express**: 自动更新到 4.22.1

**涉及文件：**
- `package.json`
- `package-lock.json`

**说明：**
- 已修复 5 个直接依赖漏洞
- 剩余 18 个漏洞为传递依赖导致（如 archiver-utils → lodash 4.17.21），需要上游包更新

---

## 2026-04-12

### 优化导出界面布局和选中状态逻辑

**改动内容：**
- **精简选中状态显示**：移除右侧标题计数 (`noteCount`) 和副标题选中数，只保留笔记本名
- **标题布局优化**：右侧标题改为 flex 布局，`选择笔记 | 笔记本名` 垂直居中对齐
- **左侧按钮移标题行**：`📓 加载` 和 `全选` 按钮移到标题行右侧
- **按钮颜色调整**：加载按钮（绿色）、全选按钮（蓝色）、取消全选（红色）
- **列表高度统一**：左右两侧列表都设置为 320px
- **时间戳靠右对齐**：修复 flex 布局，`margin-left: auto` 推至最右侧
- **勾选逻辑优化**：只在当前查看的笔记本被修改时才渲染右侧列表，避免无效渲染
- **刷新状态重置**：刷新笔记本后清空当前选中状态和右侧显示

**涉及文件：**
- `public/index.html` (HTML 结构调整)
- `public/css/layout.css` (新增 flex 布局、按钮样式)
- `public/css/style.css` (时间戳对齐优化)
- `public/js/modules/export.module.js` (勾选逻辑优化、状态重置)

---

## 2026-04-12

### 统一配置文件 config.json

**改动内容：**
- **配置统一**：合并 runtime.json + .env 为单一的 `config.json`
- **新增 port 字段**：端口配置也放入 config.json
- **文件重命名**：runtime.json → config.json，runtime-config.js → config-service.js
- **删除 .env**：移除 dotenv 依赖，简化配置结构
- **更新文档**：README.md、帮助页面、.gitignore

**配置结构：**
```json
{
  "token": "",
  "noteStoreUrl": "",
  "port": 3000
}
```

**涉及文件：**
- `config.json` (原 runtime.json)
- `config.json.example` (原 runtime.json.example)
- `server/config/config-service.js` (原 runtime-config.js)
- `server/index.js` (移除 dotenv)
- `server/utils/auth-helper.js` (引用更新)
- `server/controllers/auth.controller.js` (引用更新)
- `.gitignore` (更新忽略规则)
- `README.md` (文档更新)
- `public/index.html` (帮助页面更新)
- 删除 `.env`, `.env.example`

---

## 2026-04-11

### 运行时配置热更新（无需重启服务器）

**改动内容：**
- **新增 runtime.json 配置文件**：WebUI 配置直接写入 `server/config/runtime.json`，无需修改 .env 或重启服务器
- **新增 runtime-config.js 服务**：管理运行时配置，支持内存缓存 + 文件持久化
- **认证优先级调整**：请求头 > 请求体 > runtime.json > 环境变量
- **验证自动保存**：Token 验证成功后自动保存到 runtime.json
- **新增 API**：`POST /api/auth/config` 用于直接更新配置

**涉及文件：**
- `server/config/runtime.json` (新增)
- `server/config/runtime-config.js` (新增)
- `server/utils/auth-helper.js` (引入 runtime config)
- `server/controllers/auth.controller.js` (verify 保存配置)
- `server/routes/auth.js` (新增 POST /api/auth/config)
- `public/js/modules/api.module.js` (新增 updateConfig 方法)

---

### 导出错误提示和按钮功能修复

**改动内容：**
- **后端错误处理**：当获取笔记全部失败时，显示具体错误信息（如"认证已过期"）而非静默失败
- **前端错误显示**：`pollExportProgress` 显示具体错误信息而非通用"导出失败"
- **按钮功能修正**："导出整个笔记本"改为"导出全部笔记本"，功能改为导出所有笔记本（符合设计文档 9.1节）
- **按钮启用逻辑**："导出全部笔记本"只需有笔记本列表即可启用，不需要选中笔记本
- **按钮颜色调整**："导出选中"改为 `btn-primary`（蓝色）更突出，"导出全部笔记本"改为 `btn-secondary`
- **二次确认弹窗**："导出全部笔记本"添加确认弹窗，显示笔记本数和笔记数，提示可能触发限流
- 移除遗留的 `selectedNotebooks` 状态引用
- 删除废弃的 `updateExportModeHint` 函数

**涉及文件：**
- `server/controllers/export.controller.js`
- `public/js/modules/export.module.js`
- `public/index.html`

---

## 2026-04-10

### 同步 API + 选中逻辑重构（第二期）

**改动内容：**

- **后端同步 API**：新增 `POST /api/sync/metadata` 接口，使用 Evernote `getFilteredSyncChunk` 一次性获取全部笔记本和笔记元数据
- **状态简化**：移除 `noteSelectionCache`、`noteTotalCache`、`selectedNotebooks` 等独立状态，统一为 `notesByNotebook[guid].selectedGuids` 单一数据源
- **Toast 和 Dialog UI**：新增 `showToast` 和 `showDialog` 方法，支持右上角 Toast 提示和 Promise-based 模态对话框
- **断点续传**：导出进度保存到 localStorage，支持跨会话恢复，超过 12 小时显示警告
- **限流处理**：API 限流时显示倒计时对话框，支持保存进度离开或放弃导出
- **清理**：移除废弃函数（getNoteSelectionCache、loadNotesForNotebook 等 322 行代码）

**涉及文件：**

- `server/services/evernote.js` (新增 getSyncChunk、getAllSyncData)
- `server/controllers/sync.controller.js` (新增)
- `server/routes/sync.js` (新增)
- `public/js/modules/api.module.js` (新增 sync.getMetadata)
- `public/js/modules/state.module.js` (状态结构更新)
- `public/js/modules/ui.module.js` (新增 showToast、showDialog)
- `public/js/modules/export.module.js` (核心重构，新增 localStorage 持久化)
- `public/css/style.css` (新增 Toast、Dialog 样式)

---

## 2026-04-05

### 笔记本选择逻辑重构（第一期）

**改动内容：**

- 新增 `noteSelectionCache` 数据结构，按笔记本独立存储笔记勾选状态
- 修复：左侧勾选 checkbox 后自动加载对应笔记本笔记到右侧
- 修复：左侧减号➖点击在"全选"和"取消全选"之间切换
- 优化：右侧全选 checkbox 只在有搜索过滤时显示
- 修复：移除 `updateUI()` 中错误调用 `loadNotesForNotebooks()` 覆盖右侧的问题
- 修复：导出功能 `handleExport()` 适配新的 `noteSelectionCache` 结构
- 修复：顶部"选择笔记"改为显示"当前笔记本名称 (已选择 X 篇)"
- 界面优化：左侧笔记本后显示已选中笔记数量

**涉及文件：**

- `public/js/modules/export.module.js`
- `public/css/layout.css`
- `public/index.html`

---

## 2026-01-23

### 基本功能完善

**改动内容：**

- 移除自动加载逻辑，改为按钮手动触发（避免 API 限流）
- 添加加载失败错误提示和友好的限流提示
- 恢复标签加载失败时按钮状态以便重试
- "查找空标签"功能添加确认对话框

**涉及文件：**

- `public/js/app.js`
- `public/js/modules/export.module.js`
- `public/js/modules/organize.module.js`
- `public/index.html`
- `public/css/style.css`
