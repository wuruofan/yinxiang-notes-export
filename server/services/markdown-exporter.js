/**
 * Markdown 导出器
 *
 * 输出结构（ZIP 解压后）：
 *   {taskId}/
 *     {笔记本名}/
 *       {笔记标题}.md
 *       assets/
 *         {图片/附件文件}
 *
 * 每篇笔记带 YAML frontmatter（title / notebook / created / updated / source / tags）。
 * 支持两种链接风格：
 * - standard：标准 Markdown 相对链接，兼容 Joplin / Obsidian / ima 等各类工具
 * - obsidian：图片与附件使用 ![[...]] / [[...]] 双链语法
 */

const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');
const sanitize = require('sanitize-filename');
const Converter = require('./converter');
const logger = require('../utils/logger');

const MAX_NAME_LENGTH = 80;

const MIME_EXTENSIONS = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/heic': '.heic',
  'image/tiff': '.tiff',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/html': '.html',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/zip': '.zip',
  'application/x-rar-compressed': '.rar',
  'application/x-7z-compressed': '.7z',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/mp4': '.m4a',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov'
};

/**
 * 清理文件名：去掉非法字符、限制长度、处理空值
 */
function sanitizeName(name, fallback = '') {
  let value = sanitize(String(name ?? '').trim());
  // Windows 不允许以点或空格结尾
  value = value.replace(/[. ]+$/g, '').trim();
  const chars = Array.from(value);
  if (chars.length > MAX_NAME_LENGTH) {
    value = chars.slice(0, MAX_NAME_LENGTH).join('').trim();
    value = value.replace(/[. ]+$/g, '');
  }
  return value || fallback;
}

function getExtensionForMime(mime) {
  return MIME_EXTENSIONS[String(mime || '').toLowerCase()] || '.bin';
}

function bufferToHex(buffer) {
  if (buffer == null) return '';
  if (Buffer.isBuffer(buffer)) return buffer.toString('hex');
  if (buffer instanceof Uint8Array) return Buffer.from(buffer).toString('hex');
  return Array.from(buffer).map(b => b.toString(16).padStart(2, '0')).join('');
}

class MarkdownExporter {
  constructor(options = {}) {
    this._exportDir = options.exportDir || path.join(__dirname, '../../cache/exports');
  }

  getExportDir() {
    return this._exportDir;
  }

  /**
   * 生成任务的 Markdown 目录与笔记文件命名计划
   * 需要在写文件之前完成，确保内部笔记链接能指向最终的相对路径
   *
   * @param {string} taskId
   * @param {Array<{guid:string,name:string,notes:Array<{guid:string,title:string}>}>} notebookGroups
   */
  createPlan(taskId, notebookGroups) {
    const taskDir = path.join(this._exportDir, taskId);
    const markdownRoot = path.join(taskDir, 'markdown');

    const notebookDirs = new Map();
    const usedNotebookDirs = new Set();

    for (const group of notebookGroups) {
      const base = sanitizeName(group.name, '未分类笔记本');
      let dir = base;
      let counter = 2;
      while (usedNotebookDirs.has(dir.toLowerCase())) {
        dir = `${base} (${counter++})`;
      }
      usedNotebookDirs.add(dir.toLowerCase());
      notebookDirs.set(group.guid, dir);
    }

    const noteByGuid = new Map();
    const usedNamesByNotebook = new Map();

    for (const group of notebookGroups) {
      const notebookDir = notebookDirs.get(group.guid);
      let used = usedNamesByNotebook.get(group.guid);
      if (!used) {
        used = new Set();
        usedNamesByNotebook.set(group.guid, used);
      }

      for (const note of group.notes || []) {
        if (!note.guid) continue;
        const base = sanitizeName(note.title, '未命名笔记');
        let fileName = `${base}.md`;
        let counter = 2;
        while (used.has(fileName.toLowerCase())) {
          fileName = `${base} (${counter++}).md`;
        }
        used.add(fileName.toLowerCase());

        const relPath = `${notebookDir}/${fileName}`;
        noteByGuid.set(note.guid, {
          guid: note.guid,
          title: note.title || '未命名笔记',
          notebookGuid: group.guid,
          notebookName: group.name || '未分类笔记本',
          notebookDir,
          fileName,
          relPath,
          vaultPath: relPath
        });
      }
    }

    return { taskId, taskDir, markdownRoot, notebookDirs, noteByGuid };
  }

  /**
   * 生成 YAML frontmatter
   */
  buildFrontmatter(note, notebookName) {
    const lines = ['---'];
    lines.push(`title: ${JSON.stringify(note.title || '未命名笔记')}`);
    if (notebookName) {
      lines.push(`notebook: ${JSON.stringify(notebookName)}`);
    }
    const created = this.formatDate(note.created);
    const updated = this.formatDate(note.updated);
    if (created) lines.push(`created: ${created}`);
    if (updated) lines.push(`updated: ${updated}`);
    lines.push('source: yinxiang');

    const tags = Array.isArray(note.tags) ? note.tags.filter(Boolean) : [];
    if (tags.length > 0) {
      lines.push('tags:');
      for (const tag of tags) {
        lines.push(`  - ${JSON.stringify(tag)}`);
      }
    }

    lines.push('---', '');
    return lines.join('\n');
  }

  formatDate(timestamp) {
    if (!timestamp) return '';
    const date = new Date(Number(timestamp));
    if (Number.isNaN(date.getTime())) return '';
    return date.toISOString();
  }

