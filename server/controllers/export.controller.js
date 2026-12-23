/**
 * 导出控制器
 * 处理笔记和笔记本的导出操作
 */

const path = require('path');
const fs = require('fs').promises;
const EvernoteService = require('../services/evernote');
const Converter = require('../services/converter');
const Downloader = require('../services/downloader');
const QueueService = require('../services/queue.service');
const exportTracker = require('../services/export-tracker');
const storageService = require('../services/storage.service');
const enexExporter = require('../services/enex-exporter');
const markdownExporter = require('../services/markdown-exporter');
const cacheService = require('../services/cache.service');
const { success, error } = require('../utils/response');
const logger = require('../utils/logger');
const sanitize = require('sanitize-filename');
const config = require('../config/app.config');

// 导出目录
const EXPORTS_DIR = path.join(__dirname, '../../exports');

// 确保导出目录存在
async function ensureExportsDir() {
  try {
    await fs.mkdir(EXPORTS_DIR, { recursive: true });
  } catch (err) {
    // 目录已存在
  }
}

// 生成带 frontmatter 的 Markdown
function generateMarkdown(note, content) {
  const frontmatter = [
    '---',
    `title: "${note.title.replace(/"/g, '\\"')}"`,
    `created: ${new Date(note.created).toISOString()}`,
    `updated: ${new Date(note.updated).toISOString()}`,
    `source: yinxiang`,
    '---',
    ''
  ].join('\n');

  return frontmatter + content;
}

class ExportController {
  /**
   * archiver 8 为 ESM 且只导出类，动态加载并按需缓存 ZipArchive
   */
  static loadZipArchive() {
    if (!ExportController._zipArchivePromise) {
      ExportController._zipArchivePromise = import('archiver').then(m => m.ZipArchive);
    }
    return ExportController._zipArchivePromise;
  }
  constructor() {
    // 初始化任务队列
    this.queue = new QueueService({
      concurrency: config.queue.concurrency,
      timeout: config.queue.timeout
    });
  }

  /**
   * 导出单个笔记
   * POST /api/export/note/:guid
   */
  async exportNote(req, res, next) {
    let tempService = null;

    try {
      const { guid } = req.params;
      const { imageFormat = 'obsidian' } = req.body;

      logger.info('Exporting note', { noteGuid: guid, imageFormat });

      tempService = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
      const converter = new Converter({ imageFormat });
      const downloader = new Downloader(tempService);

      // 获取笔记完整信息
      const note = await tempService.getNoteWithResources(guid);
      const notebook = await tempService.getNotebook(note.notebookGuid);

      // 创建导出目录
      await ensureExportsDir();
      const notebookDir = sanitize(notebook.name);
      const noteDir = sanitize(note.title);
      const exportPath = path.join(EXPORTS_DIR, notebookDir, noteDir);

      await fs.mkdir(exportPath, { recursive: true });
      await fs.mkdir(path.join(exportPath, 'images'), { recursive: true });
      await fs.mkdir(path.join(exportPath, 'attachments'), { recursive: true });

      // 下载资源
      const resourceMap = await downloader.downloadResources(note.resources || [], exportPath);

      // 转换为 Markdown
      const result = converter.convert(note.content, resourceMap, note.title);
      const markdown = generateMarkdown(note, result.markdown);

      // 写入文件
      const mdPath = path.join(exportPath, `${sanitize(note.title)}.md`);
      await fs.writeFile(mdPath, markdown, 'utf-8');

      logger.info('Note exported successfully', { noteGuid: guid, exportPath });

      return success(res, {
        message: '导出成功',
        path: exportPath,
        files: {
          markdown: mdPath,
          images: result.images,
          attachments: result.attachments
        }
      });
    } catch (err) {
      logger.error('Failed to export note', {
        noteGuid: req.params.guid,
        error: err.message
      });
      next(err);
    }
  }

  /**
   * 导出整个笔记本
   * POST /api/export/notebook/:guid
   */
  async exportNotebook(req, res, next) {
    let tempService = null;

    try {
      const { guid } = req.params;
      const { imageFormat = 'obsidian' } = req.body;

      logger.info('Exporting notebook', { notebookGuid: guid, imageFormat });

      tempService = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
      const converter = new Converter({ imageFormat });
      const downloader = new Downloader(tempService);

      // 获取笔记本信息
      const notebook = await tempService.getNotebook(guid);
      const notesResult = await tempService.getNotesInNotebook(guid, 0, 1000);

      await ensureExportsDir();
      const notebookDir = sanitize(notebook.name);
      const exportBasePath = path.join(EXPORTS_DIR, notebookDir);
      await fs.mkdir(exportBasePath, { recursive: true });

      const exportedNotes = [];
      const errors = [];

      for (let i = 0; i < notesResult.notes.length; i++) {
        const noteMeta = notesResult.notes[i];
        try {
          // 获取完整笔记
          const note = await tempService.getNoteWithResources(noteMeta.guid);
          const noteDir = sanitize(note.title);
          const exportPath = path.join(exportBasePath, noteDir);

          await fs.mkdir(exportPath, { recursive: true });
          await fs.mkdir(path.join(exportPath, 'images'), { recursive: true });
          await fs.mkdir(path.join(exportPath, 'attachments'), { recursive: true });

          // 下载资源
          const resourceMap = await downloader.downloadResources(note.resources || [], exportPath);

          // 转换
          const result = converter.convert(note.content, resourceMap, note.title);
          const markdown = generateMarkdown(note, result.markdown);

          // 写入
          const mdPath = path.join(exportPath, `${sanitize(note.title)}.md`);
          await fs.writeFile(mdPath, markdown, 'utf-8');

          exportedNotes.push({
            guid: note.guid,
            title: note.title,
            path: exportPath
          });

          // 控制请求频率
          if (i < notesResult.notes.length - 1) {
            await this.delay(config.api.requestInterval);
          }
        } catch (err) {
          errors.push({
            guid: noteMeta.guid,
            title: noteMeta.title,
            error: err.message
          });
        }
      }

      logger.info('Notebook export completed', {
        notebookGuid: guid,
        successCount: exportedNotes.length,
        errorCount: errors.length
      });

      return success(res, {
        message: `导出完成: ${exportedNotes.length} 成功, ${errors.length} 失败`,
        exportPath: exportBasePath,
        exported: exportedNotes,
        errors
      });
    } catch (err) {
      logger.error('Failed to export notebook', {
        notebookGuid: req.params.guid,
        error: err.message
      });
      next(err);
    }
  }

