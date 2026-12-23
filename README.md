<p align="center">
  <img src="public/favicon.svg" width="88" height="88" alt="印象笔记逃跑计划图标">
</p>

# 印象笔记逃跑计划

一款**带可视化选择界面**的印象笔记（Yinxiang / Evernote 中国区）导出工具：在浏览器里按笔记本浏览、搜索并勾选，**只导出你指定的笔记**，输出标准 Markdown（可选 Obsidian 双链）与 ENEX，图片和附件自动本地化，可直接导入 Obsidian、Joplin、ima 等笔记软件。

> ⚠️ **建议仅在本机使用，请勿公开部署**到公网或可被他人访问的服务器。本服务会读取并调用你保存在 `config.json` 中的印象笔记 Developer Token，默认只监听 `127.0.0.1` 并拒绝非本机请求；如需远程访问请自行评估风险。

## 界面预览

**导出界面**：左侧按笔记本组浏览并勾选笔记本，右侧勾选具体笔记，底部选择链接格式并导出。

![导出界面](docs/screenshots/export.png)

**导出记录**：每次导出同时生成 Markdown 与 ENEX，可随时重新下载。

![导出记录](docs/screenshots/records.png)

## 功能特点

- **可视化选择界面** — 按笔记本分组浏览、搜索、全选，只导出勾选的笔记，不必整库全量导出
- **同时导出 Markdown 与 ENEX** — 一次导出生成两种产物，在「导出记录」中可按需下载
- **图片与附件本地化** — 自动下载资源到各笔记本目录下的 `assets/`
- **两种链接风格** — 标准 Markdown 相对链接（通用），或 Obsidian 双链语法
- **YAML frontmatter** — 保留 `title` / `notebook` / `created` / `updated` / `source`
- **待办事项转换** — 列表、段落与表格中的清单转为 `- [ ]` / `- [x]`
- **内部笔记链接转换** — `evernote:///` 链接按 GUID 转为导出目录内的相对链接
- **本地缓存** — 同步结果写入 SQLite，ENML 与资源落盘缓存，再次打开或导出无需重复请求 API
- **回收站过滤** — 已移入回收站的笔记不计入笔记数，也不会被导出；已彻底删除的笔记本与笔记在重新同步后自动从列表移除

## 环境要求

- Node.js 20.0.0 或更高版本
- 印象笔记账号

## 快速开始

### 1. 获取 Developer Token

