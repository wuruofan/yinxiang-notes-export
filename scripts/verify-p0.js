/**
 * P0 修复验证脚本
 *
 * 覆盖：
 *   P0-1 未同步笔记（missingGuids）导出不因重复 addTaskNotes 失败
 *   P0-2 缓存命中路径导出 ENEX 仍包含图片/附件资源；缓存元数据缺失时回退 API
 *   P0-3 ENEX 时间戳使用 UTC（东八区下不再偏移 8 小时）
 *
 * 运行：npm run verify:p0
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 测试隔离：独立 SQLite 文件，降低日志噪音
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yx-verify-p0-'));
process.env.STORAGE_DB_PATH = path.join(tmpDir, 'storage.db');
process.env.LOG_LEVEL = 'error';

// 用假 EvernoteService 替换真实 SDK 调用（必须在 require export.controller 之前）
const evernoteModulePath = require.resolve('../server/services/evernote');
const callCounts = { getNoteWithResources: 0 };

const RESOURCE_BODY = Buffer.from('fake-png-binary-content-for-enex-test');
const RESOURCE_BASE64 = RESOURCE_BODY.toString('base64');
const NOTE_TS = Date.UTC(2026, 11, 21, 8, 0, 0);

const fixtureNotes = {
  'note-missing': {
    guid: 'note-missing',
    title: '缺失笔记（未同步）',
    notebookGuid: 'nb-1',
    created: NOTE_TS,
    updated: NOTE_TS,
    content: '<en-note><div>missing note body</div></en-note>',
    resources: []
  },
  'note-synced': {
    guid: 'note-synced',
    title: '已同步笔记（带图片）',
    notebookGuid: 'nb-1',
    created: NOTE_TS,
    updated: NOTE_TS,
    content: '<en-note><div>synced note body</div><en-media type="image/png" hash="abc"/></en-note>',
    resources: [
      {
        guid: 'res-1',
        mime: 'image/png',
        width: 640,
        height: 480,
        attributes: { fileName: 'photo.png' },
        data: { body: RESOURCE_BODY, size: RESOURCE_BODY.length }
      }
    ]
  }
};

class FakeEvernoteService {
  constructor(token, noteStoreUrl) {
    this.token = token;
    this.noteStoreUrl = noteStoreUrl;
  }

  async getNotebook(guid) {
    return { guid, name: '测试笔记本' };
  }

  async getNote(guid, withContent = false) {
    const note = fixtureNotes[guid];
    if (!note) throw new Error(`Unknown note ${guid}`);
    return {
      guid: note.guid,
      title: note.title,
      notebookGuid: note.notebookGuid,
      created: note.created,
      updated: note.updated,
      content: withContent ? note.content : undefined
    };
  }

  async getNoteWithResources(guid) {
    callCounts.getNoteWithResources++;
    const note = fixtureNotes[guid];
    if (!note) throw new Error(`Unknown note ${guid}`);
    return { ...note, contentHash: 'md5-placeholder' };
  }
}

require.cache[evernoteModulePath] = {
  id: evernoteModulePath,
  filename: evernoteModulePath,
  loaded: true,
  exports: FakeEvernoteService
};

const storageService = require('../server/services/storage.service');
const cacheService = require('../server/services/cache.service');
const enexExporter = require('../server/services/enex-exporter');
const exportController = require('../server/controllers/export.controller');

const auth = { token: 'fake-token', noteStoreUrl: 'https://example.invalid/notestore' };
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

function readEnex(taskId, notebookName = '测试笔记本') {
  const filePath = path.join(enexExporter.getExportDir(), taskId, 'enex', `${notebookName}.enex`);
  return fs.readFileSync(filePath, 'utf-8');
}

async function runExport(taskId, noteGuids) {
  callCounts.getNoteWithResources = 0;
  storageService.createExportTask({ id: taskId, total: noteGuids.length, config: {} });
  storageService.addTaskNotes(taskId, noteGuids);
  storageService.updateExportTask(taskId, { status: 'processing' });
  await exportController._processEnexExport(taskId, noteGuids, auth);
  return storageService.getExportTask(taskId);
}

async function main() {
  console.log('验证 P0 修复...\n');
  storageService.init();
  storageService.upsertNotebooks([{ guid: 'nb-1', name: '测试笔记本' }]);
  // 只同步 note-synced，note-missing 模拟“SQLite 中没有的笔记”
  storageService.upsertNotes([
    { guid: 'note-synced', title: '已同步笔记（带图片）', notebookGuid: 'nb-1', created: NOTE_TS, updated: NOTE_TS }
  ]);

  const taskIds = [];

  await test('P0-1 addTaskNotes 重复加入同一笔记不抛主键冲突', async () => {
    const taskId = 'verify-p0-dup';
    taskIds.push(taskId);
    storageService.createExportTask({ id: taskId, total: 1, config: {} });
    storageService.addTaskNotes(taskId, ['note-missing']);
    storageService.addTaskNotes(taskId, ['note-missing']);
    assert.strictEqual(storageService.getTaskNoteStats(taskId).pending, 1);
  });

  await test('P0-1 导出未同步笔记（missingGuids 路径）任务正常完成', async () => {
    const taskId = 'verify-p0-missing';
    taskIds.push(taskId);
    const task = await runExport(taskId, ['note-missing']);
    assert.strictEqual(task.status, 'completed');
    assert.strictEqual(task.exported_count, 1);
    assert.strictEqual(storageService.getTaskNoteStats(taskId).exported, 1);
    assert.ok(readEnex(taskId).includes('<title>缺失笔记（未同步）</title>'));
  });

  await test('P0-2 首次导出（API）写入缓存，ENEX 含资源数据', async () => {
    const taskId = 'verify-p0-cache-1';
    taskIds.push(taskId);
    await runExport(taskId, ['note-synced']);
    assert.strictEqual(callCounts.getNoteWithResources, 1);
    const enex = readEnex(taskId);
    assert.ok(enex.includes(RESOURCE_BASE64), 'ENEX 应包含 base64 资源数据');
    assert.ok(enex.includes('<file-name>photo.png</file-name>'));
    const cached = storageService.getNoteByGuid('note-synced');
    assert.ok(cached.cached_at, '导出后应标记缓存时间');
  });

  await test('P0-2 缓存命中导出：不调用 API 且 ENEX 仍含图片资源', async () => {
    const taskId = 'verify-p0-cache-2';
    taskIds.push(taskId);
    const task = await runExport(taskId, ['note-synced']);
    assert.strictEqual(callCounts.getNoteWithResources, 0, '缓存命中时不应再请求笔记 API');
    assert.strictEqual(task.status, 'completed');
    const enex = readEnex(taskId);
    assert.ok(enex.includes(RESOURCE_BASE64), '缓存命中的 ENEX 必须仍包含 base64 资源数据');
    assert.ok(enex.includes('<mime>image/png</mime>'));
    assert.ok(enex.includes('<width>640</width>'));
    assert.ok(enex.includes('<file-name>photo.png</file-name>'));
  });

  await test('P0-2 旧缓存缺少 resources.json 时回退 API，不丢资源', async () => {
    const taskId = 'verify-p0-cache-3';
    taskIds.push(taskId);
    const { resourcesDir } = cacheService.getNoteCachePaths('note-synced');
    fs.rmSync(path.join(resourcesDir, 'resources.json'), { force: true });

    await runExport(taskId, ['note-synced']);
    assert.strictEqual(callCounts.getNoteWithResources, 1, '元数据缺失应回退 API 重新获取');
    const enex = readEnex(taskId);
    assert.ok(enex.includes(RESOURCE_BASE64));
  });

  await test('P0-3 ENEX 时间戳按 UTC 输出（东八区不偏移）', async () => {
    // 校验函数与独立 UTC 期望值一致
    const formatted = enexExporter.formatTimestamp(NOTE_TS);
    const expected = new Date(NOTE_TS).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    assert.strictEqual(formatted, expected);
    assert.strictEqual(formatted, '20261221T080000Z');

    // 东八区下再验证一次
    const prevTZ = process.env.TZ;
    process.env.TZ = 'Asia/Shanghai';
    const localOffsetCheck = enexExporter.formatTimestamp(NOTE_TS);
    process.env.TZ = prevTZ;
    assert.strictEqual(localOffsetCheck, '20261221T080000Z');
  });

  // 清理
  for (const taskId of taskIds) {
    await enexExporter.cleanupTask(taskId);
    storageService.deleteExportTask(taskId);
  }
  await cacheService.clearCache('note-synced');
  await cacheService.clearCache('note-missing');
  storageService.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(`\n共 ${passed} 项通过${process.exitCode ? '，存在失败项' : ''}`);
  // 服务模块内部有常驻定时器，验证结束后显式退出
  process.exit(process.exitCode || 0);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
