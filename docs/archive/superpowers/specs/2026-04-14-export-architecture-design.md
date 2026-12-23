# 印象笔记导出架构优化设计

## 背景

当前项目导出流程存在的问题：
1. 无本地存储层，每次导出都需重新调用 API 获取笔记内容
2. 导出格式实时转换（ENML → HTML → MD），不是真正的中间格式
3. 断点续传依赖前端 localStorage，后端无持久化

改进目标：
1. 新增存储层：SQLite 索引 + 文件缓存
2. 导出 ENEX 中间格式，用户可选转换为 MD
3. 后端持久化任务进度，结合前端断点续传

---

## 1. 导出格式设计

### 1.1 格式定位

ENEX 为中间格式，MD 为可选输出：

| 用户操作 | 技术实现 |
|----------|----------|
| 导出 ENEX | 后端生成 ENEX → 打包 ZIP → 直接下载 |
| 导出 Markdown | 后端生成 ENEX → Yarle 转换 → 打包 ZIP → 下载 |

### 1.2 API 单一职责

导出启动时始终生成 ENEX 中间格式，格式选择延迟到下载时决定：

```
POST /api/export/start
  → 始终生成 ENEX 中间产物，返回 { taskId }

GET /api/export/download/{taskId}?format=enex
  → 直接返回 export-{task-id}.zip

GET /api/export/download/{taskId}?format=markdown
  → 从 ENEX 转换后返回 markdown-{task-id}.zip
```

所有导出产物统一打包为 ZIP，前端逻辑一致。

---

## 2. 存储层设计

### 2.1 技术方案

SQLite 索引 + 文件分离存储：
- SQLite 管理索引和状态追踪
- 文件存储原始内容（ENML + 资源）
- 通过 GUID 关联

### 2.2 SQLite 配置

```sql
-- 启用 WAL 模式，避免并发写入时 SQLITE_BUSY 错误
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
```

- 使用 WAL 模式支持同步、缓存、导出并发写入
- `busy_timeout = 5000`：写入冲突时等待最多 5 秒后重试
- 连接策略：应用启动时创建单例连接，所有服务共享

### 2.3 SQLite 表结构

借鉴 evernote-backup 设计：

```sql
-- 同步状态配置
config (
  name TEXT PRIMARY KEY,
  value TEXT
)
-- 存储: USN, DB_VERSION, last_sync_at

-- 笔记本
notebooks (
  guid TEXT PRIMARY KEY,
  name TEXT,
  stack TEXT,
  is_default BOOLEAN DEFAULT 0,
  updated INTEGER,
  is_active BOOLEAN DEFAULT 1
)

-- 笔记
notes (
  guid TEXT PRIMARY KEY,
  title TEXT,
  notebook_guid TEXT,
  is_active BOOLEAN DEFAULT 1,
  created INTEGER,
  updated INTEGER,
  content_hash TEXT,              -- Evernote API 返回的 MD5 哈希
  content_length INTEGER,
  cached_at DATETIME,            -- NULL = 未缓存
  enml_path TEXT                 -- 文件路径
)

-- 索引：快速查找待缓存笔记
CREATE INDEX idx_notes_uncached ON notes(cached_at) WHERE cached_at IS NULL;
CREATE INDEX idx_notes_notebook ON notes(notebook_guid, is_active);

-- 导出任务追踪
export_tasks (
  id TEXT PRIMARY KEY,
  status TEXT,                   -- pending, processing, paused, completed, failed
  total INTEGER,
  exported_count INTEGER,
  failed_count INTEGER DEFAULT 0,
  created_at DATETIME,
  updated_at DATETIME,
  config TEXT                    -- JSON：导出配置（notebookGuids, noteGuids 等）
)

-- 导出任务-笔记关联表（替代 JSON 数组字段，支持高效查询和断点续传）
export_task_notes (
  task_id TEXT NOT NULL,
  note_guid TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending, exported, failed
  error_message TEXT,                      -- 失败原因（仅 status=failed 时有值）
  PRIMARY KEY (task_id, note_guid),
  FOREIGN KEY (task_id) REFERENCES export_tasks(id)
)

CREATE INDEX idx_etn_status ON export_task_notes(task_id, status);
```

### 2.4 文件缓存结构

采用 GUID 前缀分片，避免单目录下子目录过多：

