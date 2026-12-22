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
   * @param {string} taskId - 任务 ID
   * @param {string} subDir - 任务目录下的子目录（enex / markdown）
   */
  async ensureExportDir(taskId, subDir = 'enex') {
    const taskDir = path.join(this._exportDir, taskId, subDir);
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
    const taskDir = await this.ensureExportDir(taskId, 'enex');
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
   * 将毫秒时间戳转换为 ENEX 格式 (YYYYMMDDTHHMMSSZ)
   * @param {number} timestamp - 毫秒时间戳
   * @returns {string} ENEX 格式时间戳
   */
  formatTimestamp(timestamp) {
    if (!timestamp) {
      timestamp = Date.now();
    }
    const date = new Date(timestamp);
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    const hours = String(date.getUTCHours()).padStart(2, '0');
    const minutes = String(date.getUTCMinutes()).padStart(2, '0');
    const seconds = String(date.getUTCSeconds()).padStart(2, '0');
    return `${year}${month}${day}T${hours}${minutes}${seconds}Z`;
  }

  /**
   * 生成单个笔记的 ENEX 内容
   * @param {object} note - 笔记对象
   * @returns {string} 笔记 XML
   */
  generateNoteXml(note) {
    const created = this.formatTimestamp(note.created);
    const updated = this.formatTimestamp(note.updated);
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
      ${resourcesXml}
    </note>`;
  }

  /**
   * 生成资源 XML（遵循 ENEX DTD：data, mime, width?, height?, resource-attributes?）
   */
  generateResourcesXml(resources) {
    if (!resources || resources.length === 0) return '';

    const xmlParts = resources.map(r => {
      const data = r.data?.body || r.data;
      const mime = r.mime || 'application/octet-stream';
      const filename = r.attributes?.fileName || '';

      // Base64 编码数据
      const dataBase64 = data ? Buffer.from(data).toString('base64') : '';
      // DTD 要求 width/height 若存在必须为正整数
      const widthXml = r.width > 0 ? `<width>${r.width}</width>` : '';
      const heightXml = r.height > 0 ? `<height>${r.height}</height>` : '';
      const attrsXml = filename
        ? `<resource-attributes><file-name>${this.escapeXml(filename)}</file-name></resource-attributes>`
        : '';

      return `
      <resource>
        <data encoding="base64">${dataBase64}</data>
        <mime>${this.escapeXml(mime)}</mime>
        ${widthXml}${heightXml}${attrsXml}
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
<en-export export-date="${new Date().toISOString()}" application="yinxiang-notes-export" version="1.0">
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