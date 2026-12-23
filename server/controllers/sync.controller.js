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
   * 读取本地 SQLite 缓存的笔记本与笔记元数据
   * 不调用印象笔记 API，用于页面打开时秒开列表
   * GET /api/sync/cached
   */
  async getCached(req, res, next) {
    try {
      if (!config.features.useSqliteStorage) {
        return success(res, { notebooks: [], notes: [], usn: 0, syncedAt: null });
      }

      const notebooks = storageService.getActiveNotebooks().map(nb => ({
        guid: nb.guid,
        name: nb.name,
        stack: nb.stack || null,
        isDefault: !!nb.is_default
      }));
      const notes = storageService.getAllActiveNotes().map(note => ({
        guid: note.guid,
        title: note.title,
        notebookGuid: note.notebook_guid,
        created: note.created,
        updated: note.updated
      }));
      const usn = Number(storageService.getConfig('USN') || 0);
      const syncedAt = storageService.getConfig('last_sync_at') || null;

      return success(res, { notebooks, notes, usn, syncedAt });
    } catch (err) {
      logger.error('Failed to read cached metadata', { error: err.message });
      next(err);
    }
  }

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
        deletedCount: syncData.deletedCount || 0,
        usn: syncData.usn
      });

      // 写入 SQLite（如果启用）
      if (config.features.useSqliteStorage) {
        try {
          // 每次同步都是全量快照：先停用旧记录，再写入本次返回的活跃数据。
          // 回收站笔记（deleted）与已彻底删除（expunged）的笔记/笔记本都不在快照里，会被置为非活跃。
          storageService.replaceActiveNotebooks(syncData.notebooks);
          storageService.replaceActiveNotes(syncData.notes);
          storageService.setConfig('USN', syncData.usn.toString());
          storageService.setConfig('last_sync_at', new Date().toISOString());

          const stats = storageService.getStorageStats();
          logger.info('Sync data saved to SQLite', {
            notebookCount: stats.totalNotebooks,
            noteCount: stats.totalNotes,
            cachedCount: stats.cachedNotes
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