  /**
   * 多笔记本批量导出
   * POST /api/export/batch
   */
  async exportBatch(req, res, next) {
    try {
      const { notebookGuids, imageFormat = 'obsidian' } = req.body;

      if (!Array.isArray(notebookGuids) || notebookGuids.length === 0) {
        return error(res, '请提供要导出的笔记本 ID 列表', 400);
      }

      logger.info('Starting batch export', { notebookCount: notebookGuids.length, imageFormat });

      // 生成任务 ID
      const taskObj = exportTracker.createTask(Date.now().toString(), {
        type: 'multiple-notebooks',
        notebookGuids,
        imageFormat
      });
      const taskId = taskObj.id;

      // 异步处理导出
      this._processBatchExport(taskId, notebookGuids, req.auth, { imageFormat })
        .catch(err => {
          logger.error('Batch export failed', { taskId, error: err.message });
          exportTracker.updateTask(taskId, {
            status: 'failed',
            errors: [{ message: err.message }]
          });
        });

      return success(res, {
        taskId,
        message: '批量导出任务已创建'
      });
    } catch (err) {
      logger.error('Failed to create batch export task', { error: err.message });
      next(err);
    }
  }

  /**
   * 获取导出任务进度
   * GET /api/export/progress/:taskId
   * 输出: { taskId, status, total, exportedCount, failedCount, pendingCount }
   */
  async getProgress(req, res, next) {
    try {
      const { taskId } = req.params;

      // SQLite 模式：从数据库查询
      if (config.features.useSqliteStorage) {
        const task = storageService.getExportTask(taskId);
        if (!task) {
          // 尝试从 legacy exportTracker 获取
          const legacyTask = exportTracker.getTask(taskId);
          if (!legacyTask) {
            return error(res, '任务不存在', 404);
          }
          return success(res, {
            taskId,
            status: legacyTask.status,
            total: legacyTask.total || 0,
            exportedCount: legacyTask.success || 0,
            failedCount: legacyTask.errors?.length || 0,
            pendingCount: (legacyTask.total || 0) - (legacyTask.success || 0) - (legacyTask.errors?.length || 0)
          });
        }

        // 获取任务笔记统计
        const stats = storageService.getTaskNoteStats(taskId);

        return success(res, {
          taskId,
          status: task.status,
          total: task.total || 0,
          exportedCount: stats.exported || 0,
          failedCount: stats.failed || 0,
          pendingCount: stats.pending || 0
        });
      }

      // Legacy 模式：从 exportTracker 获取
      const task = exportTracker.getTask(taskId);
      if (!task) {
        return error(res, '任务不存在', 404);
      }

      return success(res, {
        taskId,
        status: task.status,
        total: task.total || 0,
        exportedCount: task.success || 0,
        failedCount: task.errors?.length || 0,
        pendingCount: (task.total || 0) - (task.success || 0) - (task.errors?.length || 0),
        progress: task.progress
      });
    } catch (err) {
      logger.error('Failed to get task progress', { taskId: req.params.taskId, error: err.message });
      next(err);
    }
  }

