/**
 * 同步路由
 * 处理同步 API 端点
 */

const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth.middleware');
const syncController = require('../controllers/sync.controller');

// 应用认证中间件
router.use(requireAuth);

// GET /api/sync/cached - 读取本地缓存元数据（不访问印象笔记 API）
router.get('/cached', syncController.getCached);

// POST /api/sync/metadata - 获取同步元数据
router.post('/metadata', syncController.getMetadata);

module.exports = router;