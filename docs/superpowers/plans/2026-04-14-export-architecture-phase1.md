# 印象笔记导出架构优化 Phase 1 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 SQLite 存储层基础设施和 ENEX 导出格式，为后续缓存和断点续传功能奠定基础。

**Architecture:** 新增 `storage.service.js` 管理 SQLite 连接（WAL 模式单例），新增 `enex-exporter.js` 生成 ENEX 中间格式。通过 feature flag 控制新旧流程切换，保持完全回退能力。

**Tech Stack:** Node.js + Express + better-sqlite3 (^11.7.0)，Evernote SDK v2.0.5

---

## 文件结构

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `package.json` | 修改 | 添加 better-sqlite3 依赖 |
| `server/services/storage.service.js` | 新增 | SQLite CRUD、WAL 模式、单例连接 |
| `server/services/enex-exporter.js` | 新增 | ENEX XML 生成 |
| `server/services/cache.service.js` | 新增 | 文件缓存管理（基础版） |
| `server/config/app.config.js` | 修改 | 添加 feature flags |
| `server/controllers/sync.controller.js` | 修改 | 同步数据写入 SQLite |
| `server/controllers/export.controller.js` | 修改 | 导出流程切换（ENEX vs Markdown） |
| `server/routes/export.js` | 修改 | 新增 `/api/export/start` 和 `/api/export/download` |
| `server/index.js` | 修改 | 初始化 storage service |

---

## Task 1: 安装 better-sqlite3 依赖

**Files:**
- Modify: `package.json`

- [ ] **Step 1: 添加 better-sqlite3 到 dependencies**

在 `package.json` 的 `dependencies` 对象中添加：

```json
{
  "dependencies": {
    "archiver": "^7.0.1",
    "better-sqlite3": "^11.7.0",
    "cors": "^2.8.5",
    ...
  }
}
```

完整修改后的 dependencies 部分：

```json
"dependencies": {
  "archiver": "^7.0.1",
  "better-sqlite3": "^11.7.0",
  "cors": "^2.8.5",
  "css-select": "^7.0.0",
  "dotenv": "^16.4.7",
  "enml-js": "^0.1.3",
  "evernote": "^2.0.5",
  "express": "^4.21.2",
  "lodash": "^4.18.1",
  "node-html-markdown": "^2.0.0",
  "node-html-parser": "^7.1.0",
  "sanitize-filename": "^1.6.4"
}
```

- [ ] **Step 2: 安装依赖**

```bash
npm install
```

Expected: better-sqlite3 编译成功（需 Node.js 18+ 和 C++ 编译环境）

- [ ] **Step 3: Commit**

```bash
git add package.json package-lock.json
git commit -m "feat: add better-sqlite3 for SQLite storage layer"
```

- [ ] **Step 4: 添加 cache/ 到 .gitignore**

在 `.gitignore` 中添加缓存目录规则，避免数据库和缓存文件被提交：

```
# SQLite 数据库和缓存目录
cache/
```

```bash
git add .gitignore
git commit -m "chore: add cache/ to .gitignore"
```

---

## Task 2: 创建 storage.service.js

**Files:**
- Create: `server/services/storage.service.js`

- [ ] **Step 1: 创建文件并添加基础结构**

创建 `server/services/storage.service.js`：