  /**
   * 处理批量导出（内部方法）
   */
  async _processBatchExport(taskId, notebookGuids, auth, options) {
    logger.info('Processing batch export', { taskId, notebookCount: notebookGuids.length });

    exportTracker.updateTask(taskId, { status: 'processing' });

    const evernoteService = new EvernoteService(auth.token, auth.noteStoreUrl);
    const converter = new Converter({ imageFormat: options.imageFormat });
    const downloader = new Downloader(evernoteService);

    // 收集所有笔记 GUID
    const allNoteGuids = [];

    for (const notebookGuid of notebookGuids) {
      try {
        const notebook = await evernoteService.getNotebook(notebookGuid);
        const notesResult = await evernoteService.getNotesInNotebook(notebookGuid, 0, 1000);

        logger.info('Collected notes from notebook', {
          notebookGuid,
          notebookName: notebook.name,
          noteCount: notesResult.notes?.length || 0
        });

        notesResult.notes?.forEach(note => {
          allNoteGuids.push({
            guid: note.guid,
            title: note.title,
            notebookName: notebook.name
          });
        });
      } catch (err) {
        logger.error('Failed to get notebook notes', { notebookGuid, error: err.message });
        exportTracker.updateTask(taskId, {
          errors: [{ notebookGuid, error: err.message }]
        });
      }
    }

    // 更新任务总数
    exportTracker.updateTask(taskId, { total: allNoteGuids.length });

    // 使用队列处理导出
    const results = [];
    const errors = [];

    for (const noteInfo of allNoteGuids) {
      try {
        await this.queue.add(
          async () => {
            const note = await evernoteService.getNoteWithResources(noteInfo.guid);

            const exportBasePath = path.join(EXPORTS_DIR, sanitize(noteInfo.notebookName));
            await fs.mkdir(exportBasePath, { recursive: true });

            const noteDir = sanitize(noteInfo.title);
            const exportPath = path.join(exportBasePath, noteDir);

            await fs.mkdir(exportPath, { recursive: true });
            await fs.mkdir(path.join(exportPath, 'images'), { recursive: true });
            await fs.mkdir(path.join(exportPath, 'attachments'), { recursive: true });

            const resourceMap = await downloader.downloadResources(note.resources || [], exportPath);
            const result = converter.convert(note.content, resourceMap, noteInfo.title);
            const markdown = generateMarkdown(note, result.markdown);

            await fs.writeFile(path.join(exportPath, `${sanitize(noteInfo.title)}.md`), markdown, 'utf-8');

            return { guid: note.guid, title: note.title, path: exportPath };
          },
          { noteGuid: noteInfo.guid, noteTitle: noteInfo.title }
        );

        results.push({ guid: noteInfo.guid, status: 'success' });

        // 更新进度
        const successCount = results.length;
        exportTracker.updateTask(taskId, {
          progress: Math.floor((successCount / allNoteGuids.length) * 100),
          success: successCount
        });

        // 控制请求频率
        await this.delay(config.api.requestInterval);

      } catch (err) {
        errors.push({ guid: noteInfo.guid, title: noteInfo.title, error: err.message });
        logger.error('Failed to export note in batch', {
          noteGuid: noteInfo.guid,
          error: err.message
        });
      }
    }

    // 等待队列完成
    await new Promise(resolve => setTimeout(resolve, 1000));

    // 更新任务状态
    exportTracker.updateTask(taskId, {
      status: 'completed',
      progress: 100,
      success: results.length,
      errors
    });

    logger.info('Batch export completed', {
      taskId,
      successCount: results.length,
      errorCount: errors.length
    });
  }

