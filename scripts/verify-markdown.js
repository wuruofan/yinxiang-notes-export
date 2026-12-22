/**
 * Markdown 导出验证脚本（转换器 + 导出器）
 *
 * 覆盖：
 *   - 待办列表（普通列表 / div 段落 / 表格单元格）
 *   - en-media 图片与附件链接、扩展名保留、同名资源去重
 *   - 内部笔记链接（同笔记本 / 跨笔记本 / 未包含在导出中降级）
 *   - 标准 Markdown 与 Obsidian 双链两种风格
 *   - frontmatter、重名笔记文件名、资源文件命名
 *
 * 运行：npm run verify:markdown
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const Converter = require('../server/services/converter');
const { MarkdownExporter } = require('../server/services/markdown-exporter');

const PNG_BODY = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const PNG_BODY_2 = Buffer.from('different-png-bytes-for-collision-test');
const PDF_BODY = Buffer.from('%PDF-1.4 fake');
const XLSX_BODY = Buffer.from('fake xlsx bytes');

const TS = Date.UTC(2026, 11, 21, 8, 0, 0);
const PNG_BODY_2_HASH = require('crypto').createHash('md5').update(PNG_BODY_2).digest('hex');

let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

function pngResource(hash, fileName, body = PNG_BODY) {
  return {
    guid: `res-${hash}`,
    mime: 'image/png',
    width: 10,
    height: 10,
    attributes: fileName ? { fileName } : {},
    data: { body, bodyHash: Buffer.from(hash, 'hex') }
  };
}

async function main() {
  console.log('验证 Markdown 导出...\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yx-verify-md-'));
  const exporter = new MarkdownExporter({ exportDir: tmpDir });

  await test('标准转换：任务列表 / 表格清单 / 资源链接 / 内部链接 / 加密占位', async () => {
    const enml = `<en-note>
      <h1>标题</h1>
      <ul>
        <li><div><en-todo checked="true" />已完成</div></li>
        <li><div><en-todo checked="false" />未完成</div></li>
      </ul>
      <div><en-todo checked="false" />独立待办</div>
      <div><en-todo checked="false" />独立待办2</div>
      <table>
        <thead><tr><td>日期</td><td>任务</td></tr></thead>
        <tbody><tr><td>12/14</td><td><ul><li><div><en-todo checked="true" />子任务A</div></li><li><div><en-todo checked="false" />子任务B</div></li></ul></td></tr></tbody>
      </table>
      <en-media type="image/png" hash="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" />
      <en-media type="application/pdf" hash="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" />
      <div><en-crypt>cipher</en-crypt></div>
      <div><a href="evernote:///view/1/s65/note-b/note-b/">第二篇</a></div>
      <div><a href="evernote:///view/1/s65/note-c/note-c/">生活那篇</a></div>
      <div><a href="evernote:///view/1/s65/missing-guid/missing-guid/">没导出的笔记</a></div>
    </en-note>`;

    const resourceMap = new Map([
      ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
        hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        filename: 'photo.png',
        originalName: 'photo.png',
        mime: 'image/png',
        isImage: true,
        assetPath: './assets/photo.png',
        vaultPath: '工作笔记/assets/photo.png'
      }],
      ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', {
        hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        filename: '报表.xlsx',
        originalName: '报表.xlsx',
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        isImage: false,
        assetPath: './assets/报表.xlsx',
        vaultPath: '工作笔记/assets/报表.xlsx'
      }]
    ]);

    const noteLinks = new Map([
      ['note-b', { title: '第二篇', relPath: '工作笔记/笔记二.md', vaultPath: '工作笔记/笔记二.md' }],
      ['note-c', { title: '生活那篇', relPath: '生活笔记/生活.md', vaultPath: '生活笔记/生活.md' }]
    ]);

    const converter = new Converter({ linkStyle: 'standard' });
    const { markdown, stats } = converter.convert(enml, resourceMap, '测试', {
      noteLinks,
      currentDir: '工作笔记'
    });

    assert.ok(markdown.includes('# 标题'));
    assert.ok(markdown.includes('- [x] 已完成'));
    assert.ok(markdown.includes('- [ ] 未完成'));
    assert.ok(markdown.includes('- [ ] 独立待办\n- [ ] 独立待办2'), '独立待办应合并为连续任务列表');
    assert.ok(markdown.includes('| 12/14 | [x] 子任务A<br>[ ] 子任务B |'), '表格单元内清单应保留换行与勾选');
    assert.ok(!/\[x\](?=[^\s|<])/.test(markdown.replace(/\[x\]<br>/g, '[]')), '标记后应有空格');
    assert.ok(markdown.includes('![photo.png](./assets/photo.png)'));
    assert.ok(markdown.includes('[报表.xlsx](./assets/报表.xlsx)'));
    assert.ok(markdown.includes('*（加密内容，无法导出）*'));
    assert.ok(markdown.includes('[第二篇](笔记二.md)'), '同笔记本内部链接应为相对文件名');
    assert.ok(markdown.includes('[生活那篇](../生活笔记/生活.md)'), '跨笔记本内部链接应为 ../ 相对路径');
    assert.ok(markdown.includes('没导出的笔记'));
    assert.ok(!markdown.includes('evernote://'), '不应残留 evernote:// 链接');
    assert.ok(!/☑|☐|\uE000|\uE010/.test(markdown), '不应残留内部占位符');
    assert.strictEqual(stats.unresolvedNoteLinks, 1);
    assert.strictEqual(stats.missingResources, 0);
  });

  await test('Obsidian 风格：图片/附件/内部链接转为双链语法', async () => {
    const enml = `<en-note>
      <div><en-media type="image/png" hash="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" /></div>
      <div><en-media type="application/pdf" hash="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" /></div>
      <div><a href="evernote:///view/1/s65/note-b/note-b/">第二篇</a></div>
    </en-note>`;
    const resourceMap = new Map([
      ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
        hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        filename: 'photo.png', originalName: 'photo.png', mime: 'image/png', isImage: true,
        assetPath: './assets/photo.png', vaultPath: '工作笔记/assets/photo.png'
      }],
      ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', {
        hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        filename: '报表.xlsx', originalName: '报表.xlsx', mime: 'application/pdf', isImage: false,
        assetPath: './assets/报表.xlsx', vaultPath: '工作笔记/assets/报表.xlsx'
      }]
    ]);
    const noteLinks = new Map([
      ['note-b', { title: '第二篇', relPath: '工作笔记/笔记二.md', vaultPath: '工作笔记/笔记二.md' }]
    ]);

    const { markdown } = new Converter({ linkStyle: 'obsidian' }).convert(enml, resourceMap, '测试', {
      noteLinks,
      currentDir: '工作笔记'
    });

    assert.ok(markdown.includes('![[工作笔记/assets/photo.png]]'));
    assert.ok(markdown.includes('[[工作笔记/assets/报表.xlsx|报表.xlsx]]'));
    assert.ok(markdown.includes('[[工作笔记/笔记二|笔记二]]'));
    assert.ok(!markdown.includes('evernote://'));
  });

  await test('导出器：目录结构 / frontmatter / 重名笔记 / 资源命名与去重', async () => {
    const groups = [
      {
        guid: 'nb-1',
        name: '工作笔记',
        notes: [
          { guid: 'note-1', title: '会议纪要' },
          { guid: 'note-2', title: '会议纪要' },
          { guid: 'note-3', title: '特殊:字符?*' }
        ]
      },
      { guid: 'nb-2', name: '生活笔记', notes: [{ guid: 'note-4', title: '生活' }] }
    ];
    const plan = exporter.createPlan('task-md-1', groups);
    assert.strictEqual(plan.notebookDirs.get('nb-1'), '工作笔记');
    assert.strictEqual(plan.notebookDirs.get('nb-2'), '生活笔记');
    assert.strictEqual(plan.noteByGuid.get('note-1').fileName, '会议纪要.md');
    assert.strictEqual(plan.noteByGuid.get('note-2').fileName, '会议纪要 (2).md');
    assert.strictEqual(plan.noteByGuid.get('note-3').fileName, '特殊字符.md');

    const notes1 = [
      {
        guid: 'note-1', title: '会议纪要', created: TS, updated: TS,
        content: '<en-note><div>正文一</div><div><a href="evernote:///view/1/s65/note-2/note-2/">第二篇</a></div><en-media type="image/png" hash="11111111111111111111111111111111" /></en-note>',
        resources: [pngResource('11111111111111111111111111111111', 'photo.png')]
      },
      {
        guid: 'note-2', title: '会议纪要', created: TS, updated: TS, tags: ['工作', '重要'],
        content: '<en-note><div>正文二</div></en-note>', resources: []
      },
      {
        guid: 'note-3', title: '特殊:字符?*', created: TS, updated: TS,
        content: '<en-note><div>附件</div><en-media type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hash="22222222222222222222222222222222" /><en-media type="application/pdf" hash="33333333333333333333333333333333" /></en-note>',
        resources: [
          {
            guid: 'r-xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            attributes: { fileName: '报表.xlsx' },
            data: { body: XLSX_BODY, bodyHash: Buffer.from('22222222222222222222222222222222', 'hex') }
          },
          {
            guid: 'r-pdf', mime: 'application/pdf',
            attributes: { fileName: '无扩展名' },
            data: { body: PDF_BODY, bodyHash: Buffer.from('33333333333333333333333333333333', 'hex') }
          }
        ]
      },
      {
        guid: 'note-5', title: '同名图片',
        content: `<en-note><en-media type="image/png" hash="${PNG_BODY_2_HASH}" /></en-note>`,
        resources: [pngResource(PNG_BODY_2_HASH, 'photo.png', PNG_BODY_2)]
      }
    ];

    // 未包含在 groups 里的 note-5 也补进 plan，确保文件名映射存在
    plan.noteByGuid.set('note-5', {
      guid: 'note-5', title: '同名图片', notebookGuid: 'nb-1', notebookDir: '工作笔记',
      fileName: '同名图片.md', relPath: '工作笔记/同名图片.md', vaultPath: '工作笔记/同名图片.md'
    });

    const stats1 = await exporter.exportNotebook(plan, groups[0], notes1, { linkStyle: 'standard' });
    assert.strictEqual(stats1.exported, 4);
    assert.strictEqual(stats1.failed, 0);

    const workDir = path.join(tmpDir, 'task-md-1', 'markdown', '工作笔记');
    const note1Md = fs.readFileSync(path.join(workDir, '会议纪要.md'), 'utf-8');
    assert.ok(note1Md.startsWith('---\ntitle: "会议纪要"\nnotebook: "工作笔记"\n'));
    assert.ok(note1Md.includes('created: 2026-12-21T08:00:00.000Z'));
    assert.ok(note1Md.includes('source: yinxiang'));
    assert.ok(note1Md.includes('![photo.png](./assets/photo.png)'));
    assert.ok(note1Md.includes('[第二篇](会议纪要%20%282%29.md)'));

    const note2Md = fs.readFileSync(path.join(workDir, '会议纪要 (2).md'), 'utf-8');
    assert.ok(note2Md.includes('tags:\n  - "工作"\n  - "重要"'));

    // 原始 .xlsx 扩展名保留；无扩展名附件按 MIME 补 .pdf
    assert.ok(fs.existsSync(path.join(workDir, 'assets', 'photo.png')));
    assert.ok(fs.existsSync(path.join(workDir, 'assets', '报表.xlsx')));
    assert.ok(fs.existsSync(path.join(workDir, 'assets', '无扩展名.pdf')));

    // 同 notebook 同名不同内容资源追加 hash 前缀
    const photo2Hash = PNG_BODY_2_HASH;
    assert.ok(fs.existsSync(path.join(workDir, 'assets', `photo_${photo2Hash.slice(0, 8)}.png`)));
    const note5Md = fs.readFileSync(path.join(workDir, '同名图片.md'), 'utf-8');
    assert.ok(note5Md.includes(`photo_${photo2Hash.slice(0, 8)}.png`));

    // 跨笔记本链接
    const notes2 = [{
      guid: 'note-4', title: '生活', created: TS, updated: TS,
      content: '<en-note><div><a href="evernote:///view/1/s65/note-1/note-1/">会议纪要</a></div></en-note>',
      resources: []
    }];
    await exporter.exportNotebook(plan, groups[1], notes2, { linkStyle: 'standard' });
    const lifeMd = fs.readFileSync(path.join(tmpDir, 'task-md-1', 'markdown', '生活笔记', '生活.md'), 'utf-8');
    assert.ok(lifeMd.includes('[会议纪要](../工作笔记/会议纪要.md)'));
  });

  await test('导出器：Obsidian 风格输出 ![[...]] 与 [[...]]', async () => {
    const groups = [{
      guid: 'nb-1',
      name: '工作笔记',
      notes: [
        { guid: 'n1', title: '第一篇' },
        { guid: 'n2', title: '第二篇' }
      ]
    }];
    const plan = exporter.createPlan('task-md-2', groups);
    const notes = [
      {
        guid: 'n1', title: '第一篇', created: TS, updated: TS,
        content: '<en-note><en-media type="image/png" hash="55555555555555555555555555555555" /><div><a href="evernote:///view/1/s65/n2/n2/">第二篇</a></div></en-note>',
        resources: [pngResource('55555555555555555555555555555555', 'diagram.png')]
      },
      {
        guid: 'n2', title: '第二篇', created: TS, updated: TS,
        content: '<en-note><div>正文</div></en-note>', resources: []
      }
    ];
    await exporter.exportNotebook(plan, groups[0], notes, { linkStyle: 'obsidian' });
    const md = fs.readFileSync(path.join(tmpDir, 'task-md-2', 'markdown', '工作笔记', '第一篇.md'), 'utf-8');
    assert.ok(md.includes('![[工作笔记/assets/diagram.png]]'));
    assert.ok(md.includes('[[工作笔记/第二篇|第二篇]]'));
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\n共 ${passed} 项通过${process.exitCode ? '，存在失败项' : ''}`);
  process.exit(process.exitCode || 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
