/**
 * 认证控制器
 * 处理用户认证相关操作
 */

const EvernoteService = require('../services/evernote');
const { success, error } = require('../utils/response');
const logger = require('../utils/logger');
const configService = require('../config/config-service');

class AuthController {
  /**
   * 验证 Developer Token
   * POST /api/auth/verify
   */
  async verifyToken(req, res, next) {
    try {
      const { token: inputToken, noteStoreUrl: inputNoteStoreUrl } = req.body || {};

      // 未重新填写 Token 时，使用本地已保存的配置进行验证
      let token = (inputToken || '').trim();
      let noteStoreUrl = (inputNoteStoreUrl || '').trim();
      if (!token || !noteStoreUrl) {
        const existing = await configService.get();
        token = token || existing.token || '';
        noteStoreUrl = noteStoreUrl || existing.noteStoreUrl || '';
      }

      // 验证参数
      if (!token || !noteStoreUrl) {
        return error(res, '请提供 Token 和 NoteStore URL', 400);
      }

      logger.info('Token verification requested');

      // 创建 Evernote 服务并验证
      const service = new EvernoteService(token, noteStoreUrl);
      const user = await service.getUser();

      logger.info('Token verified successfully', { username: user.username });

      // 验证成功后保存配置
      await configService.update(token, noteStoreUrl);
      logger.info('Config updated after successful verification');

      return success(res, {
        user: {
          name: user.name,
          username: user.username,
          email: user.email,
          created: user.created
        }
      }, '验证成功');
    } catch (err) {
      // 解析 Evernote 错误
      const errorCode = err.errorCode || err?.error?.errorCode;
      const errorParam = err.parameter || err?.error?.parameter;

      // 错误码映射
      const errorMessages = {
        8: 'Token 无效',
        9: 'Token 已过期或无效',
        19: 'API 限流，请稍后重试'
      };

      let errorMsg = errorMessages[errorCode] || 'Token 验证失败';
      if (errorParam && !errorMessages[errorCode]) {
        errorMsg += ` (${errorParam})`;
      }

      logger.error('Token verification failed', { errorCode, errorParam, rawError: err });
      return error(res, errorMsg, 401);
    }
  }

  /**
   * 获取服务器配置
   * GET /api/auth/config
   */
  async getConfig(req, res) {
    try {
      const config = await configService.get();
      const hasToken = !!config.token;
      const hasConfig = hasToken && !!config.noteStoreUrl;

      // 不向任何客户端回传明文 Token；前端只关心是否已配置
      return success(res, {
        hasConfig,
        hasToken,
        token: '',
        noteStoreUrl: config.noteStoreUrl || '',
        updatedAt: config.updatedAt
      });
    } catch (err) {
      logger.error('Failed to get config', { error: err.message });
      return error(res, '获取配置失败', 500);
    }
  }

  /**
   * 更新配置
   * POST /api/auth/config
   */
  async updateConfig(req, res) {
    try {
      const { token: inputToken, noteStoreUrl: inputNoteStoreUrl } = req.body || {};

      // Token 留空表示沿用已保存的 Token（只修改 NoteStore URL 时不必重新粘贴）
      let token = (inputToken || '').trim();
      let noteStoreUrl = (inputNoteStoreUrl || '').trim();
      if (!token || !noteStoreUrl) {
        const existing = await configService.get();
        token = token || existing.token || '';
        noteStoreUrl = noteStoreUrl || existing.noteStoreUrl || '';
      }

      if (!token || !noteStoreUrl) {
        return error(res, '请提供 Token 和 NoteStore URL', 400);
      }

      await configService.update(token, noteStoreUrl);
      logger.info('Config updated via API');

      return success(res, {
        hasConfig: true,
        hasToken: true,
        updatedAt: new Date().toISOString()
      }, '配置已更新');
    } catch (err) {
      logger.error('Failed to update config', { error: err.message });
      return error(res, '更新配置失败', 500);
    }
  }
}

module.exports = new AuthController();