  /**
   * 下载导出目录为 ZIP
   * GET /api/export/download
   */
  async downloadExport(req, res, next) {
    try {
      const { path: exportPath } = req.query;

      if (!exportPath) {
        return error(res, '请指定导出路径', 400);
      }

      // 安全检查：确保路径在 exports 目录内
      const fullPath = path.resolve(exportPath);
      if (!fullPath.startsWith(path.resolve(EXPORTS_DIR))) {
        logger.warn('Invalid export path requested', { requestedPath: exportPath });
        return error(res, '无效的路径', 403);
      }

      const stat = await fs.stat(fullPath);
      if (!stat.isDirectory()) {
        return error(res, '路径不是目录', 400);
      }

      const zipName = path.basename(fullPath) + '.zip';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(zipName)}"`);

      const ZipArchive = await ExportController.loadZipArchive();
      const archive = new ZipArchive({ zlib: { level: 9 } });
      archive.pipe(res);
      archive.directory(fullPath, path.basename(fullPath));
      await archive.finalize();

      logger.info('Export downloaded', { exportPath: fullPath });
    } catch (err) {
      logger.error('Failed to download export', { error: err.message });
      next(err);
    }
  }

  /**
   * 延迟函数
   */
  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * 按笔记列表批量导出
   * POST /api/export/notes
   */
  async exportNotes(req, res, next) {
    try {
      const { noteGuids, imageFormat = 'obsidian' } = req.body;

      if (!Array.isArray(noteGuids) || noteGuids.length === 0) {
        return error(res, '请提供要导出的笔记 ID 列表', 400);
      }

      logger.info('Starting notes batch export', { noteCount: noteGuids.length, imageFormat });

      // 生成任务 ID
      const taskObj = exportTracker.createTask(Date.now().toString(), {
        type: 'multiple-notes',
        noteGuids,
        imageFormat
      });
      const taskId = taskObj.id;

      // 异步处理导出
      this._processNotesExport(taskId, noteGuids, req.auth, { imageFormat })
        .catch(err => {
          logger.error('Notes export failed', { taskId, error: err.message });
          exportTracker.updateTask(taskId, {
            status: 'failed',
            errors: [{ message: err.message }]
          });
        });

      return success(res, {
        taskId,
        message: '批量导出任务已创建'
      });
    } catch (err) {
      logger.error('Failed to create notes export task', { error: err.message });
      next(err);
    }
  }

  /**
   * 处理按笔记列表导出（内部方法）
   */
  async _processNotesExport(taskId, noteGuids, auth, options) {
    logger.info('Processing notes export', { taskId, noteCount: noteGuids.length });

    exportTracker.updateTask(taskId, { status: 'processing' });

    const evernoteService = new EvernoteService(auth.token, auth.noteStoreUrl);
    const converter = new Converter({ imageFormat: options.imageFormat });
    const downloader = new Downloader(evernoteService);

    // 按笔记本分组笔记
    const notesByNotebook = new Map();
    const fetchErrors = [];

    for (const noteGuid of noteGuids) {
      try {
        const note = await evernoteService.getNoteWithResources(noteGuid);
        const notebook = await evernoteService.getNotebook(note.notebookGuid);

        if (!notesByNotebook.has(note.notebookGuid)) {
          notesByNotebook.set(note.notebookGuid, {
            notebookName: notebook.name,
            notes: []
          });
        }
        notesByNotebook.get(note.notebookGuid).notes.push({
          guid: note.guid,
          title: note.title,
          notebookName: notebook.name
        });

        // 控制请求频率
        await this.delay(config.api.requestInterval);
      } catch (err) {
        logger.error('Failed to get note', { noteGuid, error: err.message });
        fetchErrors.push({ noteGuid, error: err.message, errorCode: err.errorCode });
      }
    }

    // 更新任务总数
    const allNoteInfos = [];
    notesByNotebook.forEach(group => {
      allNoteInfos.push(...group.notes);
    });

    // 如果所有笔记都获取失败，检查是否是认证问题
    if (allNoteInfos.length === 0 && noteGuids.length > 0) {
      const authError = fetchErrors.find(e => e.errorCode === 9 || e.error?.includes('auth'));
      const errorMessage = authError
        ? '认证已过期，请重新登录'
        : `获取笔记失败，无法导出（${fetchErrors.length} 条笔记获取失败）`;

      logger.error('Notes export failed - all notes fetch failed', {
        taskId,
        fetchErrorCount: fetchErrors.length,
        firstError: fetchErrors[0]?.error
      });

      exportTracker.updateTask(taskId, {
        status: 'failed',
        progress: 0,
        success: 0,
        errors: [{ message: errorMessage, fetchErrors }]
      });
      return;
    }

    exportTracker.updateTask(taskId, { total: allNoteInfos.length });

    // 使用队列处理导出
    const results = [];
    const errors = [];

    for (const noteInfo of allNoteInfos) {
      try {
        await this.queue.add(async () => {
          const note = await evernoteService.getNoteWithResources(noteInfo.guid);

          const exportBasePath = path.join(EXPORTS_DIR, sanitize(noteInfo.notebookName));
          await fs.mkdir(exportBasePath, { recursive: true });

          const noteDir = sanitize(noteInfo.title);
          const exportPath = path.join(exportBasePath, noteDir);

          await fs.mkdir(exportPath, { recursive: true });
          await fs.mkdir(path.join(exportPath, 'images'), { recursive: true });
          await fs.mkdir(path.join(exportPath, 'attachments'), { recursive: true });

          const resourceMap = await downloader.downloadResources(note.resources || [], exportPath);
          const result = converter.convert(note.content, resourceMap, noteInfo.title);
          const markdown = generateMarkdown(note, result.markdown);

          await fs.writeFile(path.join(exportPath, `${sanitize(noteInfo.title)}.md`), markdown, 'utf-8');

          return { guid: note.guid, title: note.title, path: exportPath };
        });

        results.push({ guid: noteInfo.guid, status: 'success' });

        // 更新进度
        exportTracker.updateTask(taskId, {
          progress: Math.floor((results.length / allNoteInfos.length) * 100),
          success: results.length
        });

        // 控制请求频率
        await this.delay(config.api.requestInterval);

      } catch (err) {
        errors.push({ guid: noteInfo.guid, title: noteInfo.title, error: err.message });
        logger.error('Failed to export note', { noteGuid: noteInfo.guid, error: err.message });
      }
    }

    // 等待队列完成
    await new Promise(resolve => setTimeout(resolve, 1000));

    // 更新任务状态
    exportTracker.updateTask(taskId, {
      status: 'completed',
      progress: 100,
      success: results.length,
      errors
    });

    logger.info('Notes export completed', {
      taskId,
      successCount: results.length,
      errorCount: errors.length
    });
  }

  // ==================== ENEX Export Workflow (Phase 1) ====================

  /**
   * 启动导出任务（生成 ENEX 中间格式）
   * POST /api/export/start
   * 输入: { notebookGuids?: string[], noteGuids?: string[] }
   * 输出: { taskId }
   */
  async startExport(req, res, next) {
    try {
      const { notebookGuids, noteGuids } = req.body;
      const linkStyle = req.body.linkStyle === 'obsidian' ? 'obsidian' : 'standard';

      if (!notebookGuids && !noteGuids) {
        return error(res, '请提供笔记本或笔记 ID', 400);
      }

      // 检查是否有活跃任务（SQLite + 内存）
      if (config.features.useSqliteStorage) {
        const activeTasks = storageService.getAllExportTasks()
          .filter(t => t.status === 'pending' || t.status === 'processing');
        if (activeTasks.length > 0) {
          return error(res, '已有导出任务在进行中，请等待或取消现有任务', 409);
        }
      } else {
        const activeTasks = exportTracker.getActiveTasks();
        if (activeTasks.length > 0) {
          return error(res, '已有导出任务在进行中，请等待或取消现有任务', 409);
        }
      }

      // 收集所有笔记 GUID
      let allNoteGuids = [];

      if (config.features.useSqliteStorage) {
        // SQLite 模式：优先从数据库查询笔记；单个笔记本/笔记未命中时按需回退 API
        let evernoteService = null;
        const getEvernoteService = () => {
          if (!evernoteService) {
            evernoteService = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
          }
          return evernoteService;
        };

        if (notebookGuids && notebookGuids.length > 0) {
          for (const nbGuid of notebookGuids) {
            const notes = storageService.getNotesByNotebook(nbGuid);
            if (notes.length > 0) {
              allNoteGuids.push(...notes.map(n => n.guid));
              continue;
            }

            // 该笔记本在 SQLite 无笔记（未同步），回退 API 获取
            logger.info('SQLite has no notes for notebook, falling back to API', { notebookGuid: nbGuid });
            try {
              const notesResult = await getEvernoteService().getNotesInNotebook(nbGuid, 0, 1000);
              if (notesResult.notes) {
                allNoteGuids.push(...notesResult.notes.map(n => n.guid));
              }
              await this.delay(config.api.requestInterval);
            } catch (err) {
              logger.warn('Failed to get notes from notebook via API', {
                notebookGuid: nbGuid,
                error: err.message
              });
            }
          }
        }

        if (noteGuids && noteGuids.length > 0) {
          const knownGuids = new Set(storageService.getNoteInfoByGuids(noteGuids).map(n => n.guid));
          allNoteGuids.push(...knownGuids);

          // 未同步的笔记也要保留，由 _processEnexExport 的 missingGuids 路径从 API 补齐元数据
          const missingGuids = noteGuids.filter(g => !knownGuids.has(g));
          if (missingGuids.length > 0) {
            logger.info('Some notes are not in SQLite, will fetch from API', {
              missingCount: missingGuids.length
            });
            allNoteGuids.push(...missingGuids);
          }
        }

        // 去重
        allNoteGuids = [...new Set(allNoteGuids)];
      } else {
        // Legacy 模式：使用传入的 noteGuids（前端已收集）
        allNoteGuids = noteGuids || [];
      }

      if (allNoteGuids.length === 0) {
        return error(res, '未找到要导出的笔记', 400);
      }

      // 生成任务 ID (格式: YYYYMMDD-HHMMSS，本地时间)
      const pad = n => n.toString().padStart(2, '0');
      const now = new Date();
      const taskId = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

      logger.info('Starting export task', {
        taskId,
        noteCount: allNoteGuids.length,
        notebookGuids: notebookGuids?.length || 0,
        noteGuids: noteGuids?.length || 0,
        linkStyle,
        useSqlite: config.features.useSqliteStorage
      });

      // 创建任务（SQLite 模式）
      if (config.features.useSqliteStorage) {
        // 不存储 token，使用 req.auth 会话
        storageService.createExportTask({
          id: taskId,
          total: allNoteGuids.length,
          config: {
            notebookGuids,
            noteGuids,
            linkStyle,
            // token 不存储，使用 req.auth
          }
        });

        // 添加笔记到任务
        storageService.addTaskNotes(taskId, allNoteGuids);

        // 更新状态为 processing
        storageService.updateExportTask(taskId, { status: 'processing' });

        // 异步处理导出（不传 token，使用 req.auth）
        this._processEnexExport(taskId, allNoteGuids, req.auth)
          .catch(err => {
            logger.error('ENEX export failed', { taskId, error: err.message });
            storageService.updateExportTask(taskId, {
              status: 'failed',
              failed_count: allNoteGuids.length
            });
          });

        return success(res, { taskId, message: '导出任务已创建', total: allNoteGuids.length });
      }

      // Legacy 模式：使用 exportTracker
      const taskObj = exportTracker.createTask(taskId, {
        type: 'notes-export',
        noteGuids: allNoteGuids
      });

      this._processNotesExport(taskObj.id, allNoteGuids, req.auth, { imageFormat: 'obsidian' })
        .catch(err => {
          logger.error('Legacy export failed', { taskId: taskObj.id, error: err.message });
          exportTracker.updateTask(taskObj.id, {
            status: 'failed',
            errors: [{ message: err.message }]
          });
        });

      return success(res, { taskId: taskObj.id, message: '导出任务已创建', total: allNoteGuids.length });
    } catch (err) {
      logger.error('Failed to start export', { error: err.message });
      next(err);
    }
  }

  /**
   * 处理 ENEX 导出（内部方法）
   * @param {string} taskId - 任务 ID
   * @param {Array<string>} noteGuids - 笔记 GUID 数组
   * @param {Object} auth - 认证信息 { token, noteStoreUrl }
   */
  async _processEnexExport(taskId, noteGuids, auth) {
    logger.info('Processing ENEX export', { taskId, noteCount: noteGuids.length });

    const evernoteService = new EvernoteService(auth.token, auth.noteStoreUrl);

    // 获取笔记信息并按笔记本分组
    const notesByNotebook = new Map();
    const noteInfoMap = new Map();

    // 从 SQLite 获取笔记元数据
    if (config.features.useSqliteStorage) {
      const noteInfos = storageService.getNoteInfoByGuids(noteGuids);
      for (const note of noteInfos) {
        noteInfoMap.set(note.guid, note);
        const nbGuid = note.notebook_guid || 'unknown';
        if (!notesByNotebook.has(nbGuid)) {
          const notebook = storageService.getNotebookByGuid(nbGuid);
          notesByNotebook.set(nbGuid, {
            guid: nbGuid,
            name: notebook?.name || 'Unknown Notebook',
            notes: []
          });
        }
        notesByNotebook.get(nbGuid).notes.push(note);
      }
    }

    // 处理 SQLite 中没有的笔记（如未同步的笔记）
    const missingGuids = noteGuids.filter(g => !noteInfoMap.has(g));
    if (missingGuids.length > 0) {
      logger.info('Fetching missing notes from API', {
        taskId,
        missingCount: missingGuids.length
      });

      // 从 API 获取缺失笔记的元数据（任务笔记在 startExport 时已全部加入，无需重复添加）
      for (const missingGuid of missingGuids) {
        try {
          const note = await evernoteService.getNote(missingGuid, false);
          if (note) {
            // 获取笔记本信息
            let notebookInfo = null;
            if (note.notebookGuid) {
              notebookInfo = notesByNotebook.get(note.notebookGuid);
              if (!notebookInfo) {
                try {
                  const notebook = await evernoteService.getNotebook(note.notebookGuid);
                  notebookInfo = {
                    guid: note.notebookGuid,
                    name: notebook?.name || 'Unknown Notebook',
                    notes: []
                  };
                  notesByNotebook.set(note.notebookGuid, notebookInfo);
                } catch (nbErr) {
                  logger.warn('Failed to get notebook for missing note', {
                    taskId,
                    noteGuid: missingGuid,
                    notebookGuid: note.notebookGuid,
                    error: nbErr.message
                  });
                  notebookInfo = {
                    guid: note.notebookGuid || 'unknown',
                    name: 'Unknown Notebook',
                    notes: []
                  };
                  notesByNotebook.set(note.notebookGuid || 'unknown', notebookInfo);
                }
              }
            }

            // 创建笔记元数据对象
            const noteMeta = {
              guid: missingGuid,
              title: note.title || 'Untitled',
              notebook_guid: note.notebookGuid,
              created: note.created || null,
              updated: note.updated || Date.now(),
              cached_at: null,
              enml_path: null
            };

            // 添加到映射和处理列表
            noteInfoMap.set(missingGuid, noteMeta);
            if (notebookInfo) {
              notebookInfo.notes.push(noteMeta);
            }

            logger.debug('Added missing note to export queue', {
              taskId,
              noteGuid: missingGuid,
              title: note.title
            });

            // 控制请求频率
            await this.delay(config.api.requestInterval);
          }
        } catch (err) {
          logger.error('Failed to fetch missing note', {
            taskId,
            noteGuid: missingGuid,
            error: err.message
          });
          // 将失败笔记标记为失败状态
          storageService.updateTaskNoteStatus(taskId, missingGuid, 'failed', err.message);
        }
      }

      // 更新任务总数（加上新发现的笔记）
      const totalNotes = noteInfoMap.size;
      storageService.updateExportTask(taskId, { total: totalNotes });
    }

    // Markdown 链接风格在任务创建时确定（standard / obsidian）
    const taskConfig = storageService.getExportTask(taskId)?.config || {};
    const linkStyle = taskConfig.linkStyle === 'obsidian' ? 'obsidian' : 'standard';

    // 生成 Markdown 目录与文件命名计划（需在写文件前完成，供内部笔记链接解析）
    const markdownPlan = markdownExporter.createPlan(taskId, Array.from(notesByNotebook.values()));
    logger.info('Markdown export plan created', {
      taskId,
      linkStyle,
      notebookCount: markdownPlan.notebookDirs.size,
      noteCount: markdownPlan.noteByGuid.size
    });

    // 遍历处理
    let exportedCount = 0;
    let failedCount = 0;

    for (const [nbGuid, notebookGroup] of notesByNotebook) {
      const notebookNotes = [];

      for (const noteMeta of notebookGroup.notes) {
        try {
          let noteContent = null;
          let resources = [];

          // 检查缓存（ENML 与资源都必须可用才走缓存，否则回退 API）
          logger.info('Cache check', { taskId, noteGuid: noteMeta.guid, cachedAt: noteMeta.cached_at, enmlPath: noteMeta.enml_path });
          if (config.features.useCache && noteMeta.cached_at && noteMeta.enml_path) {
            const cachedContent = await cacheService.readEnml(noteMeta.guid);
            const cachedResources = cachedContent ? await cacheService.readResources(noteMeta.guid) : null;

            if (cachedContent && cachedResources !== null) {
              noteContent = cachedContent;
              resources = cachedResources;
              logger.info('Using cached ENML', { taskId, noteGuid: noteMeta.guid, resourceCount: resources.length });
            } else if (cachedContent) {
              logger.warn('Cached resources incomplete, refetching from API', {
                taskId,
                noteGuid: noteMeta.guid
              });
            }
          }

          // 缓存不存在或不可用，从 API 获取
          if (!noteContent) {
            const note = await evernoteService.getNoteWithResources(noteMeta.guid);
            noteContent = note.content;
            resources = note.resources || [];

            // 缓存笔记和资源
            if (config.features.useCache) {
              const enmlPath = await cacheService.cacheEnml(noteMeta.guid, noteContent);
              await cacheService.cacheResources(noteMeta.guid, resources);
              // 更新 SQLite 缓存状态
              storageService.updateNoteCacheStatus(noteMeta.guid, enmlPath, note.contentHash);
              logger.debug('Cached note', { taskId, noteGuid: noteMeta.guid });
            }

            // 使用 API 返回的完整时间戳
            noteMeta.created = note.created;
            noteMeta.updated = note.updated;
          }

          // 添加到笔记本导出列表
          notebookNotes.push({
            guid: noteMeta.guid,
            title: noteMeta.title,
            content: noteContent,
            notebookGuid: nbGuid,
            created: noteMeta.created || noteMeta.updated || Date.now(),
            updated: noteMeta.updated || Date.now(),
            resources
          });

          // 更新任务笔记状态
          storageService.updateTaskNoteStatus(taskId, noteMeta.guid, 'exported');
          exportedCount++;

          // 控制请求频率
          await this.delay(config.api.requestInterval);

        } catch (err) {
          logger.error('Failed to export note', {
            taskId,
            noteGuid: noteMeta.guid,
            error: err.message
          });
          storageService.updateTaskNoteStatus(taskId, noteMeta.guid, 'failed', err.message);
          failedCount++;
        }
      }

      // 生成笔记本 ENEX 文件
      if (notebookNotes.length > 0) {
        try {
          await enexExporter.exportNotebook(taskId, notebookGroup, notebookNotes);
          logger.info('Generated ENEX for notebook', {
            taskId,
            notebook: notebookGroup.name,
            noteCount: notebookNotes.length
          });
        } catch (err) {
          logger.error('Failed to generate ENEX', {
            taskId,
            notebook: notebookGroup.name,
            error: err.message
          });
        }

        // 同步生成 Markdown 文件（与 ENEX 使用同一批已获取的笔记内容与资源）
        try {
          await markdownExporter.exportNotebook(markdownPlan, notebookGroup, notebookNotes, { linkStyle });
        } catch (err) {
          logger.error('Failed to generate Markdown', {
            taskId,
            notebook: notebookGroup.name,
            error: err.message
          });
        }
      }
    }

    // 更新任务状态和计数（循环结束后一次性更新）
    storageService.updateExportTask(taskId, {
      status: 'completed',
      exported_count: exportedCount,
      failed_count: failedCount
    });

    logger.info('ENEX export completed', {
      taskId,
      exportedCount,
      failedCount,
      notebookCount: notesByNotebook.size
    });
  }

  /**
   * 下载导出文件
   * GET /api/export/download/:taskId?format=enex|markdown
   */
  async downloadExportByTask(req, res, next) {
    try {
      const { taskId } = req.params;
      const { format = 'enex' } = req.query;

      // 获取任务信息
      let task;
      if (config.features.useSqliteStorage) {
        task = storageService.getExportTask(taskId);
      } else {
        task = exportTracker.getTask(taskId);
      }

      if (!task) {
        return error(res, '任务不存在', 404);
      }

      if (task.status !== 'completed') {
        return error(res, '任务尚未完成', 400);
      }

      logger.info('Downloading export', { taskId, format });

      const taskDir = path.join(enexExporter.getExportDir(), taskId);

      // ENEX 格式：直接打包发送
      if (format === 'enex') {
        const enexDir = path.join(taskDir, 'enex');
        await this._zipAndSend(res, taskId, enexDir, `enex-${taskId}.zip`);
        return;
      }

      // Markdown 格式：打包 markdown 目录（ZIP 根目录为 taskId）
      if (format === 'markdown') {
        const markdownDir = path.join(taskDir, 'markdown');
        let hasMarkdown = false;
        try {
          const stat = await fs.stat(markdownDir);
          hasMarkdown = stat.isDirectory();
        } catch (_) {
          hasMarkdown = false;
        }

        if (!hasMarkdown) {
          return res.status(503).json({
            success: false,
            message: '该任务没有 Markdown 导出产物（可能由旧版本创建），请重新导出或下载 ENEX 格式',
            fallbackUrl: `/api/export/download/${taskId}?format=enex`
          });
        }

        await this._zipAndSend(res, taskId, markdownDir, `markdown-${taskId}.zip`);
        return;
      }

      return error(res, '不支持的格式', 400);
    } catch (err) {
      logger.error('Failed to download export', {
        taskId: req.params.taskId,
        error: err.message
      });
      next(err);
    }
  }

  /**
   * 恢复导出任务
   * POST /api/export/resume/:taskId
   */
  async resumeExport(req, res, next) {
    try {
      const { taskId } = req.params;

      if (!config.features.useSqliteStorage) {
        return error(res, '恢复功能需要启用 SQLite 存储', 400);
      }

      const task = storageService.getExportTask(taskId);
      if (!task) {
        return error(res, '任务不存在', 404);
      }

      // 只有 paused 和 failed 状态可以恢复
      if (task.status === 'completed') {
        return success(res, {
          taskId,
          message: '任务已完成',
          remaining: 0
        });
      }

      if (task.status !== 'paused' && task.status !== 'failed') {
        return error(res, `任务状态为 ${task.status}，无法恢复。只有已暂停或失败的任务可以恢复。`, 400);
      }

      // 获取待处理的笔记
      const pendingNotes = storageService.getPendingTaskNotesWithNotebook(taskId);

      if (pendingNotes.length === 0) {
        storageService.updateExportTask(taskId, { status: 'completed' });
        return success(res, {
          taskId,
          message: '任务已完成',
          remaining: 0
        });
      }

      logger.info('Resuming export task', {
        taskId,
        remainingCount: pendingNotes.length
      });

      // 更新状态为 processing
      storageService.updateExportTask(taskId, { status: 'processing' });

      // 异步继续处理
      this._processEnexExport(taskId, pendingNotes.map(n => n.note_guid), req.auth)
        .catch(err => {
          logger.error('Resume export failed', { taskId, error: err.message });
          storageService.updateExportTask(taskId, {
            status: 'failed',
            failed_count: task.failed_count + pendingNotes.length
          });
        });

      return success(res, {
        taskId,
        message: '任务已恢复',
        remaining: pendingNotes.length
      });
    } catch (err) {
      logger.error('Failed to resume export', {
        taskId: req.params.taskId,
        error: err.message
      });
      next(err);
    }
  }

  /**
   * 删除导出任务
   * DELETE /api/tasks/:taskId
   */
  async deleteTask(req, res, next) {
    try {
      const { taskId } = req.params;

      // 检查任务是否存在
      let taskExists = false;
      if (config.features.useSqliteStorage) {
        const sqliteTask = storageService.getExportTask(taskId);
        if (sqliteTask) {
          taskExists = true;
        }
      }
      const trackerTask = exportTracker.getTask(taskId);
      if (trackerTask) {
        taskExists = true;
      }

      if (!taskExists) {
        return error(res, '任务不存在', 404);
      }

      // 清理导出产物
      await enexExporter.cleanupTask(taskId);

      // 删除 SQLite 任务记录
      if (config.features.useSqliteStorage) {
        storageService.deleteExportTask(taskId);
      }

      // 删除内存中的任务记录
      exportTracker.deleteTask(taskId);

      logger.info('Deleted export task', { taskId });

      return success(res, { deleted: true, taskId });
    } catch (err) {
      logger.error('Failed to delete task', {
        taskId: req.params.taskId,
        error: err.message
      });
      next(err);
    }
  }

  /**
   * 列出已完成的导出任务（供「转换」Tab 重新下载 Markdown / ENEX）
   * GET /api/export/tasks
   */
  async listTasks(req, res, next) {
    try {
      if (!config.features.useSqliteStorage) {
        return success(res, []);
      }

      const tasks = storageService.getAllExportTasks()
        .filter(t => t.status === 'completed')
        .slice(0, 30);

      const result = [];
      for (const task of tasks) {
        const stats = storageService.getTaskNoteStats(task.id);
        const taskDir = path.join(enexExporter.getExportDir(), task.id);
        let hasMarkdown = false;
        let hasEnex = false;
        try {
          await fs.access(path.join(taskDir, 'markdown'));
          hasMarkdown = true;
        } catch (_) { /* ignore */ }
        try {
          await fs.access(path.join(taskDir, 'enex'));
          hasEnex = true;
        } catch (_) { /* ignore */ }

        result.push({
          taskId: task.id,
          status: task.status,
          total: task.total || 0,
          exportedCount: stats.exported || 0,
          failedCount: stats.failed || 0,
          createdAt: task.created_at ? `${String(task.created_at).replace(' ', 'T')}Z` : null,
          linkStyle: task.config?.linkStyle === 'obsidian' ? 'obsidian' : 'standard',
          hasMarkdown,
          hasEnex
        });
      }

      return success(res, result);
    } catch (err) {
      logger.error('Failed to list export tasks', { error: err.message });
      next(err);
    }
  }

  /**
   * 打包目录并发送 ZIP
   * @param {Object} res - Express response
   * @param {string} rootName - ZIP 内的根目录名
   * @param {string} dirPath - 目录路径
   * @param {string} zipName - ZIP 文件名
   */
  async _zipAndSend(res, rootName, dirPath, zipName) {
    // 检查目录是否存在
    try {
      const stat = await fs.stat(dirPath);
      if (!stat.isDirectory()) {
        throw new Error('路径不是目录');
      }
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new Error('导出目录不存在');
      }
      throw err;
    }

    // 设置响应头
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(zipName)}"`);

    // 创建 ZIP 流（使用 rootName 作为目录前缀，让 ZIP 结构更清晰）
    const ZipArchive = await ExportController.loadZipArchive();
    const archive = new ZipArchive({ zlib: { level: 9 } });
    archive.pipe(res);
    archive.directory(dirPath, rootName);
    await archive.finalize();

    logger.info('ZIP sent', { path: dirPath, filename: zipName });
  }
}

module.exports = new ExportController();