```javascript
/**
 * SQLite 存储服务
 * 单例模式 + WAL 模式，支持并发读写
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const logger = require('../utils/logger');

// 缓存目录路径
const CACHE_DIR = path.join(__dirname, '../../cache');
const DB_PATH = path.join(CACHE_DIR, 'storage.db');

class StorageService {
  constructor() {
    this.db = null;
    this.initialized = false;
  }

  /**
   * 初始化数据库连接
   */
  init() {
    if (this.initialized) return;

    // 确保 cache 目录存在
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }

    // 创建连接
    this.db = new Database(DB_PATH);

    // 启用 WAL 模式
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');

    // 创建表结构
    this.createTables();

    this.initialized = true;
    logger.info('StorageService initialized', { dbPath: DB_PATH });
  }

  /**
   * 创建数据库表结构
   */
  createTables() {
    // 同步状态配置
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS config (
        name TEXT PRIMARY KEY,
        value TEXT
      )
    `);

    // 笔记本
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notebooks (
        guid TEXT PRIMARY KEY,
        name TEXT,
        stack TEXT,
        is_default INTEGER DEFAULT 0,
        updated INTEGER,
        is_active INTEGER DEFAULT 1
      )
    `);

    // 笔记
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notes (
        guid TEXT PRIMARY KEY,
        title TEXT,
        notebook_guid TEXT,
        is_active INTEGER DEFAULT 1,
        updated INTEGER,
        content_hash TEXT,
        content_length INTEGER,
        cached_at TEXT,
        enml_path TEXT
      )
    `);

    // 索引
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_notes_notebook
      ON notes(notebook_guid, is_active)
    `);

    // 部分索引：快速查找未缓存笔记
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_notes_uncached
      ON notes(cached_at) WHERE cached_at IS NULL
    `);

    // 导出任务追踪
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS export_tasks (
        id TEXT PRIMARY KEY,
        status TEXT,
        total INTEGER,
        exported_count INTEGER,
        failed_count INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        config TEXT
      )
    `);

    // 导出任务-笔记关联表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS export_task_notes (
        task_id TEXT NOT NULL,
        note_guid TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        error_message TEXT,
        PRIMARY KEY (task_id, note_guid),
        FOREIGN KEY (task_id) REFERENCES export_tasks(id)
      )
    `);

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_etn_status
      ON export_task_notes(task_id, status)
    `);

    logger.info('Database tables created');
  }

  /**
   * 关闭数据库连接
   */
  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.initialized = false;
      logger.info('StorageService closed');
    }
  }

  // ==================== Config 操作 ====================

  /**
   * 获取配置值
   */
  getConfig(name) {
    const row = this.db.prepare('SELECT value FROM config WHERE name = ?').get(name);
    return row ? row.value : null;
  }

  /**
   * 设置配置值
   */
  setConfig(name, value) {
    this.db.prepare('INSERT OR REPLACE INTO config (name, value) VALUES (?, ?)').run(name, value);
  }

  // ==================== Notebook 操作 ====================

  /**
   * 批量插入/更新笔记本
   * 使用 ON CONFLICT 保留已有字段
   */
  upsertNotebooks(notebooks) {
    const stmt = this.db.prepare(`
      INSERT INTO notebooks (guid, name, stack, is_default, updated, is_active)
      VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(guid) DO UPDATE SET
        name = excluded.name,
        stack = excluded.stack,
        is_default = excluded.is_default,
        updated = excluded.updated,
        is_active = 1
    `);

    const insertMany = this.db.transaction((items) => {
      for (const nb of items) {
        stmt.run(
          nb.guid,
          nb.name,
          nb.stack || null,
          nb.isDefault ? 1 : 0,
          nb.updateSequenceNum || nb.updated || 0
        );
      }
    });

    insertMany(notebooks);
    logger.info('Upserted notebooks', { count: notebooks.length });
  }

  /**
   * 获取所有笔记本
   */
  getAllNotebooks() {
    return this.db.prepare('SELECT * FROM notebooks WHERE is_active = 1').all();
  }

  /**
   * 获取笔记本数量
   */
  getNotebookCount() {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM notebooks WHERE is_active = 1').get();
    return row.count;
  }

  // ==================== Note 操作 ====================

  /**
   * 批量插入/更新笔记
   * 使用 ON CONFLICT 保留 cached_at/enml_path，仅当 content_hash 变化时清除缓存
   */
  upsertNotes(notes) {
    const stmt = this.db.prepare(`
      INSERT INTO notes (guid, title, notebook_guid, is_active, updated, content_hash, content_length)
      VALUES (?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(guid) DO UPDATE SET
        title = excluded.title,
        notebook_guid = excluded.notebook_guid,
        is_active = excluded.is_active,
        updated = excluded.updated,
        content_hash = excluded.content_hash,
        content_length = excluded.content_length,
        cached_at = CASE
          WHEN notes.content_hash IS NOT NULL
               AND excluded.content_hash IS NOT NULL
               AND notes.content_hash != excluded.content_hash
          THEN NULL
          ELSE notes.cached_at
        END,
        enml_path = CASE
          WHEN notes.content_hash IS NOT NULL
               AND excluded.content_hash IS NOT NULL
               AND notes.content_hash != excluded.content_hash
          THEN NULL
          ELSE notes.enml_path
        END
    `);

    const insertMany = this.db.transaction((items) => {
      for (const n of items) {
        stmt.run(
          n.guid,
          n.title,
          n.notebookGuid,
          n.updated || 0,
          n.contentHash || null,
          n.contentLength || null
        );
      }
    });

    insertMany(notes);
    logger.info('Upserted notes', { count: notes.length });
  }

  /**
   * 获取笔记本下的笔记列表
   */
  getNotesByNotebook(notebookGuid) {
    return this.db.prepare(
      'SELECT guid, title, notebook_guid, updated, cached_at FROM notes WHERE notebook_guid = ? AND is_active = 1'
    ).all(notebookGuid);
  }

  /**
   * 获取笔记数量
   */
  getNoteCount() {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM notes WHERE is_active = 1').get();
    return row.count;
  }

  /**
   * 获取已缓存笔记数量
   */
  getCachedNoteCount() {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM notes WHERE is_active = 1 AND cached_at IS NOT NULL').get();
    return row.count;
  }

  /**
   * 更新笔记缓存状态
   */
  updateNoteCacheStatus(guid, cachedAt, enmlPath) {
    this.db.prepare(
      'UPDATE notes SET cached_at = ?, enml_path = ? WHERE guid = ?'
    ).run(cachedAt, enmlPath, guid);
  }

  // ==================== Export Task 操作 ====================

  /**
   * 创建导出任务
   */
  createExportTask(taskId, config) {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO export_tasks (id, status, total, exported_count, failed_count, created_at, updated_at, config)
      VALUES (?, 'pending', 0, 0, 0, ?, ?, ?)
    `).run(taskId, now, now, JSON.stringify(config));

    logger.info('Created export task', { taskId });
    return this.getExportTask(taskId);
  }

  /**
   * 获取导出任务
   */
  getExportTask(taskId) {
    return this.db.prepare('SELECT * FROM export_tasks WHERE id = ?').get(taskId);
  }

  /**
   * 更新导出任务状态
   */
  updateExportTask(taskId, updates) {
    const ALLOWED_FIELDS = ['status', 'total', 'exported_count', 'failed_count'];

    const now = new Date().toISOString();
    const fields = [];
    const values = [];

    for (const [key, value] of Object.entries(updates)) {
      if (!ALLOWED_FIELDS.includes(key)) {
        throw new Error(`Invalid update field: ${key}`);
      }
      fields.push(`${key} = ?`);
      values.push(value);
    }

    fields.push('updated_at = ?');
    values.push(now);
    values.push(taskId);

    this.db.prepare(`UPDATE export_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  /**
   * 添加任务笔记
   */
  addTaskNotes(taskId, noteGuids) {
    const stmt = this.db.prepare(`
      INSERT INTO export_task_notes (task_id, note_guid, status)
      VALUES (?, ?, 'pending')
    `);

    const insertMany = this.db.transaction((guids) => {
      for (const guid of guids) {
        stmt.run(taskId, guid);
      }
    });

    insertMany(noteGuids);
  }

  /**
   * 获取任务待处理笔记
   */
  getPendingTaskNotes(taskId) {
    return this.db.prepare(
      'SELECT note_guid FROM export_task_notes WHERE task_id = ? AND status = \'pending\''
    ).all(taskId);
  }

  /**
   * 获取任务待处理笔记（含笔记本信息，用于断点续传）
   */
  getPendingTaskNotesWithNotebook(taskId) {
    return this.db.prepare(`
      SELECT etn.note_guid, n.title, n.notebook_guid
      FROM export_task_notes etn
      LEFT JOIN notes n ON etn.note_guid = n.guid
      WHERE etn.task_id = ? AND etn.status = 'pending'
    `).all(taskId);
  }

  /**
   * 根据 GUID 列表获取笔记元数据（含笔记本信息）
   */
  getNoteInfoByGuids(guids) {
    const placeholders = guids.map(() => '?').join(',');
    return this.db.prepare(`
      SELECT guid, title, notebook_guid FROM notes
      WHERE guid IN (${placeholders}) AND is_active = 1
    `).all(...guids);
  }

  /**
   * 更新任务笔记状态
   */
  updateTaskNoteStatus(taskId, noteGuid, status, errorMessage = null) {
    this.db.prepare(`
      UPDATE export_task_notes
      SET status = ?, error_message = ?
      WHERE task_id = ? AND note_guid = ?
    `).run(status, errorMessage, taskId, noteGuid);
  }

  /**
   * 获取活跃导出任务
   */
  getActiveExportTasks() {
    return this.db.prepare(
      'SELECT * FROM export_tasks WHERE status IN (\'pending\', \'processing\', \'paused\')'
    ).all();
  }

  /**
   * 删除导出任务
   */
  deleteExportTask(taskId) {
    this.db.prepare('DELETE FROM export_task_notes WHERE task_id = ?').run(taskId);
    this.db.prepare('DELETE FROM export_tasks WHERE id = ?').run(taskId);
    logger.info('Deleted export task', { taskId });
  }
}

// 导出单例
const storageService = new StorageService();
module.exports = storageService;
```

- [ ] **Step 2: Commit**

```bash
git add server/services/storage.service.js
git commit -m "feat: create storage.service.js with SQLite WAL mode"
```

---

## Task 3: 创建 enex-exporter.js

**Files:**
- Create: `server/services/enex-exporter.js`

- [ ] **Step 1: 创建 ENEX 导出器**

创建 `server/services/enex-exporter.js`：

```javascript
/**
 * ENEX 导出器
 * 生成符合 Evernote ENEX 格式的 XML 文件
 */

const path = require('path');
const fs = require('fs').promises;
const sanitize = require('sanitize-filename');
const logger = require('../utils/logger');

class EnexExporter {
  constructor() {
    this._exportDir = path.join(__dirname, '../../cache/exports');
  }

  /**
   * 获取导出根目录
   */
  getExportDir() {
    return this._exportDir;
  }

  /**
   * 确保导出目录存在
   */
  async ensureExportDir(taskId) {
    const taskDir = path.join(this._exportDir, taskId);
    await fs.mkdir(taskDir, { recursive: true });
    return taskDir;
  }

  /**
   * 生成单个笔记本的 ENEX 文件
   * @param {string} taskId - 任务 ID
   * @param {object} notebook - 笔记本信息 { guid, name }
   * @param {Array} notes - 笔记列表（含完整内容）
   * @returns {string} ENEX 文件路径
   */
  async exportNotebook(taskId, notebook, notes) {
    const taskDir = await this.ensureExportDir(taskId);
    const filename = sanitize(notebook.name) + '.enex';
    const filePath = path.join(taskDir, filename);

    const enexContent = this.generateEnex(notebook, notes);
    await fs.writeFile(filePath, enexContent, 'utf-8');

    logger.info('Generated ENEX file', {
      taskId,
      notebook: notebook.name,
      noteCount: notes.length,
      path: filePath
    });

    return filePath;
  }

  /**
   * 生成单个笔记的 ENEX 内容
   * @param {object} note - 笔记对象
   * @returns {string} 笔记 XML
   */
  generateNoteXml(note) {
    const created = note.created || Date.now();
    const updated = note.updated || Date.now();
    const title = this.escapeXml(note.title || 'Untitled');
    const content = note.content || '';

    // 转换资源为 ENEX 格式
    const resourcesXml = this.generateResourcesXml(note.resources || []);

    return `
    <note>
      <title>${title}</title>
      <content><![CDATA[${this.escapeCdataContent(content)}]]></content>
      <created>${created}</created>
      <updated>${updated}</updated>
      <notebookGuid>${note.notebookGuid || ''}</notebookGuid>
      <guid>${note.guid}</guid>
      ${resourcesXml}
    </note>`;
  }

  /**
   * 生成资源 XML
   */
  generateResourcesXml(resources) {
    if (!resources || resources.length === 0) return '';

    const xmlParts = resources.map(r => {
      const data = r.data?.body || r.data;
      const hash = r.data?.bodyHash ? this.bufferToHex(r.data.bodyHash) : '';
      const mime = r.mime || 'application/octet-stream';
      const filename = r.attributes?.fileName || '';
      const size = data ? Buffer.byteLength(data) : 0;

      // Base64 编码数据
      const dataBase64 = data ? Buffer.from(data).toString('base64') : '';

      return `
      <resource>
        <data encoding="base64">${dataBase64}</data>
        <mime>${mime}</mime>
        <width>${r.width || 0}</width>
        <height>${r.height || 0}</height>
        <attributes>
          <fileName>${this.escapeXml(filename)}</fileName>
        </attributes>
        ${hash ? `<hash>${hash}</hash>` : ''}
      </resource>`;
    });

    return xmlParts.join('');
  }

  /**
   * 生成完整的 ENEX 文件内容
   */
  generateEnex(notebook, notes) {
    const notesXml = notes.map(n => this.generateNoteXml(n)).join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export.dtd">
<en-export export-date="${new Date().toISOString()}" application="yinxiang-note-export" version="1.0">
  ${notesXml}
</en-export>`;
  }

  /**
   * 转义 XML 特殊字符
   */
  escapeXml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /**
   * 转义 CDATA 内容中的 ]]> 序列
   * 将 ]]> 替换为 ]]]]><![CDATA[> ，确保 CDATA 块不被提前终止
   */
  escapeCdataContent(content) {
    if (!content) return '';
    return content.replace(/\]\]>/g, ']]]]><![CDATA[>');
  }

  /**
   * Buffer 转十六进制
   */
  bufferToHex(buffer) {
    if (Buffer.isBuffer(buffer)) {
      return buffer.toString('hex');
    }
    return Array.from(buffer)
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /**
   * 清理导出任务目录
   */
  async cleanupTask(taskId) {
    const taskDir = path.join(this._exportDir, taskId);
    try {
      await fs.rm(taskDir, { recursive: true, force: true });
      logger.info('Cleaned up export task directory', { taskId });
    } catch (err) {
      // 目录不存在时忽略
      if (err.code !== 'ENOENT') {
        logger.warn('Failed to cleanup task directory', { taskId, error: err.message });
      }
    }
  }
}

