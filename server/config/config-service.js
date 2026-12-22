/**
 * 配置服务
 * 管理 config.json 配置文件，支持热更新（无需重启服务器）
 */

const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const logger = require('../utils/logger');

// 允许用 CONFIG_PATH 指定配置文件（测试隔离用，避免读写真实凭证）
const CONFIG_FILE = process.env.CONFIG_PATH || path.join(__dirname, '../../config.json');

// 内存中的配置缓存
let cachedConfig = null;

class ConfigService {
  /**
   * 同步加载配置（用于启动时获取 port）
   */
  loadSync() {
    try {
      if (fsSync.existsSync(CONFIG_FILE)) {
        const data = fsSync.readFileSync(CONFIG_FILE, 'utf-8');
        cachedConfig = JSON.parse(data);
        return cachedConfig;
      }
    } catch (err) {
      logger.error('Failed to load config sync', { error: err.message });
    }
    return { token: '', noteStoreUrl: '', port: 3000, updatedAt: null };
  }

  /**
   * 加载配置文件到内存
   */
  async load() {
    try {
      const data = await fs.readFile(CONFIG_FILE, 'utf-8');
      cachedConfig = JSON.parse(data);
      logger.info('Config loaded', {
        hasToken: !!cachedConfig.token,
        hasNoteStoreUrl: !!cachedConfig.noteStoreUrl,
        port: cachedConfig.port || 3000
      });
    } catch (err) {
      if (err.code === 'ENOENT') {
        // 文件不存在，创建默认配置
        cachedConfig = { token: '', noteStoreUrl: '', port: 3000, updatedAt: null };
        await this.save();
        logger.info('Config file created');
      } else {
        logger.error('Failed to load config', { error: err.message });
        cachedConfig = { token: '', noteStoreUrl: '', port: 3000, updatedAt: null };
      }
    }
    return cachedConfig;
  }

  /**
   * 获取配置
   */
  async get() {
    if (!cachedConfig) {
      await this.load();
    }
    return {
      token: cachedConfig.token || '',
      noteStoreUrl: cachedConfig.noteStoreUrl || '',
      port: cachedConfig.port || 3000,
      updatedAt: cachedConfig.updatedAt
    };
  }

  /**
   * 更新配置（写入文件 + 更新内存）
   */
  async update(token, noteStoreUrl) {
    cachedConfig = {
      token: token || '',
      noteStoreUrl: noteStoreUrl || '',
      port: cachedConfig?.port || 3000,
      updatedAt: new Date().toISOString()
    };

    await this.save();
    logger.info('Config updated', {
      hasToken: !!cachedConfig.token,
      hasNoteStoreUrl: !!cachedConfig.noteStoreUrl
    });

    return cachedConfig;
  }

  /**
   * 保存配置到文件
   */
  async save() {
    try {
      await fs.writeFile(CONFIG_FILE, JSON.stringify(cachedConfig, null, 2), 'utf-8');
    } catch (err) {
      logger.error('Failed to save config', { error: err.message });
      throw err;
    }
  }

  /**
   * 清除配置
   */
  async clear() {
    cachedConfig = {
      token: '',
      noteStoreUrl: '',
      port: cachedConfig?.port || 3000,
      updatedAt: null
    };
    await this.save();
    logger.info('Config cleared');
  }

  /**
   * 同步获取配置（用于中间件，不等待异步加载）
   */
  getSync() {
    if (cachedConfig && cachedConfig.token) {
      return cachedConfig;
    }
    return {
      token: '',
      noteStoreUrl: '',
      port: cachedConfig?.port || 3000
    };
  }
}

// 单例
const configService = new ConfigService();

module.exports = configService;