  /**
   * 导出单个笔记本的 Markdown 文件与资源
   *
   * @param {object} plan - createPlan 的返回值
   * @param {object} notebookGroup - { guid, name }
   * @param {Array} notes - [{ guid, title, content, created, updated, resources, tags? }]
   * @param {object} options - { linkStyle: 'standard' | 'obsidian' }
   */
  async exportNotebook(plan, notebookGroup, notes, options = {}) {
    const linkStyle = options.linkStyle === 'obsidian' ? 'obsidian' : 'standard';
    const notebookDirName = plan.notebookDirs.get(notebookGroup.guid)
      || sanitizeName(notebookGroup.name, '未分类笔记本');
    const outputDir = path.join(plan.markdownRoot, notebookDirName);
    const assetsDir = path.join(outputDir, 'assets');

    await fs.mkdir(assetsDir, { recursive: true });

    const hashToFile = new Map(); // contentHash -> fileName（同一笔记本内复用）
    const fileToHash = new Map(); // lowerCaseFileName -> contentHash
    const converter = new Converter({ linkStyle });

    const stats = { exported: 0, failed: 0, assets: 0, missingResources: 0, unresolvedNoteLinks: 0 };

    for (const note of notes) {
      try {
        const resourceMap = new Map();
        const resources = note.resources || [];

        for (const resource of resources) {
          const body = resource.data?.body || resource.data;
          if (!body) {
            logger.warn('Skip resource without data when exporting Markdown', {
              taskId: plan.taskId,
              noteGuid: note.guid,
              resourceGuid: resource.guid
            });
            continue;
          }

          const buffer = Buffer.from(body);
          const hash = (resource.data?.bodyHash
            ? bufferToHex(resource.data.bodyHash)
            : crypto.createHash('md5').update(buffer).digest('hex')).toLowerCase();

          let fileName = hashToFile.get(hash);
          if (!fileName) {
            fileName = this.resolveAssetFileName(
              resource,
              hash,
              fileToHash
            );
            hashToFile.set(hash, fileName);
            fileToHash.set(fileName.toLowerCase(), hash);
            await fs.writeFile(path.join(assetsDir, fileName), buffer);
            stats.assets++;
          }

          const isImage = String(resource.mime || '').startsWith('image/');
          resourceMap.set(hash, {
            hash,
            filename: fileName,
            originalName: resource.attributes?.fileName || fileName,
            mime: resource.mime || '',
            isImage,
            type: isImage ? 'image' : 'attachment',
            assetPath: `./assets/${fileName}`,
            vaultPath: `${notebookDirName}/assets/${fileName}`
          });
        }

        const result = converter.convert(note.content || '', resourceMap, note.title, {
          noteLinks: plan.noteByGuid,
          currentDir: notebookDirName
        });

        stats.missingResources += result.stats?.missingResources || 0;
        stats.unresolvedNoteLinks += result.stats?.unresolvedNoteLinks || 0;

        const frontmatter = this.buildFrontmatter({ ...note, title: note.title }, notebookGroup.name);
        const markdownContent = `${frontmatter}${result.markdown}\n`;

        const noteFileName = plan.noteByGuid.get(note.guid)?.fileName
          || `${sanitizeName(note.title, '未命名笔记')}.md`;
        await fs.writeFile(path.join(outputDir, noteFileName), markdownContent, 'utf-8');
        stats.exported++;
      } catch (err) {
        stats.failed++;
        logger.error('Failed to export note as Markdown', {
          taskId: plan.taskId,
          noteGuid: note.guid,
          error: err.message
        });
      }
    }

    logger.info('Generated Markdown for notebook', {
      taskId: plan.taskId,
      notebook: notebookGroup.name,
      ...stats
    });

    return { outputDir, ...stats };
  }

  /**
   * 为资源分配文件名：
   * - 保留原始扩展名（不认识的 MIME 不再强改成 .bin）
   * - 无文件名时用 hash 前缀 + MIME 扩展名
   * - 同一笔记本内文件名冲突且内容不同时追加 hash 前缀
   */
  resolveAssetFileName(resource, hash, fileToHash) {
    const mime = resource.mime || 'application/octet-stream';
    const mimeExt = getExtensionForMime(mime);
    const rawName = resource.attributes?.fileName
      ? sanitizeName(resource.attributes.fileName, '')
      : '';

    let fileName;
    if (rawName) {
      fileName = path.extname(rawName) ? rawName : `${rawName}${mimeExt}`;
    } else {
      fileName = `${hash.slice(0, 8)}${mimeExt}`;
    }
    if (!path.extname(fileName)) {
      fileName = `${fileName}${mimeExt}`;
    }

    let lower = fileName.toLowerCase();
    if (fileToHash.has(lower) && fileToHash.get(lower) !== hash) {
      const ext = path.extname(fileName);
      const base = path.basename(fileName, ext);
      let candidate = `${base}_${hash.slice(0, 8)}${ext}`;
      let counter = 2;
      while (fileToHash.has(candidate.toLowerCase()) && fileToHash.get(candidate.toLowerCase()) !== hash) {
        candidate = `${base}_${hash.slice(0, 8)}_${counter++}${ext}`;
      }
      fileName = candidate;
    }

    return fileName;
  }
}

module.exports = new MarkdownExporter();
module.exports.MarkdownExporter = MarkdownExporter;
module.exports.sanitizeName = sanitizeName;
module.exports.getExtensionForMime = getExtensionForMime;