```
cache/
├── notes/
│   └── {guid前2位}/
│       └── {guid}/
│           ├── note.enml            -- 原始 ENML 内容
│           └── resources/
│               ├── {hash1}.png
│               └── {hash2}.pdf
│
├── exports/
│   └── {task-id}/
│       ├── notebook-a.enex
│       └── notebook-b.enex
│
└── storage.db                       -- SQLite 数据库
```

分片说明：GUID 为 36 字符（含连字符），取前 2 位可产生 256 个分片目录，每个分片下约 200 个笔记目录（按 5 万笔记估算），避免文件系统性能问题。

---

## 3. 数据流设计

### 3.1 同步流程

```
POST /api/sync/metadata
  │
  ▼ getFilteredSyncChunk()
  │
  ├─→ notebooks → 存入 SQLite（含 is_default, updated, is_active）
  │
  ├─→ notes → 存入 SQLite
  │     • content_hash 从同步数据的 note.contentHash 获取
  │     • content_length 从同步数据获取（如不可用则存 NULL）
  │     • cached_at = NULL
  │     • 增量同步：若 GUID 已存在且 updated 未变，跳过；
  │       若 updated 变化，清除 cached_at 标记为待重新缓存
  │
  └─→ 更新 config.USN
  │
  ▼ 返回 { usn, notebooks, notes, cachedCount, uncachedCount }
```

### 3.2 导出流程

```
POST /api/export/start
  │
  ▼ 创建 export_tasks + export_task_notes（所有笔记 status='pending'）
  │
  ▼ 遍历待导出笔记（从 export_task_notes WHERE status='pending'）：
  │
  ├─→ cached_at != NULL 且缓存校验通过 → 直接读取缓存
  │
  └─→ cached_at = NULL 或缓存校验失败 → getNoteWithResources()
        │
        ├─→ ENML 存入 cache/notes/{guid前2位}/{guid}/note.enml
        ├─→ 资源存入 cache/notes/{guid前2位}/{guid}/resources/
        └─→ 更新 notes.cached_at, notes.content_hash
  │
  ▼ 组装 ENEX → 写入 cache/exports/{task-id}/
  │
  ▼ 更新 export_task_notes.status = 'exported'（或 'failed'）
  ▼ 更新 export_tasks.exported_count / failed_count
  │
  ▼ 前端轮询进度
```

### 3.3 缓存完整性校验

导出前检查（优先级从高到低）：
1. **content_hash 校验**：若 `content_hash` 非空，计算文件 MD5 与之对比（Evernote EDAM 协议使用 MD5）
2. **content_length 校验**：若 `content_hash` 为空但 `content_length` 非空，对比文件大小
3. **文件存在性**：enml_path 指向的文件是否存在

校验失败 → 更新 `cached_at = NULL`，导出时重新下载。

### 3.4 增量同步与缓存失效

```
POST /api/sync/metadata?afterUsn={lastUsn}
  │
  ▼ getFilteredSyncChunk(afterUsn)
  │
  ├─→ 新增笔记 → INSERT（cached_at = NULL）
  │
  ├─→ 已有笔记且 updated 变化 → UPDATE
  │     • 若 content_hash 变化 → cached_at = NULL（标记为需重新缓存）
  │     • 若 content_hash 未变 → 保持 cached_at 不变
  │
  └─→ 已有笔记且 updated 未变 → 跳过
```

---

## 4. API 端点设计

### 4.1 同步

```
POST /api/sync/metadata
  输入: { afterUsn?: number }
  输出: { usn, notebooks, notes, cachedCount, uncachedCount }

GET /api/sync/status
  输出: { usn, lastSyncAt, totalNotes, cachedNotes, cacheSizeBytes }
  注意: cacheSizeBytes 为惰性计算值，后端缓存 5 分钟
```

### 4.2 缓存

```
POST /api/cache/notes
  输入: { noteGuids: string[] }
  输出: { taskId, total }

GET /api/cache/progress/{taskId}
  输出: { status, total, cachedCount, failedCount, errors }

GET /api/cache/status/{noteGuid}
  输出: { cached, cachedAt, contentLength, hasResources }

DELETE /api/cache/notes/{noteGuid}
  输出: { deleted: boolean }
  说明: 清除指定笔记的缓存文件，将 cached_at 置为 NULL
```

### 4.3 导出