module.exports = new EnexExporter();
```

- [ ] **Step 2: Commit**

```bash
git add server/services/enex-exporter.js
git commit -m "feat: create enex-exporter.js for ENEX generation"
```

---

## Task 4: 创建 cache.service.js 基础版

**Files:**
- Create: `server/services/cache.service.js`

- [ ] **Step 1: 创建缓存服务基础版**

创建 `server/services/cache.service.js`：

```javascript
/**
 * 缓存服务
 * 管理 ENML 和资源文件的存储与读取
 */

const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');
const logger = require('../utils/logger');

const CACHE_DIR = path.join(__dirname, '../../cache/notes');

class CacheService {
  constructor() {
    this.initialized = false;
  }

  /**
   * 确保缓存目录存在
   */
  async init() {
    if (this.initialized) return;

    await fs.mkdir(CACHE_DIR, { recursive: true });
    this.initialized = true;
    logger.info('CacheService initialized', { cacheDir: CACHE_DIR });
  }

  /**
   * 获取笔记缓存路径（GUID 前缀分片）
   * @param {string} noteGuid - 笔记 GUID
   * @returns {object} { baseDir, enmlPath, resourcesDir }
   */
  getNoteCachePaths(noteGuid) {
    const prefix = noteGuid.substring(0, 2);
    const baseDir = path.join(CACHE_DIR, prefix, noteGuid);
    return {
      baseDir,
      enmlPath: path.join(baseDir, 'note.enml'),
      resourcesDir: path.join(baseDir, 'resources')
    };
  }

