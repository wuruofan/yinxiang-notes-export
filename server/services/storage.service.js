/**
 * Storage Service - SQLite 操作单例服务
 *
 * 功能：
 * - SQLite 单例连接，WAL 模式
 * - 表结构管理：config, notebooks, notes, export_tasks, export_task_notes
 * - CRUD 操作
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// 数据库文件路径（支持通过环境变量覆盖，便于测试隔离）
const DB_DIR = path.join(__dirname, '../../cache');
const DB_PATH = process.env.STORAGE_DB_PATH || path.join(DB_DIR, 'storage.db');

// 单例实例
let db = null;

/**
 * 初始化数据库连接
 * - 创建目录（如不存在）
 * - 启用 WAL 模式
 * - 创建表结构
 */
function init() {
  if (db) {
    return db;
  }

  // 确保目录存在
  const dbDir = path.dirname(DB_PATH);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  // 创建连接
  db = new Database(DB_PATH);

  // 启用 WAL 模式和设置超时
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  // 创建表结构
  createTables();

  return db;
}

/**
 * 创建表结构
 */
function createTables() {
  // 同步状态配置表
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      name TEXT PRIMARY KEY,
      value TEXT
    )
  `);

  // 笔记本表
  db.exec(`
    CREATE TABLE IF NOT EXISTS notebooks (
      guid TEXT PRIMARY KEY,
      name TEXT,
      stack TEXT,
      is_default BOOLEAN DEFAULT 0,
      updated INTEGER,
      is_active BOOLEAN DEFAULT 1
    )
  `);

  // 笔记表
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      guid TEXT PRIMARY KEY,
      title TEXT,
      notebook_guid TEXT,
      is_active BOOLEAN DEFAULT 1,
      created INTEGER,
      updated INTEGER,
      content_hash TEXT,
      content_length INTEGER,
      cached_at DATETIME,
      enml_path TEXT
    )
  `);

  // 部分索引：快速查找待缓存笔记
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_notes_uncached
    ON notes(cached_at)
    WHERE cached_at IS NULL
  `);

  // 笔记-笔记本索引
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_notes_notebook
    ON notes(notebook_guid, is_active)
  `);

  // 导出任务表
  db.exec(`
    CREATE TABLE IF NOT EXISTS export_tasks (
      id TEXT PRIMARY KEY,
      status TEXT,
      total INTEGER,
      exported_count INTEGER DEFAULT 0,
      failed_count INTEGER DEFAULT 0,
      created_at DATETIME,
      updated_at DATETIME,
      config TEXT
    )
  `);

  // 导出任务-笔记关联表
  db.exec(`
    CREATE TABLE IF NOT EXISTS export_task_notes (
      task_id TEXT NOT NULL,
      note_guid TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      error_message TEXT,
      PRIMARY KEY (task_id, note_guid),
      FOREIGN KEY (task_id) REFERENCES export_tasks(id)
    )
  `);

  // 任务-笔记状态索引
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_etn_status
    ON export_task_notes(task_id, status)
  `);
}

/**
 * 关闭数据库连接
 */
function close() {
  if (db) {
    db.close();
    db = null;
  }
}

// ==================== Config 操作 ====================

/**
 * 获取配置值
 * @param {string} name - 配置名称
 * @returns {string|null} 配置值
 */
function getConfig(name) {
  const row = db.prepare('SELECT value FROM config WHERE name = ?').get(name);
  return row ? row.value : null;
}

/**
 * 设置配置值
 * @param {string} name - 配置名称
 * @param {string} value - 配置值
 */
function setConfig(name, value) {
  db.prepare(`
    INSERT INTO config (name, value)
    VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET value = excluded.value
  `).run(name, value);
}

/**
 * 获取所有配置
 * @returns {Object} 配置对象
 */
function getAllConfig() {
  const rows = db.prepare('SELECT name, value FROM config').all();
  return rows.reduce((acc, row) => {
    acc[row.name] = row.value;
    return acc;
  }, {});
}

// ==================== Notebook 操作 ====================

/**
 * 批量 upsert 笔记本
 * @param {Array} notebooks - 笔记本数组
 */
function upsertNotebooks(notebooks) {
  const stmt = db.prepare(`
    INSERT INTO notebooks (guid, name, stack, is_default, updated, is_active)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(guid) DO UPDATE SET
      name = excluded.name,
      stack = excluded.stack,
      is_default = excluded.is_default,
      updated = excluded.updated,
      is_active = 1
  `);

  const insertMany = db.transaction((items) => {
    for (const nb of items) {
      stmt.run(
        nb.guid,
        nb.name,
        nb.stack || null,
        nb.isDefault ? 1 : 0,
        nb.serviceUpdated || null  // 使用毫秒时间戳，而非 USN
      );
    }
  });

  insertMany(notebooks);
}

/**
 * 全量同步写入笔记本：先停用所有旧记录，再写入本次同步到的笔记本
 * 同步块不返回已彻底删除（expunged）的笔记本，全量快照里消失的即视为删除
 * @param {Array} notebooks - 本次全量同步返回的笔记本数组
 */
function replaceActiveNotebooks(notebooks) {
  const run = db.transaction((items) => {
    deactivateAllNotebooks();
    upsertNotebooks(items);
  });
  run(notebooks);
}

/**
 * 获取所有活跃笔记本
 * @returns {Array} 笔记本数组
 */
function getActiveNotebooks() {
  return db.prepare('SELECT * FROM notebooks WHERE is_active = 1 ORDER BY name').all();
}

/**
 * 根据 GUID 获取笔记本
 * @param {string} guid - 笔记本 GUID
 * @returns {Object|null} 笔记本对象
 */
function getNotebookByGuid(guid) {
  return db.prepare('SELECT * FROM notebooks WHERE guid = ?').get(guid);
}

/**
 * 标记笔记本为非活跃（删除）
 * @param {string} guid - 笔记本 GUID
 */
function deactivateNotebook(guid) {
  db.prepare('UPDATE notebooks SET is_active = 0 WHERE guid = ?').run(guid);
}

/**
 * 标记所有笔记本为非活跃（用于全量同步）
 */
function deactivateAllNotebooks() {
  db.prepare('UPDATE notebooks SET is_active = 0').run();
}

// ==================== Note 操作 ====================

/**
 * 批量 upsert 笔记
 * 仅当 content_hash 变化时清除 cached_at/enml_path
 * @param {Array} notes - 笔记数组
 */
function upsertNotes(notes) {
  const stmt = db.prepare(`
    INSERT INTO notes (guid, title, notebook_guid, is_active, created, updated, content_hash, content_length, cached_at, enml_path)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, NULL, NULL)
    ON CONFLICT(guid) DO UPDATE SET
      title = excluded.title,
      notebook_guid = excluded.notebook_guid,
      is_active = 1,
      created = excluded.created,
      updated = excluded.updated,
      content_hash = excluded.content_hash,
      content_length = excluded.content_length,
      cached_at = CASE
        WHEN notes.content_hash IS DISTINCT FROM excluded.content_hash THEN NULL
        ELSE notes.cached_at
      END,
      enml_path = CASE
        WHEN notes.content_hash IS DISTINCT FROM excluded.content_hash THEN NULL
        ELSE notes.enml_path
      END
  `);

  const insertMany = db.transaction((items) => {
    for (const n of items) {
      stmt.run(
        n.guid,
        n.title,
        n.notebookGuid,
        n.created || null,
        n.updated || null,
        n.contentHash || null,
        n.contentLength || null
      );
    }
  });

  insertMany(notes);
}

/**
 * 全量同步写入笔记：先停用所有旧记录，再写入本次同步到的活跃笔记
 * 这样已进回收站、已彻底删除或不再存在于同步结果中的记录会被置为非活跃
 * @param {Array} notes - 活跃笔记数组
 */
function replaceActiveNotes(notes) {
  const run = db.transaction((items) => {
    deactivateAllNotes();
    upsertNotes(items);
  });
  run(notes);
}

/**
 * 根据 GUID 获取笔记
 * @param {string} guid - 笔记 GUID
 * @returns {Object|null} 笔记对象
 */
function getNoteByGuid(guid) {
  return db.prepare('SELECT * FROM notes WHERE guid = ?').get(guid);
}

/**
 * 批量获取笔记信息
 * @param {Array<string>} guids - 笔记 GUID 数组
 * @returns {Array} 笔记数组
 */
function getNoteInfoByGuids(guids) {
  if (!guids || guids.length === 0) return [];

  const placeholders = guids.map(() => '?').join(',');
  return db.prepare(`SELECT * FROM notes WHERE guid IN (${placeholders})`).all(...guids);
}

/**
 * 获取笔记本下的所有活跃笔记
 * @param {string} notebookGuid - 笔记本 GUID
 * @returns {Array} 笔记数组
 */
function getNotesByNotebook(notebookGuid) {
  return db.prepare('SELECT * FROM notes WHERE notebook_guid = ? AND is_active = 1 ORDER BY updated DESC').all(notebookGuid);
}

/**
 * 获取所有活跃笔记
 * @returns {Array} 笔记数组
 */
function getAllActiveNotes() {
  return db.prepare('SELECT * FROM notes WHERE is_active = 1 ORDER BY updated DESC').all();
}

/**
 * 获取未缓存的笔记数量
 * @returns {number} 未缓存笔记数量
 */
function getUncachedNoteCount() {
  const row = db.prepare('SELECT COUNT(*) as count FROM notes WHERE is_active = 1 AND cached_at IS NULL').get();
  return row.count;
}

/**
 * 获取已缓存的笔记数量
 * @returns {number} 已缓存笔记数量
 */
function getCachedNoteCount() {
  const row = db.prepare('SELECT COUNT(*) as count FROM notes WHERE is_active = 1 AND cached_at IS NOT NULL').get();
  return row.count;
}

/**
 * 更新笔记缓存状态
 * @param {string} guid - 笔记 GUID
 * @param {string} enmlPath - ENML 文件路径
 * @param {string} contentHash - 内容哈希
 */
function updateNoteCacheStatus(guid, enmlPath, contentHash) {
  db.prepare(`
    UPDATE notes
    SET cached_at = datetime('now'), enml_path = ?, content_hash = ?
    WHERE guid = ?
  `).run(enmlPath, contentHash, guid);
}

/**
 * 清除笔记缓存状态
 * @param {string} guid - 笔记 GUID
 */
function clearNoteCacheStatus(guid) {
  db.prepare('UPDATE notes SET cached_at = NULL, enml_path = NULL WHERE guid = ?').run(guid);
}

/**
 * 标记笔记为非活跃（删除）
 * @param {string} guid - 笔记 GUID
 */
function deactivateNote(guid) {
  db.prepare('UPDATE notes SET is_active = 0 WHERE guid = ?').run(guid);
}

/**
 * 标记所有笔记为非活跃（用于全量同步）
 */
function deactivateAllNotes() {
  db.prepare('UPDATE notes SET is_active = 0').run();
}

// ==================== Export Task 操作 ====================

/**
 * 创建导出任务
 * @param {Object} task - 任务对象
 * @returns {Object} 创建的任务
 */
function createExportTask(task) {
  db.prepare(`
    INSERT INTO export_tasks (id, status, total, exported_count, failed_count, created_at, updated_at, config)
    VALUES (?, 'pending', ?, 0, 0, datetime('now'), datetime('now'), ?)
  `).run(task.id, task.total, JSON.stringify(task.config || {}));

  return getExportTask(task.id);
}

/**
 * 获取导出任务
 * @param {string} taskId - 任务 ID
 * @returns {Object|null} 任务对象
 */
function getExportTask(taskId) {
  const task = db.prepare('SELECT * FROM export_tasks WHERE id = ?').get(taskId);
  if (task && task.config) {
    task.config = JSON.parse(task.config);
  }
  return task;
}

/**
 * 更新导出任务
 * 仅允许更新白名单字段：status, total, exported_count, failed_count
 * @param {string} taskId - 任务 ID
 * @param {Object} updates - 更新字段
 */
function updateExportTask(taskId, updates) {
  const allowedFields = ['status', 'total', 'exported_count', 'failed_count'];
  const setClauses = [];
  const values = [];

  for (const [key, value] of Object.entries(updates)) {
    if (!allowedFields.includes(key)) {
      throw new Error(`Invalid field: ${key}. Allowed fields: ${allowedFields.join(', ')}`);
    }
    setClauses.push(`${key} = ?`);
    values.push(value);
  }

  if (setClauses.length === 0) {
    return;
  }

  setClauses.push("updated_at = datetime('now')");
  values.push(taskId);

  db.prepare(`UPDATE export_tasks SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
}