```
POST /api/export/start
  输入: {
    notebookGuids?: string[],
    noteGuids?: string[]
  }
  说明: 始终生成 ENEX 中间格式，不指定 format
  输出: { taskId }

GET /api/export/progress/{taskId}
  输出: {
    status, total, exportedCount, failedCount,
    cachedCount, downloadedCount, errors
  }

POST /api/export/resume/{taskId}
  输出: { taskId, remaining }

GET /api/export/download/{taskId}?format=enex|markdown
  输出: ZIP 文件流
  说明: format=enex 直接返回 ENEX ZIP；format=markdown 先转换再返回
  错误处理: 若 markdown 转换失败，返回 503 + { error, fallbackUrl: '/api/export/download/{taskId}?format=enex' }
```

### 4.4 任务管理

```
GET /api/tasks
  输出: { tasks: [...] }

GET /api/tasks/{taskId}
  输出: { task, remainingCount }

DELETE /api/tasks/{taskId}
  说明: 同时清理 export_task_notes 关联记录和 cache/exports/{taskId} 产物
```

### 4.5 并发任务限制

同一用户最多同时运行 1 个导出任务 + 1 个缓存任务。启动新任务时检查：
- 若已有 `status IN ('pending', 'processing')` 的导出任务 → 返回 409 Conflict
- 若已有运行中的缓存任务 → 返回 409 Conflict，提示等待或取消现有任务

---

## 5. 错误处理与限流

### 5.1 错误码处理

| Evernote EDAMErrorCode | 处理方式 |
|------------------------|----------|
| 8 - AUTH_EXPIRED | 前端提示重新登录 |
| 11 - PERMISSION_DENIED | 跳过笔记，记录到 export_task_notes.error_message |
| 19 - RATE_LIMIT_REACHED | 暂停任务，显示倒计时 |
| 其他网络错误 | 重试 3 次（指数退避：1s, 2s, 4s），最终记录失败 |

### 5.2 限流策略

触发限流时：
1. 更新 export_tasks.status = 'paused'
2. 保存已导出进度（export_task_notes 已实时更新）
3. 前端显示倒计时对话框

用户选择：
- 等待并自动继续
- 保存并离开（下次恢复）
- 放弃

恢复机制：
- 前端 localStorage 保存 taskId
- 后端 export_tasks + export_task_notes 持久化进度
- 用户再次打开 → 调用 /api/tasks/{taskId} → /api/export/resume
- resume 时从 export_task_notes WHERE status='pending' 获取剩余笔记

### 5.3 Markdown 转换失败处理

Yarle 转换失败时：
1. 记录错误日志
2. 返回 503 响应，附带 `fallbackUrl` 指向 ENEX 下载
3. 前端提示"Markdown 转换失败，是否下载 ENEX 格式？"
4. 备用方案：若 Yarle 不可用，回退到现有 `converter.js`（node-html-markdown）进行 ENML → MD 转换

---

## 6. 前端调整

### 6.1 localStorage 结构

```json
{
  "yinxiang_export": {
    "sync": {
      "usn": 0,
      "syncedAt": "",
      "cachedCount": 0,
      "uncachedCount": 0
    },
    "task": {
      "id": "",
      "status": "",
      "progress": 0,
      "exportedCount": 0,
      "cachedCount": 0,
      "downloadedCount": 0,
      "rateLimitUntil": null
    },
    "selectionSnapshot": {}
  }
}
```

变化：
- 不再存储完整 notebooks/notes 列表（节省空间）
- 只存统计信息和 taskId
- 笔记列表从后端获取

### 6.2 UI 新增

- 导出格式选择：下拉菜单 [ENEX / Markdown]（在下载时选择，而非导出时）
- 缓存状态显示：笔记本列表显示"已缓存 X/Y 笔记"
- 导出进度细化："从缓存: 35 | 新下载: 5 | 失败: 0"

---

## 7. 后端服务模块

```
server/services/
├── evernote.js           -- 现有，不变
├── converter.js          -- 现有，保留（作为 Yarle 的备用方案）
├── downloader.js         -- 现有，调整写入缓存
├── export-tracker.js     -- 现有，改为从 SQLite 读写
├── queue.service.js      -- 现有，不变
│
├── storage.service.js    -- 新增：SQLite 操作（单例连接，WAL 模式）
├── enex-exporter.js      -- 新增：ENEX 生成
├── cache.service.js      -- 新增：缓存管理（含完整性校验）
└── task.service.js       -- 新增：任务持久化（基于 export_task_notes）
```

### 7.1 各模块职责