  /**
   * 缓存笔记 ENML 内容
   * @param {string} noteGuid - 笔记 GUID
   * @param {string} enmlContent - ENML 内容
   * @returns {string} 缓存路径
   */
  async cacheEnml(noteGuid, enmlContent) {
    await this.init();

    const { baseDir, enmlPath } = this.getNoteCachePaths(noteGuid);
    await fs.mkdir(baseDir, { recursive: true });
    await fs.writeFile(enmlPath, enmlContent, 'utf-8');

    logger.info('Cached ENML', { noteGuid, path: enmlPath });
    return enmlPath;
  }

  /**
   * 缓存笔记资源
   * @param {string} noteGuid - 笔记 GUID
   * @param {Array} resources - 资源列表
   * @returns {Map} 资源映射 (hash -> { path, mime, filename })
   */
  async cacheResources(noteGuid, resources) {
    await this.init();

    if (!resources || resources.length === 0) {
      return new Map();
    }

    const { resourcesDir } = this.getNoteCachePaths(noteGuid);
    await fs.mkdir(resourcesDir, { recursive: true });

    const resourceMap = new Map();

    for (const resource of resources) {
      try {
        const hash = this.getResourceHash(resource);
        const mime = resource.mime || 'application/octet-stream';
        const filename = resource.attributes?.fileName || `${hash.substring(0, 8)}.bin`;
        const ext = this.getExtensionFromMime(mime);
        const finalFilename = filename.endsWith(ext) ? filename : `${path.basename(filename, path.extname(filename))}${ext}`;
        const filePath = path.join(resourcesDir, finalFilename);

        const data = resource.data?.body || resource.data;
        if (data) {
          await fs.writeFile(filePath, Buffer.from(data));
          resourceMap.set(hash, {
            path: filePath,
            mime,
            filename: finalFilename,
            originalName: filename
          });
          logger.debug('Cached resource', { noteGuid, hash, filename: finalFilename });
        }
      } catch (err) {
        logger.warn('Failed to cache resource', {
          noteGuid,
          guid: resource.guid,
          error: err.message
        });
      }
    }

    return resourceMap;
  }

