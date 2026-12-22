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

    const { resourcesDir } = this.getNoteCachePaths(noteGuid);
    await fs.mkdir(resourcesDir, { recursive: true });

    const metadataPath = path.join(resourcesDir, 'resources.json');

    // 无资源也要写入空元数据，便于缓存命中时区分“笔记确实无资源”和“缓存不完整”
    if (!resources || resources.length === 0) {
      await fs.writeFile(metadataPath, '[]', 'utf-8');
      return new Map();
    }

    const resourceMap = new Map();
    const metadataList = [];

    for (const resource of resources) {
      try {
        const hash = this.getResourceHash(resource);
        const mime = resource.mime || 'application/octet-stream';
        const filename = resource.attributes?.fileName || `${hash.substring(0, 8)}.bin`;
        const ext = this.getExtensionFromMime(mime);
        let finalFilename = filename.endsWith(ext) ? filename : `${path.basename(filename, path.extname(filename))}${ext}`;

        // 处理文件名冲突：如果文件已存在，添加 hash 前缀
        let filePath = path.join(resourcesDir, finalFilename);

        // 通过检查已写入的文件来检测冲突
        const existingEntries = [...resourceMap.entries()].filter(([_, v]) => v.filename === finalFilename);
        if (existingEntries.length > 0) {
          // 文件名冲突，添加 hash 前缀区分
          const baseName = path.basename(finalFilename, ext);
          finalFilename = `${baseName}_${hash.substring(0, 8)}${ext}`;
          filePath = path.join(resourcesDir, finalFilename);
          logger.debug('Filename conflict resolved', {
            noteGuid,
            originalFilename: filename,
            newFilename: finalFilename,
            hash
          });
        }

        const data = resource.data?.body || resource.data;
        if (data) {
          const body = Buffer.from(data);
          await fs.writeFile(filePath, body);
          resourceMap.set(hash, {
            path: filePath,
            mime,
            filename: finalFilename,
            originalName: filename
          });
          metadataList.push({
            file: finalFilename,
            mime,
            width: resource.width || 0,
            height: resource.height || 0,
            fileName: resource.attributes?.fileName || finalFilename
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

    await fs.writeFile(metadataPath, JSON.stringify(metadataList, null, 2), 'utf-8');

    return resourceMap;
  }

  /**
   * 读取缓存的笔记资源（供 ENEX 生成使用）
   * @param {string} noteGuid - 笔记 GUID
   * @returns {Array|null} 资源数组；元数据或任一文件缺失时返回 null（调用方应回退 API）
   */
  async readResources(noteGuid) {
    const { resourcesDir } = this.getNoteCachePaths(noteGuid);
    const metadataPath = path.join(resourcesDir, 'resources.json');

    try {
      const raw = await fs.readFile(metadataPath, 'utf-8');
      const metadataList = JSON.parse(raw);
      const resources = [];

      for (const meta of metadataList) {
        const body = await fs.readFile(path.join(resourcesDir, meta.file));
        resources.push({
          mime: meta.mime,
          width: meta.width || 0,
          height: meta.height || 0,
          attributes: { fileName: meta.fileName || meta.file },
          data: { body, size: body.length }
        });
      }

      return resources;
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn('Failed to read cached resources', { noteGuid, error: err.message });
      }
      return null;
    }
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
   * 注意：Evernote EDAM 协议的 bodyHash 使用 MD5
   */
  getResourceHash(resource) {
    if (resource.data?.bodyHash) {
      return this.bufferToHex(resource.data.bodyHash);
    }
    // 自算 hash 时也使用 MD5（与 Evernote 协议一致）
    const data = resource.data?.body || resource.data;
    if (data) {
      return crypto.createHash('md5').update(Buffer.from(data)).digest('hex');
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