| 模块 | 职责 |
|------|------|
| storage.service.js | SQLite CRUD、索引查询、连接管理（单例 + WAL） |
| cache.service.js | 文件读写、完整性校验（content_hash 优先）、缓存清理 |
| enex-exporter.js | ENEX XML 生成 |
| task.service.js | export_tasks + export_task_notes 管理、断点续传 |

---

## 8. 技术选型

### 8.1 新增依赖

| 依赖 | 用途 | 版本 | 说明 |
|------|------|------|------|
| better-sqlite3 | SQLite 操作 | ^11.7.0 | 原生模块，需编译环境（Node.js + C++ 编译器） |
| yarle-evernote-to-md | ENEX → MD | ^6.4.0 | CLI 工具，通过 child_process 调用 |

### 8.2 better-sqlite3 安装注意事项

- macOS: 需 Xcode Command Line Tools (`xcode-select --install`)
- Linux: 需 `build-essential` 和 `python3`
- Windows: 需 Visual Studio Build Tools
- 替代方案：若编译失败，可降级到 `sql.js`（WASM，无需编译，但性能略低）

### 8.3 Yarle 集成方式

Yarle 设计为 CLI 工具，不直接作为 Node.js 库使用。集成方式：

```javascript
const { execFile } = require('child_process');
const yarlePath = require.resolve('yarle-evernote-to-md/dist/yarle.js');

function convertEnexToMd(enexDir, outputDir, config) {
  return new Promise((resolve, reject) => {
    const args = [
      yarlePath,
      '--config', JSON.stringify({
        enexSources: [enexDir],
        outputDir,
        ...config
      })
    ];
    execFile('node', args, { timeout: 300000 }, (error, stdout, stderr) => {
      if (error) {
        // 转换失败时回退到 converter.js
        reject(error);
      } else {
        resolve(outputDir);
      }
    });
  });
}
```

备用方案：若 Yarle 不可用，使用现有 `converter.js`（node-html-markdown）直接 ENML → MD。

### 8.4 保留依赖

- evernote (Evernote SDK)
- archiver (ZIP 打包)
- sanitize-filename (文件名处理)
- node-html-markdown (备用转换)

---

## 9. 整体架构图

```
前端 UI → HTTP API → Express Controllers
                              │
                              ▼
                    服务层 (Services)
                    │
                    ├─ evernote.js (API)
                    ├─ storage.js (SQLite, WAL 模式, 单例连接)
                    ├─ cache.js (文件, 分片目录, hash 校验)
                    ├─ enex-exporter.js
                    ├─ task.js (export_task_notes 关联表)
                    └─ yarle (child_process, 备用: converter.js)
                              │
                              ▼
                    存储层
                    │
                    ├─ storage.db (SQLite, WAL)
                    └─ cache/ (文件, GUID 分片)
                              │
                              ▼
                    Evernote API
```

---

## 10. 迁移策略

### 10.1 渐进式迁移

| 阶段 | 内容 | 回退能力 |
|------|------|----------|
| 阶段 1 | 引入 storage.service.js + SQLite，现有功能不变 | 完全可回退 |
| 阶段 2 | 同步流程写入 SQLite，导出仍走旧路径 | 关闭 SQLite 即可回退 |
| 阶段 3 | 导出流程切换到 ENEX + 缓存，保留旧路径作为 feature flag | flag 切回即回退 |
| 阶段 4 | 移除旧路径，上线 Yarle | 阶段 3 代码保留为回退 |

### 10.2 Feature Flag

```json
// config.json
{
  "features": {
    "useSqliteStorage": false,
    "useEnexExport": false,
    "useYarleConversion": false
  }
}
```

逐步开启，每个 flag 对应一个迁移阶段。

---

## 11. 实现优先级

| 优先级 | 任务 | 说明 |
|--------|------|------|
| P0 | storage.service.js | SQLite 基础设施（WAL 模式、单例连接） |
| P0 | enex-exporter.js | ENEX 生成核心 |
| P0 | API 端点调整 | 导出流程接入 |
| P1 | cache.service.js | 缓存管理（含 hash 校验） |
| P1 | task.service.js | 任务持久化（export_task_notes） |
| P1 | 预缓存 API | 提升首次导出体验，从 P3 提升 |
| P1 | 前端 localStorage 调整 | 配合后端变化 |
| P2 | Yarle 集成 | Markdown 转换（含备用方案） |
| P2 | 缓存完整性校验 | content_hash 自动校验 |
| P2 | 增量同步 | 缓存失效与重新下载 |
| P3 | 缓存管理 UI | 缓存清理、空间占用展示 |
