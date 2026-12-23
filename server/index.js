/**
 * 印象笔记导出工具 - 主入口文件
 */

const express = require('express');
const cors = require('cors');
const path = require('path');

// 加载配置服务（同步获取 port）
const configService = require('./config/config-service');
const config = configService.loadSync();
const PORT = process.env.PORT || config.port || 3000;
// 默认只监听本机回环地址，避免把含 Token 的本地服务暴露到局域网/公网
const HOST = process.env.HOST || '127.0.0.1';
// 显式允许远程访问（例如容器内运行或自建内网服务）时才放开 Host 白名单
const ALLOW_REMOTE = process.env.ALLOW_REMOTE === '1';
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

// 加载其他配置
const appConfig = require('./config/app.config');
const logger = require('./utils/logger');
const { errorHandler, notFoundHandler } = require('./middleware/error.handler');
const storageService = require('./services/storage.service');

const app = express();

// ==================== 中间件配置 ====================

app.disable('x-powered-by');

// 仅允许本机 Host 访问，防止 DNS rebinding / 局域网越权访问
app.use((req, res, next) => {
  if (ALLOW_REMOTE) return next();
  const rawHost = String(req.headers.host || '').toLowerCase();
  const hostname = rawHost.startsWith('[') ? rawHost.slice(0, rawHost.indexOf(']') + 1) : rawHost.split(':')[0];
  if (!LOCAL_HOSTNAMES.has(hostname)) {
    return res.status(403).json({ success: false, message: '仅允许通过本机地址访问' });
  }
  next();
});

// CORS 跨域支持：只放行本机来源，拒绝外部网页跨站读取本地接口
app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true); // 同源请求或 curl 等无 Origin 请求
    try {
      const { protocol, hostname } = new URL(origin);
      if ((protocol === 'http:' || protocol === 'https:') && LOCAL_HOSTNAMES.has(hostname.toLowerCase())) {
        return callback(null, true);
      }
    } catch (_) {
      // 无法解析的 Origin 一律拒绝
    }
    return callback(null, false);
  }
}));

// JSON 解析
app.use(express.json());

// 静态文件服务
app.use(express.static(path.join(__dirname, '../public')));

// ==================== API 路由 ====================

// 认证路由（无需认证）
app.use('/api/auth', require('./routes/auth'));

// 笔记本路由
app.use('/api/notebooks', require('./routes/notebooks'));

// 笔记路由（保留原有功能）
app.use('/api/notes', require('./routes/notes'));

// 同步路由（新增）
app.use('/api/sync', require('./routes/sync'));

// 导出路由
app.use('/api/export', require('./routes/export'));

// 标签路由（新增）
app.use('/api/tags', require('./routes/tags'));

// ==================== 错误处理 ====================

// 404 处理
app.use(notFoundHandler);

// 全局错误处理
app.use(errorHandler);

// ==================== 启动服务器 ====================

// 初始化 SQLite 存储服务（根据 feature flag）
if (appConfig.features.useSqliteStorage) {
  storageService.init();
  logger.info('SQLite storage service initialized');
}

const displayHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
app.listen(PORT, HOST, () => {
  logger.info(`印象笔记导出工具已启动`, {
    url: `http://${displayHost}:${PORT}`,
    host: HOST,
    port: PORT,
    allowRemote: ALLOW_REMOTE,
    nodeEnv: process.env.NODE_ENV || 'development',
    logLevel: appConfig.logging.level
  });

  // 定期清理过期的限流记录（如果使用了限流）
  setInterval(() => {
    // 这里可以添加清理逻辑
  }, 300000); // 每5分钟清理一次
});

// 优雅关闭
process.on('SIGTERM', () => {
  logger.info('SIGTERM signal received: closing HTTP server');
  storageService.close();
  process.exit(0);
});

process.on('SIGINT', () => {
  logger.info('SIGINT signal received: closing HTTP server');
  storageService.close();
  process.exit(0);
});

// 未捕获的异常
process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception', {
    error: err.message,
    stack: err.stack
  });
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection', {
    reason,
    promise
  });
});
