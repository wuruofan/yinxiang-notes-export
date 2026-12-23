/**
 * 同步与认证修复验证脚本
 *
 * 覆盖：
 *   - SDK 2.0.5 getEndpoint 双斜杠问题（//edam/user -> 400）已修正
 *   - getAllSyncData 按 chunkHighUSN 翻页直到 updateCount，不再固定 10 页截断
 *   - 同步结果不完整时抛错，不静默返回残缺数据
 *   - 返回的 usn 是同步块 updateCount，不是最后一个笔记本的 USN
 *
 * 运行：npm run verify:sync
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 避免 logger 输出干扰，并用临时 SQLite 隔离同步落库测试
process.env.LOG_LEVEL = 'error';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yx-verify-sync-'));
process.env.STORAGE_DB_PATH = path.join(tmpDir, 'storage.db');

const EvernoteService = require('../server/services/evernote');
const storageService = require('../server/services/storage.service');
const syncController = require('../server/controllers/sync.controller');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    process.exitCode = 1;
  }
}

function makeSyncChunk({ highUsn, updateCount, notes = [], notebooks = [] }) {
  return { chunkHighUSN: highUsn, updateCount, notes, notebooks };
}

(async () => {
  console.log('\n同步与认证修复验证\n');

  const svc = new EvernoteService('fake-token', 'https://app.yinxiang.com/shard/s1/notestore');

  await check('getEndpoint 不再产生双斜杠（出站要求：https://app.yinxiang.com/edam/user）', () => {
    assert.strictEqual(svc.client.getEndpoint('/edam/user'), 'https://app.yinxiang.com/edam/user');
    assert.strictEqual(svc.client.getEndpoint('edam/user'), 'https://app.yinxiang.com/edam/user');
  });

  await check('getAllSyncData 跨多个同步块完整翻页（每块仅 2 条也取全）', async () => {
    const chunks = [
      makeSyncChunk({
        highUsn: 2, updateCount: 7,
        notebooks: [{ guid: 'nb-1', name: '工作', updateSequenceNum: 1, serviceUpdated: null }],
        notes: [
          { guid: 'n1', title: '笔记1', notebookGuid: 'nb-1', created: 1, updated: 1 },
          { guid: 'n2', title: '笔记2', notebookGuid: 'nb-1', created: 2, updated: 2 }
        ]
      }),
      makeSyncChunk({
        highUsn: 4, updateCount: 7,
        notebooks: [],
        notes: [
          { guid: 'n3', title: '笔记3', notebookGuid: 'nb-1', created: 3, updated: 3 },
          { guid: 'n4', title: '笔记4', notebookGuid: 'nb-1', created: 4, updated: 4 }
        ]
      }),
      makeSyncChunk({
        highUsn: 7, updateCount: 7,
        notebooks: [{ guid: 'nb-2', name: '生活', updateSequenceNum: 3, serviceUpdated: null }],
        notes: [
          { guid: 'n5', title: '笔记5', notebookGuid: 'nb-2', created: 5, updated: 5 },
          { guid: 'n6', title: '笔记6', notebookGuid: 'nb-2', created: 6, updated: 6 }
        ]
      })
    ];

    const seenAfterUsn = [];
    svc.getSyncChunk = async (afterUsn) => {
      seenAfterUsn.push(afterUsn);
      const chunk = chunks.shift();
      if (!chunk) throw new Error('it 不应再请求更多同步块');
      return chunk;
    };

    const result = await svc.getAllSyncData();
    assert.strictEqual(result.notes.length, 6);
    assert.strictEqual(result.notebooks.length, 2);
    // 第一次从 0 开始，之后必须跟上 chunkHighUSN，而不是固定 10 页后截断
    assert.deepStrictEqual(seenAfterUsn, [0, 2, 4]);
    // usn 应为 updateCount，而不是最后一个笔记本的 updateSequenceNum(3)
    assert.strictEqual(result.usn, 7);
  });

  await check('同步块在未达到 updateCount 时提前卡住会抛错（不静默返回残缺数据）', async () => {
    svc.getSyncChunk = async () => makeSyncChunk({
      highUsn: 100,
      updateCount: 100, // 第一块即完成，不会抛错；下面再用 stuck 场景覆盖
      notes: [],
      notebooks: []
    });
    const ok = await svc.getAllSyncData();
    assert.strictEqual(ok.notes.length, 0);

    // 场景：第一块 chunkHighUSN 未到达 updateCount，但后续无法前进
    let call = 0;
    svc.getSyncChunk = async () => {
      call++;
      if (call === 1) return makeSyncChunk({ highUsn: 5, updateCount: 50, notes: [{ guid: 'a', title: 't', notebookGuid: 'nb', created: 1, updated: 1 }] });
      return makeSyncChunk({ highUsn: 5, updateCount: 50, notes: [] }); // 不再前进
    };
    let threw = false;
    try {
      await svc.getAllSyncData();
    } catch (e) {
      threw = true;
      assert.ok(e.message.includes('同步数据不完整'), `错误信息应说明不完整，实际: ${e.message}`);
    }
    assert.ok(threw, '不完整同步应当抛错');
  });

  await check('最多 500 块保护仍生效（防止服务端异常导致无限循环）', async () => {
    let n = 0;
    svc.getSyncChunk = async () => {
      n++;
      return makeSyncChunk({ highUsn: n, updateCount: 999999, notes: [] });
    };
    // 500 块之间各有 200ms 限速等待，测试里把定时器改为立即执行避免耗时 100s
    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args);
    try {
      let threw = false;
      try {
        await svc.getAllSyncData();
      } catch (e) {
        threw = true;
        assert.ok(e.message.includes('同步数据不完整'));
      }
      assert.ok(threw);
      assert.strictEqual(n, 500);
    } finally {
      global.setTimeout = realSetTimeout;
    }
  });

  await check('回收站中的笔记（带 deleted 时间戳）不进入同步结果', async () => {
    svc.getSyncChunk = async () => makeSyncChunk({
      highUsn: 10,
      updateCount: 10,
      notes: [
        { guid: 'active-1', title: '正常笔记', notebookGuid: 'nb', created: 1, updated: 10 },
        { guid: 'trash-1', title: '回收站笔记', notebookGuid: 'nb', created: 2, updated: 5, deleted: 8 }
      ]
    });

    const result = await svc.getAllSyncData();
    assert.deepStrictEqual(result.notes.map(n => n.guid), ['active-1']);
    assert.strictEqual(result.deletedCount, 1);
  });

  await check('全量同步快照：已彻底删除（expunged）的笔记本与笔记被停用', async () => {
    storageService.init();
    const auth = { token: 'fake-token', noteStoreUrl: 'https://app.yinxiang.com/shard/s1/notestore' };
    const makeRes = () => ({
      statusCode: 200,
      payload: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return payload; }
    });
    const runSync = async (snapshot) => {
      const original = EvernoteService.prototype.getAllSyncData;
      EvernoteService.prototype.getAllSyncData = async () => snapshot;
      try {
        const res = makeRes();
        let nextErr = null;
        await syncController.getMetadata(
          { body: { afterUsn: 0 }, auth },
          res,
          (err) => { nextErr = err; }
        );
        assert.strictEqual(nextErr, null, `同步不应报错: ${nextErr && nextErr.message}`);
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(res.payload.success, true);
      } finally {
        EvernoteService.prototype.getAllSyncData = original;
      }
    };

    await runSync({
      usn: 10,
      notebooks: [
        { guid: 'nb-keep', name: '保留笔记本', stack: null, serviceUpdated: null },
        { guid: 'nb-expunged', name: '已彻底删除笔记本', stack: null, serviceUpdated: null }
      ],
      notes: [
        { guid: 'n-keep', title: '保留笔记', notebookGuid: 'nb-keep', created: 1, updated: 2 },
        { guid: 'n-expunged', title: '已彻底删除笔记', notebookGuid: 'nb-keep', created: 1, updated: 2 }
      ],
      deletedCount: 0
    });
    assert.deepStrictEqual(storageService.getActiveNotebooks().map(nb => nb.guid).sort(), ['nb-expunged', 'nb-keep']);
    assert.deepStrictEqual(storageService.getAllActiveNotes().map(n => n.guid).sort(), ['n-expunged', 'n-keep']);

    // 第二次同步快照里不再出现：模拟在服务端被彻底删除
    await runSync({
      usn: 20,
      notebooks: [{ guid: 'nb-keep', name: '保留笔记本', stack: null, serviceUpdated: null }],
      notes: [{ guid: 'n-keep', title: '保留笔记', notebookGuid: 'nb-keep', created: 1, updated: 2 }],
      deletedCount: 0
    });
    assert.deepStrictEqual(storageService.getActiveNotebooks().map(nb => nb.guid), ['nb-keep']);
    assert.deepStrictEqual(storageService.getAllActiveNotes().map(n => n.guid), ['n-keep']);
    // 旧记录保留在库里但标记为非活跃，而不是丢数据
    assert.strictEqual(storageService.getNotebookByGuid('nb-expunged').is_active, 0);
    assert.strictEqual(storageService.getNoteByGuid('n-expunged').is_active, 0);

    storageService.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  console.log(`\n共 ${passed} 项通过${failed ? `，${failed} 项失败` : ''}`);
  process.exit(process.exitCode || 0);
})().catch((err) => {
  console.error('脚本异常:', err);
  process.exit(1);
});