1. 登录印象笔记网页版
2. 访问 [Developer Token 页面](https://app.yinxiang.com/api/DeveloperToken.action)
3. 点击 "Create a developer token" 按钮
4. 复制生成的 **Developer Token** 和 **NoteStore URL**

> 注意：请妥善保管您的 Token，不要泄露给他人。

### 2. 安装依赖

```bash
cd yinxiang-notes-export
npm install
```

### 3. 配置

配置保存在项目根目录的 `config.json` 文件中（已加入 `.gitignore`）。Token 只保存在服务端本地，页面不会回显；保存后在设置页 Token 留空即表示沿用已保存的值。

**方式一：WebUI 配置（推荐）**

启动服务后，打开「设置」Tab，填入 Token 和 NoteStore URL，点击「保存配置」或「验证连接」，验证成功后自动保存。

**方式二：手动编辑**

```bash
cp config.json.example config.json
```

```json
{
  "token": "your_developer_token_here",
  "noteStoreUrl": "https://app.yinxiang.com/shard/s1/notestore",
  "port": 3000
}
```

修改后需重启服务生效。

### 4. 启动服务

```bash
npm start
```

或开发模式（自动重启）：

```bash
npm run dev
```

打开浏览器访问：http://localhost:3000

## 使用说明

1. 在「设置」Tab 配置 Token 并验证连接（如果未配置）
2. 回到「导出」Tab：页面会优先读取本地缓存；需要重新拉取时点击「重新同步」（会二次确认）
3. 左侧选择笔记本（支持按笔记本组分组、搜索、全选），右侧勾选要导出的笔记
4. 在底部选择链接格式（标准 Markdown / Obsidian 双链），点击导出
5. 右下角进度卡片完成后，可直接「下载 Markdown」或「下载 ENEX」
6. 在「导出记录」Tab 可查看历史任务，重新下载 Markdown / ENEX，或删除任务产物

### 导出目录结构

Markdown ZIP 解压后的结构：

```
{taskId}/
└── 笔记本名称/
    ├── 笔记标题.md
    ├── 另一篇笔记.md
    └── assets/                 # 该笔记本的图片与附件
        ├── image1.png
        ├── report.xlsx
        └── document.pdf
```

- 同一笔记本内重名笔记会追加 ` (2)` 等后缀；重名资源会追加内容 hash 前缀。
- Markdown 文件包含 YAML frontmatter：

```markdown
---
title: "笔记标题"
notebook: "笔记本名称"
created: 2024-01-15T10:30:00.000Z
updated: 2024-01-16T15:45:00.000Z
source: yinxiang
---
```

### 链接风格

**标准 Markdown**（默认，兼容 Obsidian / Joplin / ima 等）：

```markdown
![image](./assets/image1.png)
[document.pdf](./assets/document.pdf)
[另一篇笔记](./另一篇笔记.md)
```

**Obsidian 双链**：

```markdown
![[笔记本名称/assets/image1.png]]
[[笔记本名称/assets/document.pdf|document.pdf]]
[[笔记本名称/另一篇笔记|另一篇笔记]]
```

内部笔记链接仅在同一导出任务包含目标笔记时才能解析为链接；目标不在本次导出范围内时降级为纯文本。

## API 接口

除 `/api/auth/*` 与 `/api/health` 外，接口需要通过以下请求头携带认证信息（或使用 `?token=&noteStoreUrl=` 查询参数）：

```
X-Evernote-Token: your_token
X-Evernote-NoteStore-URL: your_notestore_url
```

### 认证接口

| 接口 | 方法 | 描述 |
|------|------|------|
| `/api/auth/verify` | POST | 验证 Token（验证成功自动保存配置；Token 留空时使用已保存配置） |
| `/api/auth/config` | GET | 获取配置状态（不回传明文 Token） |
| `/api/auth/config` | POST | 更新配置（写入 `config.json`；Token 留空时保留原值） |

### 同步接口

| 接口 | 方法 | 描述 |
|------|------|------|
| `/api/sync/cached` | GET | 读取本地 SQLite 缓存中的笔记本与笔记（不访问 API） |
| `/api/sync/metadata` | POST | 从印象笔记全量同步笔记本与笔记，并写入 SQLite |

### 导出接口

| 接口 | 方法 | 描述 |
|------|------|------|
| `/api/export/start` | POST | 启动导出任务（可传 `linkStyle: standard \| obsidian`） |
| `/api/export/tasks` | GET | 列出已完成任务（是否含 Markdown / ENEX） |
| `/api/export/progress/:taskId` | GET | 获取导出任务进度 |
| `/api/export/download/:taskId?format=markdown\|enex` | GET | 下载 Markdown 或 ENEX ZIP |
| `/api/export/task/:taskId` | DELETE | 删除导出任务及产物 |
| `/api/export/resume/:taskId` | POST | 恢复已暂停 / 失败的任务 |
| `/api/export/note/:guid` | POST | 导出单个笔记（旧接口） |
| `/api/export/notebook/:guid` | POST | 导出整个笔记本（旧接口） |
| `/api/export/batch` | POST | 批量导出多个笔记本（旧接口） |

### 其他接口

| 接口 | 方法 | 描述 |
|------|------|------|
| `/api/notebooks` | GET | 获取笔记本列表 |
| `/api/notebooks/:guid/notes` | GET | 获取笔记本下的笔记 |
| `/api/notes/:guid` | GET | 获取笔记内容 |
| `/api/tags` | GET | 获取所有标签（仅 API，界面暂未使用） |
| `/api/tags/delete` | POST | 删除指定标签 |
| `/api/tags/empty` | GET | 查找空标签 |
| `/api/health` | GET | 健康检查 |

## 验证脚本

项目不带单元测试框架，使用可重复运行的验证脚本：

```bash
npm run verify:p0        # 关键修复点回归（存储、缓存、时间戳）
npm run verify:sync      # 同步逻辑（含回收站过滤）
npm run verify:markdown  # Markdown 转换与导出
npm run verify:e2e       # 端到端：真实 Express 子进程 + mock SDK + ENEX DTD 校验
```

`verify:e2e` 会使用临时配置与临时数据库（`CONFIG_PATH` / `STORAGE_DB_PATH`），不会触碰真实账号配置。

## 项目结构

```
config.json             # 本地配置（Token + Port，已忽略）
config.json.example     # 配置示例

server/
├── config/               # 配置管理
│   ├── app.config.js
│   └── config-service.js # 配置服务（支持 CONFIG_PATH）
├── controllers/          # 认证 / 同步 / 笔记本 / 导出 / 标签
├── routes/               # 对应路由
├── services/
│   ├── evernote.js       # Evernote API 封装与全量同步
│   ├── converter.js      # ENML 转 Markdown（标准 / Obsidian 链接风格）
│   ├── markdown-exporter.js # Markdown 导出（目录结构、资源、frontmatter）
│   ├── enex-exporter.js  # ENEX 导出（符合官方 DTD）
│   ├── cache.service.js  # ENML / 资源缓存
│   ├── storage.service.js # SQLite 存储
│   ├── downloader.js     # 资源下载
│   ├── queue.service.js  # 任务队列
│   └── export-tracker.js # 导出任务追踪
├── middleware/           # 认证 / 错误处理 / 限流
├── utils/                # auth-helper / logger / response
└── index.js              # 应用入口

public/
├── css/style.css
├── favicon.svg
├── js/
│   ├── utils/            # helpers.js / dom.js
│   ├── modules/          # state / api / export / convert / settings / ui
│   └── app.js
└── index.html

scripts/                  # 验证脚本与 fixtures（ENEX/ENML DTD、mock SDK）
docs/
├── assets/favicon.miora   # 图标画布源文件
├── screenshots/           # README 界面预览
└── archive/               # 旧实现设计文档归档（已过期，仅供参考）
```

## 环境变量

| 变量 | 说明 |
|------|------|
| `PORT` | 服务端口，默认读取 `config.json` 中的 `port` 或 3000 |
| `HOST` | 监听地址，默认 `127.0.0.1`（仅本机） |
| `ALLOW_REMOTE` | 设为 `1` 时跳过本机 Host 白名单校验（仅在你明确要远程访问时使用） |
| `LOG_LEVEL` | 日志级别，默认 `info` |
| `CONFIG_PATH` | 配置文件路径覆盖（测试隔离用） |
| `STORAGE_DB_PATH` | SQLite 数据库路径覆盖（测试隔离用） |

## 常见问题

### Token 验证失败？

- 确保 Token 没有过期或被撤销
- 确认 NoteStore URL 格式正确（形如 `https://app.yinxiang.com/shard/s1/notestore`）
- 检查网络连接是否正常

### 导出的图片无法显示？

- 确认 ZIP 已完整解压，`assets/` 目录与 `.md` 文件保持相对位置
- 检查 Markdown 编辑器是否支持所选的引用格式

### 导出速度慢？

- 印象笔记 API 有调用频率限制，程序会自动控制请求速度
- 包含大量图片/附件的笔记需要更多下载时间；已缓存的内容不会重复下载

### 回收站或已彻底删除的笔记去哪了？

- 已移入回收站的笔记不计入笔记本的笔记数，也不会被导出
- 已彻底删除（expunged）的笔记与笔记本不会出现在同步快照中，重新同步后本地记录会置为非活跃并从界面移除

### 部分内容无法导出？

- 加密内容（`en-crypt`）无法导出，会显示为提示文字
- 复杂表格可能格式不完美

## 技术说明

- **后端**：Node.js + Express + better-sqlite3
- **前端**：原生 HTML / CSS / JavaScript（模块化，无框架）
- **API**：印象笔记官方 SDK（`evernote`，`china: true`）
- **转换**：`node-html-parser` 预处理 + `node-html-markdown`
- **打包**：`archiver`（Markdown / ENEX ZIP）

## 安全说明

- **建议仅本机使用，请勿公开部署到公网或他人可访问的服务器**
- 服务默认只监听 `127.0.0.1`，只允许 `localhost` / `127.0.0.1` / `[::1]` 访问，并拒绝外部来源的跨站请求
- Token 仅在本地使用，不会上传到外部服务器；接口不回传明文 Token，也不会保存在浏览器 localStorage 或 URL 中
- Token 保存在 `config.json`（已加入 `.gitignore`），请勿提交或分享该文件
- 建议使用完毕后撤销 Developer Token
- 导出产物与缓存保存在本地 `cache/` 目录

## License

[MIT](LICENSE)