  /**
   * 读取缓存的 ENML
   */
  async readEnml(noteGuid) {
    const { enmlPath } = this.getNoteCachePaths(noteGuid);
    try {
      return await fs.readFile(enmlPath, 'utf-8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /**
   * 检查缓存是否存在
   */
  async hasCache(noteGuid) {
    const { enmlPath } = this.getNoteCachePaths(noteGuid);
    try {
      await fs.access(enmlPath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 验证缓存完整性（hash 校验）
   * 注意：Evernote EDAM 协议的 contentHash 使用 MD5，不是 SHA-256
   * @param {string} noteGuid - 笔记 GUID
   * @param {string} expectedHash - 预期的 MD5 hash（来自 Evernote API）
   * @returns {boolean} 是否有效
   */
  async validateCache(noteGuid, expectedHash) {
    if (!expectedHash) return await this.hasCache(noteGuid);

    const { enmlPath } = this.getNoteCachePaths(noteGuid);
    try {
      const content = await fs.readFile(enmlPath);
      const actualHash = crypto.createHash('md5').update(content).digest('hex');
      return actualHash === expectedHash;
    } catch {
      return false;
    }
  }

  /**
   * 清除笔记缓存
   */
  async clearCache(noteGuid) {
    const { baseDir } = this.getNoteCachePaths(noteGuid);
    try {
      await fs.rm(baseDir, { recursive: true, force: true });
      logger.info('Cleared note cache', { noteGuid });
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn('Failed to clear cache', { noteGuid, error: err.message });
      }
    }
  }

  /**
   * 获取资源 hash
   */
  getResourceHash(resource) {
    if (resource.data?.bodyHash) {
      return this.bufferToHex(resource.data.bodyHash);
    }
    // 计算 hash
    const data = resource.data?.body || resource.data;
    if (data) {
      return crypto.createHash('sha256').update(Buffer.from(data)).digest('hex');
    }
    return '';
  }

  /**
   * Buffer 转十六进制
   */
  bufferToHex(buffer) {
    if (Buffer.isBuffer(buffer)) return buffer.toString('hex');
    return Array.from(buffer).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * MIME 类型到扩展名映射
   */
  getExtensionFromMime(mime) {
    const map = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'application/pdf': '.pdf',
      'text/plain': '.txt',
      'application/msword': '.doc',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx'
    };
    return map[mime] || '.bin';
  }
}

module.exports = new CacheService();
```

- [ ] **Step 2: Commit**

```bash
git add server/services/cache.service.js
git commit -m "feat: create cache.service.js for file storage"
```

---

## Task 5: 更新配置文件添加 Feature Flags

**Files:**
- Modify: `server/config/app.config.js`

- [ ] **Step 1: 添加 feature flags 配置**

修改 `server/config/app.config.js`，添加 `features` 配置项：

```javascript
/**
 * 应用配置文件
 * 集中管理应用的各种配置项
 */

module.exports = {
  // API 限制配置
  api: {
    maxConcurrentRequests: 5,
    requestInterval: 200,
    maxRetries: 3
  },

  // 导出配置
  export: {
    maxBatchSize: 50,
    defaultImageFormat: 'obsidian',
    tempDir: './temp',
    outputDir: './exports'
  },

  // 队列配置
  queue: {
    concurrency: 3,
    timeout: 300000
  },

  // 日志配置
  logging: {
    level: process.env.LOG_LEVEL || 'info',
    enableConsole: true
  },

  // Feature Flags（新增）
  features: {
    useSqliteStorage: false,    // 启用 SQLite 存储
    useEnexExport: false,       // 启用 ENEX 导出
    useCache: false,            // 启用本地缓存
    useYarleConversion: false   // 启用 Yarle Markdown 转换（Phase 2）
  }
};
```

- [ ] **Step 2: Commit**

```bash
git add server/config/app.config.js
git commit -m "feat: add feature flags for gradual migration"
```

---

## Task 6: 修改 server/index.js 初始化 Storage

**Files:**
- Modify: `server/index.js`

- [ ] **Step 1: 添加 StorageService 初始化**

在 `server/index.js` 开头导入区域添加：

```javascript
const storageService = require('./services/storage.service');
const config = require('./config/app.config');
```

找到现有的服务器启动区域（`app.listen`），在启动前添加 SQLite 初始化：

```javascript
// 初始化 SQLite 存储服务（根据 feature flag）
if (config.features.useSqliteStorage) {
  storageService.init();
}
```

找到现有的 SIGTERM/SIGINT 处理器，在关闭服务器之前添加 `storageService.close()`：

```javascript
// 在现有的 graceful shutdown 处理器中，在 server.close() 之前添加：
storageService.close();
```

注意：不要注册新的 SIGINT 处理器，而是在现有处理器中添加 `storageService.close()` 调用。

- [ ] **Step 2: Commit**

```bash
git add server/index.js
git commit -m "feat: initialize storage service with feature flag"
```

---

## Task 7: 修改 sync.controller.js 写入 SQLite

**Files:**
- Modify: `server/controllers/sync.controller.js`

- [ ] **Step 1: 导入 storageService 并修改 getMetadata**

修改 `server/controllers/sync.controller.js`：

```javascript
/**
 * 同步控制器
 * 处理同步元数据获取
 */

const EvernoteService = require('../services/evernote');
const storageService = require('../services/storage.service');
const config = require('../config/app.config');
const { success, error } = require('../utils/response');
const logger = require('../utils/logger');

class SyncController {
  /**
   * 获取同步元数据
   * POST /api/sync/metadata
   */
  async getMetadata(req, res, next) {
    try {
      const { afterUsn = 0 } = req.body;

      logger.info('Starting sync metadata fetch', { afterUsn });

      const service = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
      const syncData = await service.getAllSyncData();

      logger.info('Sync metadata fetched successfully', {
        notebookCount: syncData.notebooks.length,
        noteCount: syncData.notes.length,
        usn: syncData.usn
      });

      // 写入 SQLite（如果启用）
      if (config.features.useSqliteStorage) {
        try {
          storageService.upsertNotebooks(syncData.notebooks);
          storageService.upsertNotes(syncData.notes);
          storageService.setConfig('USN', syncData.usn.toString());
          storageService.setConfig('last_sync_at', new Date().toISOString());

          logger.info('Sync data saved to SQLite', {
            notebookCount: storageService.getNotebookCount(),
            noteCount: storageService.getNoteCount(),
            cachedCount: storageService.getCachedNoteCount()
          });
        } catch (dbErr) {
          logger.error('Failed to save sync data to SQLite', { error: dbErr.message });
          // 继续返回数据，不阻塞流程
        }
      }

      return success(res, {
        usn: syncData.usn,
        notebooks: syncData.notebooks,
        notes: syncData.notes,
        syncedAt: new Date().toISOString(),
        // 新增：缓存统计
        cachedCount: config.features.useSqliteStorage ? storageService.getCachedNoteCount() : 0
      });
    } catch (err) {
      // 处理 Evernote 错误
      const errorCode = err?.errorCode;
      const errorMessage = err?.message || 'Unknown error';

      logger.error('Failed to sync metadata', {
        errorCode,
        errorMessage
      });

      // 限流特殊处理
      if (errorCode === 19 || err.message?.includes('RATE_LIMIT_REACHED')) {
        return error(res, 'API 限流，请稍后重试', 429);
      }

      // 认证过期
      if (errorCode === 8 || errorCode === 9) {
        return error(res, '认证已过期，请重新登录', 401);
      }

      next(err);
    }
  }
}

module.exports = new SyncController();
```

- [ ] **Step 2: Commit**

```bash
git add server/controllers/sync.controller.js
git commit -m "feat: write sync data to SQLite when feature enabled"
```

---

## Task 8: 新增导出 API 端点

**Files:**
- Modify: `server/routes/export.js`

- [ ] **Step 1: 添加新的导出端点**

修改 `server/routes/export.js`，添加新端点：

```javascript
/**
 * 导出路由
 * 处理导出相关的 API 端点
 */

const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth.middleware');
const exportController = require('../controllers/export.controller');

// 应用认证中间件到所有路由
router.use(requireAuth);

// ==================== 新增端点（Phase 1） ====================

// POST /api/export/start - 启动导出任务（始终生成 ENEX）
router.post('/start', exportController.startExport.bind(exportController));

// GET /api/export/progress/:taskId - 获取导出进度
router.get('/progress/:taskId', exportController.getProgress.bind(exportController));

// POST /api/export/resume/:taskId - 恢复导出任务
router.post('/resume/:taskId', exportController.resumeExport.bind(exportController));

// GET /api/export/download/:taskId - 下载导出文件（支持 format 参数）
router.get('/download/:taskId', exportController.downloadExportByTask.bind(exportController));

// DELETE /api/export/task/:taskId - 删除导出任务
router.delete('/task/:taskId', exportController.deleteTask.bind(exportController));

// ==================== 现有端点 ====================

// POST /api/export/note/:guid - 导出单个笔记
router.post('/note/:guid', exportController.exportNote);

// POST /api/export/notebook/:guid - 导出整个笔记本
router.post('/notebook/:guid', exportController.exportNotebook);

// POST /api/export/batch - 多笔记本批量导出
router.post('/batch', exportController.exportBatch.bind(exportController));

// POST /api/export/notes - 按笔记列表批量导出
router.post('/notes', exportController.exportNotes.bind(exportController));

// GET /api/export/download - 打包下载导出目录（旧版）
router.get('/download', exportController.downloadExport);

module.exports = router;
```

- [ ] **Step 2: Commit**

```bash
git add server/routes/export.js
git commit -m "feat: add new export API endpoints for ENEX workflow"
```

---

## Task 9: 修改 export.controller.js 支持新流程

**Files:**
- Modify: `server/controllers/export.controller.js`

这是一个较大的修改，分多个步骤完成。

- [ ] **Step 1: 导入新服务和配置**

在 `server/controllers/export.controller.js` 开头添加导入：

```javascript
const path = require('path');
const archiver = require('archiver');
const fs = require('fs').promises;
const EvernoteService = require('../services/evernote');
const Converter = require('../services/converter');
const Downloader = require('../services/downloader');
const QueueService = require('../services/queue.service');
const exportTracker = require('../services/export-tracker');
const storageService = require('../services/storage.service');
const enexExporter = require('../services/enex-exporter');
const cacheService = require('../services/cache.service');
const config = require('../config/app.config');
const { success, error } = require('../utils/response');
const logger = require('../utils/logger');
const sanitize = require('sanitize-filename');
```

- [ ] **Step 2: 添加 startExport 方法**

在 ExportController 类中添加新方法：

```javascript
/**
 * 启动导出任务
 * POST /api/export/start
 */
async startExport(req, res, next) {
  try {
    const { notebookGuids, noteGuids } = req.body;

    if (!notebookGuids && !noteGuids) {
      return error(res, '请提供要导出的笔记本或笔记', 400);
    }

    logger.info('Starting export task', {
      notebookCount: notebookGuids?.length || 0,
      noteCount: noteGuids?.length || 0
    });

    // 检查是否有活跃任务（同时检查 SQLite 和 exportTracker）
    if (config.features.useSqliteStorage) {
      const activeTasks = storageService.getActiveExportTasks();
      if (activeTasks.length > 0) {
        return error(res, '已有导出任务正在进行，请等待完成或取消现有任务', 409);
      }
    } else {
      const activeTasks = exportTracker.getActiveTasks();
      if (activeTasks.length > 0) {
        return error(res, '已有导出任务正在进行，请等待完成或取消现有任务', 409);
      }
    }

    // 生成任务 ID
    const taskId = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    // 收集所有笔记信息
    const allNoteInfos = [];

    if (config.features.useSqliteStorage) {
      // 优先从 SQLite 查询笔记元数据，避免额外 API 调用
      if (notebookGuids && notebookGuids.length > 0) {
        for (const notebookGuid of notebookGuids) {
          const notes = storageService.getNotesByNotebook(notebookGuid);
          notes.forEach(note => {
            allNoteInfos.push({
              guid: note.guid,
              notebookGuid: note.notebook_guid,
              title: note.title
            });
          });
        }
      }

      if (noteGuids && noteGuids.length > 0) {
        // 从 SQLite 批量查询，而非逐个调 API
        const noteInfos = storageService.getNoteInfoByGuids(noteGuids);
        // SQLite 中可能没有的笔记，需要从 API 获取
        const foundGuids = new Set(noteInfos.map(n => n.guid));
        const missingGuids = noteGuids.filter(g => !foundGuids.has(g));

        noteInfos.forEach(note => {
          allNoteInfos.push({
            guid: note.guid,
            notebookGuid: note.notebook_guid,
            title: note.title
          });
        });

        // 对 SQLite 中没有的笔记，从 API 获取
        if (missingGuids.length > 0) {
          const evernoteService = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
          for (const noteGuid of missingGuids) {
            try {
              const note = await evernoteService.getNote(noteGuid, false);
              allNoteInfos.push({
                guid: noteGuid,
                notebookGuid: note.notebookGuid,
                title: note.title
              });
            } catch (err) {
              logger.warn('Failed to get note info', { noteGuid, error: err.message });
            }
          }
        }
      }
    } else {
      // 未启用 SQLite，从 API 获取
      const evernoteService = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);

      if (notebookGuids && notebookGuids.length > 0) {
        for (const notebookGuid of notebookGuids) {
          // 分页获取，避免大笔记本被截断
          let offset = 0;
          const pageSize = 100;
          while (true) {
            const notesResult = await evernoteService.getNotesInNotebook(notebookGuid, offset, pageSize);
            notesResult.notes?.forEach(note => {
              allNoteInfos.push({ guid: note.guid, notebookGuid, title: note.title });
            });
            if (!notesResult.notes || notesResult.notes.length < pageSize) break;
            offset += pageSize;
          }
        }
      }

      if (noteGuids && noteGuids.length > 0) {
        for (const noteGuid of noteGuids) {
          try {
            const evernoteService = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
            const note = await evernoteService.getNote(noteGuid, false);
            allNoteInfos.push({
              guid: noteGuid,
              notebookGuid: note.notebookGuid,
              title: note.title
            });
          } catch (err) {
            logger.warn('Failed to get note info', { noteGuid, error: err.message });
          }
        }
      }
    }

    const totalNotes = allNoteInfos.length;
    if (totalNotes === 0) {
      return error(res, '没有可导出的笔记', 400);
    }

    // 创建任务记录
    if (config.features.useSqliteStorage) {
      // 注意：不在 config 中存储明文 token，使用 req.auth 在会话中传递
      storageService.createExportTask(taskId, {
        notebookGuids: notebookGuids || [],
        noteGuids: noteGuids || []
      });
      storageService.addTaskNotes(taskId, allNoteInfos.map(n => n.guid));
      storageService.updateExportTask(taskId, { total: totalNotes, status: 'processing' });
    } else {
      // 使用旧的 exportTracker
      exportTracker.createTask(taskId, {
        type: 'enex-export',
        notebookGuids,
        noteGuids,
        total: totalNotes
      });
      exportTracker.updateTask(taskId, { status: 'processing', total: totalNotes });
    }

    // 异步处理导出
    this._processEnexExport(taskId, allNoteInfos, req.auth)
      .catch(err => {
        logger.error('ENEX export failed', { taskId, error: err.message });
        if (config.features.useSqliteStorage) {
          storageService.updateExportTask(taskId, { status: 'failed' });
        } else {
          exportTracker.updateTask(taskId, { status: 'failed', errors: [{ message: err.message }] });
        }
      });

    return success(res, { taskId, total: totalNotes, message: '导出任务已启动' });
  } catch (err) {
    logger.error('Failed to start export', { error: err.message });
    next(err);
  }
}
```

- [ ] **Step 3: 添加 _processEnexExport 内部方法**

继续添加内部处理方法：

```javascript
/**
 * 处理 ENEX 导出（内部方法）
 */
async _processEnexExport(taskId, noteInfos, auth) {
  logger.info('Processing ENEX export', { taskId, noteCount: noteInfos.length });

  const evernoteService = new EvernoteService(auth.token, auth.noteStoreUrl);

  // 按笔记本分组，空值保护
  const notesByNotebook = new Map();
  for (const noteInfo of noteInfos) {
    const nbGuid = noteInfo.notebookGuid || 'unfiled';
    if (!notesByNotebook.has(nbGuid)) {
      let notebookName = '未归档笔记';
      if (noteInfo.notebookGuid) {
        try {
          const notebook = await evernoteService.getNotebook(noteInfo.notebookGuid);
          notebookName = notebook.name;
        } catch (err) {
          logger.warn('Failed to get notebook name', { notebookGuid: noteInfo.notebookGuid, error: err.message });
          notebookName = noteInfo.notebookGuid;
        }
      }
      notesByNotebook.set(nbGuid, {
        notebook: { guid: nbGuid, name: notebookName },
        notes: []
      });
    }
    notesByNotebook.get(nbGuid).notes.push(noteInfo);
  }

  const results = { exported: 0, failed: 0, errors: [] };

  // 遍历每个笔记本，生成 ENEX
  for (const [notebookGuid, group] of notesByNotebook) {
    const notesWithContent = [];

    for (const noteInfo of group.notes) {
      try {
        const note = await evernoteService.getNoteWithResources(noteInfo.guid);

        // 缓存笔记（如果启用）
        if (config.features.useCache) {
          await cacheService.cacheEnml(noteInfo.guid, note.content);
          if (note.resources && note.resources.length > 0) {
            await cacheService.cacheResources(noteInfo.guid, note.resources);
          }
          storageService.updateNoteCacheStatus(
            noteInfo.guid,
            new Date().toISOString(),
            cacheService.getNoteCachePaths(noteInfo.guid).enmlPath
          );
        }

        notesWithContent.push(note);
        results.exported++;

        // 更新任务状态
        if (config.features.useSqliteStorage) {
          storageService.updateTaskNoteStatus(taskId, noteInfo.guid, 'exported');
        }

        await this.delay(config.api.requestInterval);
      } catch (err) {
        results.failed++;
        results.errors.push({ guid: noteInfo.guid, error: err.message });

        if (config.features.useSqliteStorage) {
          storageService.updateTaskNoteStatus(taskId, noteInfo.guid, 'failed', err.message);
        }

        logger.warn('Failed to export note', { noteGuid: noteInfo.guid, error: err.message });
      }
    }

    // 生成 ENEX 文件
    if (notesWithContent.length > 0) {
      await enexExporter.exportNotebook(taskId, group.notebook, notesWithContent);
    }
  }

  // 更新任务完成状态（一次性更新计数，避免并发问题）
  if (config.features.useSqliteStorage) {
    storageService.updateExportTask(taskId, {
      status: 'completed',
      exported_count: results.exported,
      failed_count: results.failed
    });
  } else {
    exportTracker.updateTask(taskId, {
      status: 'completed',
      success: results.exported,
      errors: results.errors
    });
  }

  logger.info('ENEX export completed', {
    taskId,
    exported: results.exported,
    failed: results.failed
  });
}
```

- [ ] **Step 4: 添加 downloadExportByTask 方法**

添加下载方法：

```javascript
/**
 * 按任务 ID 下载导出文件
 * GET /api/export/download/:taskId?format=enex|markdown
 */
async downloadExportByTask(req, res, next) {
  try {
    const { taskId } = req.params;
    const { format = 'enex' } = req.query;

    logger.info('Downloading export', { taskId, format });

    // 获取任务信息
    const task = config.features.useSqliteStorage
      ? storageService.getExportTask(taskId)
      : exportTracker.getTask(taskId);

    if (!task) {
      return error(res, '任务不存在', 404);
    }

    if (task.status !== 'completed') {
      return error(res, '任务尚未完成', 400);
    }

    const taskDir = path.join(enexExporter.getExportDir(), taskId);

    if (format === 'enex') {
      // 直接打包 ENEX 文件
      return await this._zipAndSend(res, taskDir, `export-${taskId}.zip`);
    } else if (format === 'markdown') {
      // Phase 2 实现 Yarle 转换，当前返回 503 + fallbackUrl
      return res.status(503).json({
        success: false,
        message: 'Markdown 转换暂未实现，请下载 ENEX 格式',
        fallbackUrl: `/api/export/download/${taskId}?format=enex`
      });
    }

    return error(res, '不支持的导出格式', 400);
  } catch (err) {
    logger.error('Failed to download export', { taskId: req.params.taskId, error: err.message });
    next(err);
  }
}

/**
 * 打包目录并发送
 */
async _zipAndSend(res, dirPath, zipName) {
  const stat = await fs.stat(dirPath);
  if (!stat.isDirectory()) {
    throw new Error('导出目录不存在');
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(zipName)}"`);

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.pipe(res);
  // 使用 false 作为目录名前缀，避免 ZIP 内多一层目录
  archive.directory(dirPath, false);
  await archive.finalize();

  logger.info('Export downloaded', { path: dirPath });
}
```

- [ ] **Step 5: 添加 resumeExport 方法**

添加恢复方法：

```javascript
/**
 * 恢复导出任务
 * POST /api/export/resume/:taskId
 */
async resumeExport(req, res, next) {
  try {
    const { taskId } = req.params;

    logger.info('Resuming export task', { taskId });

    // 获取任务信息
    const task = config.features.useSqliteStorage
      ? storageService.getExportTask(taskId)
      : exportTracker.getTask(taskId);

    if (!task) {
      return error(res, '任务不存在', 404);
    }

    if (task.status !== 'paused') {
      return error(res, '任务状态不允许恢复', 400);
    }

    // 获取待处理的笔记（含笔记本信息，用于按笔记本分组）
    let noteInfos = [];
    if (config.features.useSqliteStorage) {
      // 使用 JOIN 查询获取 notebookGuid
      const pendingNotes = storageService.getPendingTaskNotesWithNotebook(taskId);
      noteInfos = pendingNotes.map(p => ({
        guid: p.note_guid,
        notebookGuid: p.notebook_guid || 'unfiled',
        title: p.title || ''
      }));
    }

    if (noteInfos.length === 0) {
      return success(res, { taskId, message: '任务已完成，无需恢复' });
    }

    // 使用当前请求的 auth（不存储明文 token）
    const auth = req.auth;

    // 更新状态为 processing
    if (config.features.useSqliteStorage) {
      storageService.updateExportTask(taskId, { status: 'processing' });
    }

    // 异步继续导出
    this._processEnexExport(taskId, noteInfos, auth)
      .catch(err => {
        logger.error('Resume export failed', { taskId, error: err.message });
        if (config.features.useSqliteStorage) {
          storageService.updateExportTask(taskId, { status: 'failed' });
        }
      });

    return success(res, { taskId, remaining: noteInfos.length, message: '任务已恢复' });
  } catch (err) {
    logger.error('Failed to resume export', { taskId: req.params.taskId, error: err.message });
    next(err);
  }
}
```

- [ ] **Step 6: 修改 getProgress 方法适配新格式**

修改现有的 `getProgress` 方法，使其在 SQLite 模式下返回新格式：

```javascript
/**
 * 获取导出进度
 * GET /api/export/progress/:taskId
 */
async getProgress(req, res, next) {
  try {
    const { taskId } = req.params;

    if (config.features.useSqliteStorage) {
      const task = storageService.getExportTask(taskId);
      if (!task) {
        return error(res, '任务不存在', 404);
      }

      // 获取各状态的笔记计数
      const pendingCount = storageService.db.prepare(
        'SELECT COUNT(*) as count FROM export_task_notes WHERE task_id = ? AND status = ?'
      ).get(taskId, 'pending').count;

      const taskConfig = JSON.parse(task.config || '{}');

      return success(res, {
        taskId: task.id,
        status: task.status,
        total: task.total,
        exportedCount: task.exported_count,
        failedCount: task.failed_count,
        pendingCount,
        createdAt: task.created_at,
        updatedAt: task.updated_at
      });
    }

    // 旧格式（exportTracker）
    const task = exportTracker.getTask(taskId);
    if (!task) {
      return error(res, '任务不存在', 404);
    }

    return success(res, {
      taskId: task.id,
      status: task.status,
      total: task.total,
      exportedCount: task.success || 0,
      failedCount: task.errors?.length || 0,
      progress: task.progress,
      errors: task.errors
    });
  } catch (err) {
    logger.error('Failed to get progress', { taskId: req.params.taskId, error: err.message });
    next(err);
  }
}
```

- [ ] **Step 7: 添加 deleteExportTask 方法**

添加删除任务方法：

```javascript
/**
 * 删除导出任务
 * DELETE /api/tasks/:taskId
 */
async deleteTask(req, res, next) {
  try {
    const { taskId } = req.params;

    if (config.features.useSqliteStorage) {
      const task = storageService.getExportTask(taskId);
      if (!task) {
        return error(res, '任务不存在', 404);
      }

      // 清理导出产物
      await enexExporter.cleanupTask(taskId);
      // 删除数据库记录（含 export_task_notes 关联）
      storageService.deleteExportTask(taskId);
    } else {
      const task = exportTracker.getTask(taskId);
      if (!task) {
        return error(res, '任务不存在', 404);
      }
      exportTracker.deleteTask(taskId);
    }

    return success(res, { taskId, message: '任务已删除' });
  } catch (err) {
    logger.error('Failed to delete task', { taskId: req.params.taskId, error: err.message });
    next(err);
  }
}
```

- [ ] **Step 8: Commit**

```bash
git add server/controllers/export.controller.js
git commit -m "feat: add ENEX export workflow methods to export controller"
```

---

## Task 10: 验证和测试

**Files:**
- 无文件修改，手动测试验证

- [ ] **Step 1: 启动服务器**

```bash
npm start
```

Expected: Server running on port 3000

- [ ] **Step 2: 验证 SQLite 初始化**

检查 `cache/storage.db` 文件是否创建（当 feature flag 启用时）：

修改 `server/config/app.config.js` 临时启用 feature flag：

```javascript
features: {
  useSqliteStorage: true,
  useEnexExport: true,
  useCache: true,
  useYarleConversion: false
}
```

重启服务器，验证：
- `cache/storage.db` 文件存在
- 日志输出 "StorageService initialized"

- [ ] **Step 3: 验证同步数据写入**

调用同步 API（需认证）：

```bash
curl -X POST http://localhost:3000/api/sync/metadata \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json"
```

Expected: 返回 notebooks、notes、cachedCount

- [ ] **Step 4: 恢复 feature flags 为关闭状态**

修改 `server/config/app.config.js`：

```javascript
features: {
  useSqliteStorage: false,
  useEnexExport: false,
  useCache: false,
  useYarleConversion: false
}
```

- [ ] **Step 5: Commit 最终版本**

```bash
git add server/config/app.config.js
git commit -m "chore: disable feature flags for production safety"
```

---

## 自检清单

实现完成后请验证：

1. **SQLite 存储层**
   - `cache/storage.db` 创建成功
   - WAL 模式启用（可通过 `PRAGMA journal_mode` 验证）
   - 表结构正确创建（config、notebooks、notes、export_tasks、export_task_notes）
   - `idx_notes_uncached` 部分索引已创建
   - `upsertNotes` 使用 ON CONFLICT，不会清空 cached_at/enml_path
   - `updateExportTask` 拒绝非法字段

2. **ENEX 导出器**
   - `enexExporter.exportNotebook()` 生成有效 ENEX 文件
   - XML 格式符合 Evernote ENEX DTD
   - 资源正确嵌入为 Base64
   - CDATA 中 `]]>` 被正确转义
   - `getExportDir()` 方法替代直接访问 `exportDir` 属性

3. **缓存服务**
   - GUID 分片目录结构正确（`cache/notes/{prefix}/{guid}/`）
   - ENML 和资源文件正确存储
   - `validateCache` 使用 MD5（非 SHA-256）匹配 Evernote EDAM 协议

4. **API 端点**
   - `/api/export/start` 返回 taskId，优先从 SQLite 查询笔记元数据
   - `/api/export/progress/:taskId` 返回新格式（exportedCount, failedCount, pendingCount）
   - `/api/export/download/:taskId?format=enex` 返回 ZIP 文件
   - `/api/export/download/:taskId?format=markdown` 返回 503 + fallbackUrl
   - `/api/export/resume/:taskId` 使用 JOIN 查询获取 notebookGuid
   - `/api/export/task/:taskId` DELETE 删除任务及产物
   - 并发任务检查同时覆盖 SQLite 和 exportTracker

5. **Feature Flags**
   - 关闭时使用原有流程
   - 启用时使用新 SQLite 流程
   - 无副作用（关闭后原有功能正常）
   - `useYarleConversion` flag 已添加（Phase 2 使用）

6. **安全**
   - 不在 export_tasks.config 中存储明文 token
   - `updateExportTask` 有字段白名单校验
   - `cache/` 目录已加入 .gitignore