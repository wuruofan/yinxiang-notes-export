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

// GET /api/export/tasks - 列出已完成的导出任务
router.get('/tasks', exportController.listTasks.bind(exportController));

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