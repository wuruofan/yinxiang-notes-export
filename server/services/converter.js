/**
 * ENML → Markdown 转换器
 *
 * 处理印象笔记 ENML 中的特殊标签：
 * - en-media → 图片 / 附件链接
 * - en-todo  → Markdown 任务列表（- [ ] / - [x]），支持表格单元格内的清单
 * - en-crypt → 占位说明
 * - evernote:///view/... 内部笔记链接 → 本次导出内的相对链接（或保留文本）
 */

const path = require('path');
const { NodeHtmlMarkdown } = require('node-html-markdown');
const { parse: parseHtml } = require('node-html-parser');

const TODO_CHECKED = '☑';
const TODO_UNCHECKED = '☐';
// 表格单元格内多个清单项之间用私有区字符占位，避免 NHM 合并后无法区分
const CELL_SEP_TOKEN = '\uE000';
// Obsidian 内部笔记链接占位符（转换完成后再替换为 wikilink）
const NOTE_TOKEN_START = '\uE010';
const NOTE_TOKEN_END = '\uE011';

/**
 * 转义 HTML 文本
 */
function escapeHtmlText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * 转义 HTML 属性值
 */
function escapeHtmlAttr(str) {
  return escapeHtmlText(str).replace(/"/g, '&quot;');
}

/**
 * 编码 Markdown 链接路径
 * 只处理会破坏链接语法的字符，保留中文等非 ASCII 字符便于阅读
 */
function encodeMarkdownPath(p) {
  return String(p ?? '')
    .replace(/%/g, '%25')
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 从 evernote:///view/{userId}/{shard}/{noteGuid}/... 中提取 noteGuid
 */
function extractNoteGuidFromUrl(url) {
  if (!url) return null;
  const prefix = 'evernote:///view/';
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length);
  const parts = rest.split('/');
  // [userId, shard, guid, guid]
  return parts.length >= 3 && parts[2] ? parts[2] : null;
}

class Converter {
  constructor(options = {}) {
    // linkStyle: 'standard' | 'obsidian'
    // 兼容旧参数 imageFormat: 'obsidian' | 'standard'
    this.linkStyle = options.linkStyle
      || (options.imageFormat === 'obsidian' ? 'obsidian' : 'standard');

    this.nhm = new NodeHtmlMarkdown({
      codeBlockStyle: 'fenced',
      bulletMarker: '-',
      strongDelimiter: '**',
      emDelimiter: '*'
    });
  }

  /**
   * 将 ENML 转换为 Markdown
   * @param {string} enmlContent - ENML 内容
   * @param {Map} resourceMap - 资源映射 (hash -> { filename, originalName, assetPath, vaultPath, isImage, mime, ... })
   * @param {string} noteTitle - 笔记标题
   * @param {object} options - { noteLinks: Map(guid -> { title, relPath, vaultPath }), currentDir: string }
   * @returns {object} { markdown, images, attachments, stats }
   */
  convert(enmlContent, resourceMap, noteTitle, options = {}) {
    const ctx = this.buildContext(resourceMap, options);
    const html = this.preprocessEnml(enmlContent, ctx);
    let markdown = this.nhm.translate(html);
    markdown = this.postprocess(markdown, ctx);

    return {
      markdown,
      images: ctx.resources.filter(r => r.isImage).map(r => r.filename),
      attachments: ctx.resources.filter(r => !r.isImage).map(r => r.filename),
      stats: ctx.stats
    };
  }

  /**
   * 归一化资源映射，兼容旧版 Downloader 的返回结构
   */
  buildContext(resourceMap, options) {
    const resources = [];
    const byHash = new Map();
    const stats = { missingResources: 0, unresolvedNoteLinks: 0 };

    if (resourceMap && typeof resourceMap.entries === 'function') {
      for (const [key, raw] of resourceMap.entries()) {
        if (!raw) continue;
        const hash = String(raw.hash || key || '').toLowerCase();
        const filename = raw.filename || raw.fileName || raw.file;
        if (!filename) continue;
        const mime = raw.mime || raw.mimeType || '';
        const isImage = raw.isImage !== undefined
          ? raw.isImage
          : (raw.type === 'image' || mime.startsWith('image/'));
        const assetPath = raw.assetPath
          || (isImage ? `./images/${filename}` : `./attachments/${filename}`);
        const vaultPath = raw.vaultPath
          || assetPath.replace(/^\.\//, '').replace(/^\/+/, '');
        const resource = {
          hash,
          filename,
          originalName: raw.originalName || filename,
          mime,
          isImage,
          assetPath,
          vaultPath
        };
        resources.push(resource);
        if (hash) byHash.set(hash, resource);
      }
    }

    const noteLinks = options.noteLinks instanceof Map ? options.noteLinks : new Map();
    return {
      resources,
      byHash,
      noteLinks,
      linkStyle: this.linkStyle,
      currentDir: options.currentDir || '',
      noteTokens: [],
      stats
    };
  }

  /**
   * 预处理 ENML：转换 en-media / en-todo / en-crypt / 内部链接与表格清单
   */
  preprocessEnml(enmlContent, ctx) {
    let html = String(enmlContent || '');
    html = html.replace(/<\?xml[^>]*\?>/gi, '');
    html = html.replace(/<!DOCTYPE[^>]*>/gi, '');

    if (!html.trim()) return '';

    const root = parseHtml(html, { lowerCaseTagName: false, comment: false });
    const scope = root.querySelector('en-note') || root;

    // en-crypt：加密内容无法解码
    scope.querySelectorAll('en-crypt').forEach(el => {
      el.replaceWith('<em>（加密内容，无法导出）</em>');
    });

    // en-todo：先转成符号标记，NHM 转换后再统一变成任务列表
    scope.querySelectorAll('en-todo').forEach(el => {
      const checked = String(el.getAttribute('checked') || '').toLowerCase() === 'true';
      // 标记后补一个空格，避免与后续文字粘连
      el.replaceWith(checked ? `${TODO_CHECKED} ` : `${TODO_UNCHECKED} `);
    });

    // en-media：图片/附件
    scope.querySelectorAll('en-media').forEach(el => {
      const hash = String(el.getAttribute('hash') || '').toLowerCase();
      const resource = ctx.byHash.get(hash);

      if (!resource) {
        ctx.stats.missingResources++;
        el.replaceWith(`<span>[资源缺失: ${escapeHtmlText(hash || 'unknown')}]</span>`);
        return;
      }

      if (resource.isImage) {
        const src = ctx.linkStyle === 'obsidian'
          ? resource.assetPath
          : encodeMarkdownPath(resource.assetPath);
        el.replaceWith(
          `<img src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(resource.originalName || resource.filename)}" />`
        );
      } else {
        const href = encodeMarkdownPath(resource.assetPath);
        el.replaceWith(
          `<a href="${escapeHtmlAttr(href)}">${escapeHtmlText(resource.originalName || resource.filename)}</a>`
        );
      }
    });

    // 内部笔记链接（evernote:///view/...）
    scope.querySelectorAll('a').forEach(a => {
      const href = a.getAttribute('href') || '';
      const guid = extractNoteGuidFromUrl(href);
      if (!guid) return;

      const target = ctx.noteLinks.get(guid);
      if (!target) {
        // 目标笔记不在本次导出范围内：降级为纯文本，避免留下死链
        ctx.stats.unresolvedNoteLinks++;
        a.replaceWith(escapeHtmlText(a.text || ''));
        return;
      }

      if (ctx.linkStyle === 'obsidian') {
        const idx = ctx.noteTokens.length;
        ctx.noteTokens.push(target);
        a.replaceWith(`${NOTE_TOKEN_START}${idx}${NOTE_TOKEN_END}`);
      } else {
        const relPath = path.posix.relative(ctx.currentDir || '.', target.relPath);
        a.setAttribute('href', encodeMarkdownPath(relPath));
      }
    });

    // 表格单元格内的列表：为每个列表项之间插入分隔占位符
    scope.querySelectorAll('td, th').forEach(cell => {
      const items = cell.querySelectorAll('li');
      items.forEach(li => {
        li.insertAdjacentHTML('afterend', CELL_SEP_TOKEN);
      });
    });

    return scope.innerHTML;
  }

  /**
   * 后处理 Markdown
   */
  postprocess(markdown, ctx) {
    markdown = markdown.replace(/\r\n/g, '\n');

    // 清理空行
    markdown = markdown.replace(/\n{3,}/g, '\n\n');

    // 表格单元格分隔符：去掉行尾多余 token，其余转为 <br>
    markdown = markdown.replace(new RegExp(`${CELL_SEP_TOKEN}\\s*(?=\\|)`, 'g'), ' ');
    markdown = markdown.replace(new RegExp(`${CELL_SEP_TOKEN}\\s*$`, 'gm'), '');
    markdown = markdown.replace(new RegExp(CELL_SEP_TOKEN, 'g'), '<br>');

    // 列表项中的待办：- ☑ xxx → - [x] xxx
    markdown = markdown.replace(/^([ \t]*)[-*+] ([☑☐])\s?/gm, (match, indent, mark) => {
      return `${indent}- ${mark === TODO_CHECKED ? '[x]' : '[ ]'} `;
    });

    // 独立段落中的待办（印象笔记 div 里的 en-todo）
    markdown = markdown.replace(/^([ \t]*)([☑☐])\s+/gm, (match, indent, mark) => {
      return `${indent}- ${mark === TODO_CHECKED ? '[x]' : '[ ]'} `;
    });

    // 表格等内联位置的剩余待办（吃掉原有空白，统一补一个空格）
    markdown = markdown.replace(/☑\s*/g, '[x] ');
    markdown = markdown.replace(/☐\s*/g, '[ ] ');
    markdown = markdown.replace(/<br>\s+(?=\|)/g, '<br>').replace(/<br>\s*$/, '');

    // 合并被空行隔开、实际连续的任务列表项
    let prev;
    do {
      prev = markdown;
      markdown = markdown.replace(
        /^([ \t]*- \[[ x]\] [^\n]*)\n\n(?=[ \t]*- \[[ x]\] )/gm,
        '$1\n'
      );
    } while (markdown !== prev);

    // Obsidian 内部笔记链接 → wikilink
    if (this.linkStyle === 'obsidian') {
      ctx.noteTokens.forEach((target, idx) => {
        const token = `${NOTE_TOKEN_START}${idx}${NOTE_TOKEN_END}`;
        const vaultPath = target.vaultPath.replace(/\.md$/i, '');
        const alias = path.posix.basename(vaultPath);
        markdown = markdown.split(token).join(`[[${vaultPath}|${alias}]]`);
      });

      // 图片/附件 → Obsidian 嵌入语法
      markdown = this.rewriteResourceLinksForObsidian(markdown, ctx);
    }

    return markdown.trim();
  }

  /**
   * 将 Markdown 中指向本地资源的链接改写为 Obsidian 双链语法
   * 通过解码后的路径匹配，避免 NHM 对路径做百分号转义导致匹配失败
   */
  rewriteResourceLinksForObsidian(markdown, ctx) {
    const resourceByPath = new Map();
    for (const resource of ctx.resources) {
      resourceByPath.set(this.normalizeLinkTarget(resource.assetPath), resource);
    }

    const lookup = (dest) => {
      if (!dest) return null;
      const direct = this.normalizeLinkTarget(dest);
      if (resourceByPath.has(direct)) return resourceByPath.get(direct);
      try {
        const decoded = this.normalizeLinkTarget(decodeURIComponent(dest));
        return resourceByPath.get(decoded) || null;
      } catch (_) {
        return null;
      }
    };

    // 图片：![alt](path) → ![[vaultPath]]
    markdown = markdown.replace(/!\[(?:[^\]\\]|\\.)*\]\(([^)\s]+)\)/g, (match, dest) => {
      const resource = lookup(dest);
      if (!resource || !resource.isImage) return match;
      return `![[${resource.vaultPath}]]`;
    });

    // 附件：[name](path) → [[vaultPath|alias]]
    markdown = markdown.replace(/(?<!!)\[(?:[^\]\\]|\\.)*\]\(([^)\s]+)\)/g, (match, dest, offset, str) => {
      const resource = lookup(dest);
      if (!resource || resource.isImage) return match;
      const alias = String(resource.originalName || resource.filename).replace(/[\[\]|]/g, '_');
      return `[[${resource.vaultPath}|${alias}]]`;
    });

    return markdown;
  }

  normalizeLinkTarget(target) {
    let value = String(target || '').trim();
    try {
      value = decodeURIComponent(value);
    } catch (_) { /* keep original */ }
    return value.replace(/^\.\//, '').replace(/^\/+/, '');
  }
}

module.exports = Converter;
module.exports.encodeMarkdownPath = encodeMarkdownPath;
module.exports.extractNoteGuidFromUrl = extractNoteGuidFromUrl;