/**
 * 获取所有任务
 * @returns {Array} 任务数组
 */
function getAllExportTasks() {
  const tasks = db.prepare('SELECT * FROM export_tasks ORDER BY created_at DESC').all();
  return tasks.map(task => {
    if (task.config) {
      task.config = JSON.parse(task.config);
    }
    return task;
  });
}

/**
 * 删除导出任务
 * @param {string} taskId - 任务 ID
 */
function deleteExportTask(taskId) {
  // 先删除关联的 export_task_notes
  db.prepare('DELETE FROM export_task_notes WHERE task_id = ?').run(taskId);
  // 再删除任务
  db.prepare('DELETE FROM export_tasks WHERE id = ?').run(taskId);
}

// ==================== Export Task Notes 操作 ====================

/**
 * 批量添加任务笔记
 * @param {string} taskId - 任务 ID
 * @param {Array<string>} noteGuids - 笔记 GUID 数组
 */
function addTaskNotes(taskId, noteGuids) {
  // 使用 OR IGNORE：同一笔记可能被 startExport 和缺失笔记回退路径重复加入，不应因此失败
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO export_task_notes (task_id, note_guid, status)
    VALUES (?, ?, 'pending')
  `);

  const insertMany = db.transaction((items) => {
    for (const noteGuid of items) {
      stmt.run(taskId, noteGuid);
    }
  });

  insertMany(noteGuids);
}

/**
 * 获取任务中待处理的笔记
 * @param {string} taskId - 任务 ID
 * @returns {Array} 笔记 GUID 数组
 */
function getPendingTaskNotes(taskId) {
  const rows = db.prepare(`
    SELECT note_guid FROM export_task_notes
    WHERE task_id = ? AND status = 'pending'
  `).all(taskId);
  return rows.map(r => r.note_guid);
}

/**
 * 获取任务中待处理的笔记（包含笔记本信息）
 * @param {string} taskId - 任务 ID
 * @returns {Array} 笔记数组（包含 notebook_guid）
 */
function getPendingTaskNotesWithNotebook(taskId) {
  return db.prepare(`
    SELECT etn.note_guid, n.title, n.notebook_guid, n.created, n.updated
    FROM export_task_notes etn
    LEFT JOIN notes n ON etn.note_guid = n.guid
    WHERE etn.task_id = ? AND etn.status = 'pending'
  `).all(taskId);
}

/**
 * 更新任务笔记状态
 * @param {string} taskId - 任务 ID
 * @param {string} noteGuid - 笔记 GUID
 * @param {string} status - 状态 (exported, failed)
 * @param {string} errorMessage - 错误信息（可选）
 */
function updateTaskNoteStatus(taskId, noteGuid, status, errorMessage = null) {
  db.prepare(`
    UPDATE export_task_notes
    SET status = ?, error_message = ?
    WHERE task_id = ? AND note_guid = ?
  `).run(status, errorMessage, taskId, noteGuid);
}

/**
 * 获取任务笔记统计
 * @param {string} taskId - 任务 ID
 * @returns {Object} 统计信息 { pending, exported, failed }
 */
function getTaskNoteStats(taskId) {
  const rows = db.prepare(`
    SELECT status, COUNT(*) as count
    FROM export_task_notes
    WHERE task_id = ?
    GROUP BY status
  `).all(taskId);

  const stats = { pending: 0, exported: 0, failed: 0 };
  for (const row of rows) {
    stats[row.status] = row.count;
  }
  return stats;
}

/**
 * 获取任务失败笔记
 * @param {string} taskId - 任务 ID
 * @returns {Array} 失败笔记数组
 */
function getFailedTaskNotes(taskId) {
  return db.prepare(`
    SELECT note_guid, error_message
    FROM export_task_notes
    WHERE task_id = ? AND status = 'failed'
  `).all(taskId);
}

// ==================== 统计信息 ====================

/**
 * 获取存储统计信息
 * @returns {Object} 统计信息
 */
function getStorageStats() {
  const noteCount = db.prepare('SELECT COUNT(*) as count FROM notes WHERE is_active = 1').get().count;
  const notebookCount = db.prepare('SELECT COUNT(*) as count FROM notebooks WHERE is_active = 1').get().count;
  const cachedCount = db.prepare('SELECT COUNT(*) as count FROM notes WHERE is_active = 1 AND cached_at IS NOT NULL').get().count;
  const uncachedCount = noteCount - cachedCount;

  return {
    totalNotes: noteCount,
    totalNotebooks: notebookCount,
    cachedNotes: cachedCount,
    uncachedNotes: uncachedCount
  };
}

// 导出单例服务
module.exports = {
  init,
  close,
  // Config
  getConfig,
  setConfig,
  getAllConfig,
  // Notebooks
  upsertNotebooks,
  replaceActiveNotebooks,
  getActiveNotebooks,
  getNotebookByGuid,
  deactivateNotebook,
  deactivateAllNotebooks,
  // Notes
  upsertNotes,
  replaceActiveNotes,
  getNoteByGuid,
  getNoteInfoByGuids,
  getNotesByNotebook,
  getAllActiveNotes,
  getUncachedNoteCount,
  getCachedNoteCount,
  updateNoteCacheStatus,
  clearNoteCacheStatus,
  deactivateNote,
  deactivateAllNotes,
  // Export Tasks
  createExportTask,
  getExportTask,
  updateExportTask,
  getAllExportTasks,
  deleteExportTask,
  // Export Task Notes
  addTaskNotes,
  getPendingTaskNotes,
  getPendingTaskNotesWithNotebook,
  updateTaskNoteStatus,
  getTaskNoteStats,
  getFailedTaskNotes,
  // Stats
  getStorageStats
};