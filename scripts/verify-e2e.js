/**
 * 端到端（HTTP）验证脚本
 *
 * 启动真实 Express 服务（子进程）并注入假 EvernoteService，覆盖完整链路：
 *   同步元数据 → 导出指定笔记（含未同步笔记）→ 轮询进度 → 下载 ZIP → 解压 → 校验 .enex（XML 合法 + ENEX DTD 校验）
 *   → 二次导出（缓存命中）→ 校验资源不丢 → Markdown 格式 503 → 删除任务
 *
 * 运行：npm run verify:e2e
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const fixtures = require('./fixtures/evernote-fixtures');

const ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(ROOT, 'server/index.js');
const MOCK_PRELOAD = path.join(__dirname, 'fixtures/mock-evernote.js');
const DTD_PATH = path.join(__dirname, 'fixtures/evernote-export.dtd');
const CACHE_DIR = path.join(ROOT, 'cache');

const TOKEN = 'mock-token';
const NOTE_STORE_URL = 'https://example.invalid/notestore';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yx-verify-e2e-'));
const DB_PATH = path.join(tmpDir, 'storage.db');

let passed = 0;
let failed = 0;
const createdTaskIds = [];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitNextSecond() {
  // taskId 为秒级时间戳，避免连续任务落在同一秒
  const remainder = Date.now() % 1000;
  await sleep(1000 - remainder + 30);
}

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  PASS  ${name}`);
    })
    .catch(err => {
      failed++;
      console.error(`  FAIL  ${name}`);
      console.error(`        ${err.stack || err.message}`);
    });
}

function authQuery() {
  return `token=${encodeURIComponent(TOKEN)}&noteStoreUrl=${encodeURIComponent(NOTE_STORE_URL)}`;
}

class ApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
  }

  async request(method, endpoint, body) {
    const headers = { 'Content-Type': 'application/json' };
    const options = { method, headers };
    if (body !== undefined) options.body = JSON.stringify(body);
    const res = await fetch(this.baseUrl + endpoint, options);
    const contentType = res.headers.get('content-type') || '';
    const payload = contentType.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, payload };
  }

  post(endpoint, body) {
    return this.request('POST', endpoint, { token: TOKEN, noteStoreUrl: NOTE_STORE_URL, ...body });
  }

  getJson(endpoint) {
    const sep = endpoint.includes('?') ? '&' : '?';
    return this.request('GET', `${endpoint}${sep}${authQuery()}`);
  }

  getBinary(endpoint) {
    const sep = endpoint.includes('?') ? '&' : '?';
    return this.request('GET', `${endpoint}${sep}${authQuery()}`);
  }

  deleteJson(endpoint) {
    const sep = endpoint.includes('?') ? '&' : '?';
    return this.request('DELETE', `${endpoint}${sep}${authQuery()}`);
  }
}

async function waitForProgress(api, taskId, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const res = await api.getJson(`/api/export/progress/${taskId}`);
    assert.strictEqual(res.status, 200, `progress HTTP ${res.status}: ${JSON.stringify(res.payload)}`);
    last = res.payload.data;
    if (last.status === 'completed' || last.status === 'failed') return last;
    await sleep(150);
  }
  throw new Error(`progress timeout, last=${JSON.stringify(last)}`);
}

function downloadAndExtract(api, taskId, label, format = 'enex') {
  return api.getBinary(`/api/export/download/${taskId}?format=${format}`).then(res => {
    assert.strictEqual(res.status, 200, `download HTTP ${res.status}`);
    assert.ok((res.headers.get('content-type') || '').includes('application/zip'), 'content-type 应为 application/zip');
    const zipPath = path.join(tmpDir, `${label}.zip`);
    fs.writeFileSync(zipPath, res.payload);
    const extractDir = path.join(tmpDir, label);
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', extractDir]);
    return { zipPath, extractDir };
  });
}

function validateEnex(enexPath) {
  // XML 合法性 + ENEX DTD 校验（--nonet 避免访问远程 DTD）
  execFileSync('xmllint', ['--nonet', '--noout', '--dtdvalid', DTD_PATH, enexPath], { stdio: 'pipe' });
}

function cleanFixtureCachesAndExports(taskIds) {
  for (const taskId of taskIds) {
    fs.rmSync(path.join(CACHE_DIR, 'exports', taskId), { recursive: true, force: true });
  }
  for (const guid of Object.keys(fixtures.fullNotes)) {
    const baseDir = path.join(CACHE_DIR, 'notes', guid.substring(0, 2), guid);
    fs.rmSync(baseDir, { recursive: true, force: true });
    const prefixDir = path.dirname(baseDir);
    try {
      if (fs.existsSync(prefixDir) && fs.readdirSync(prefixDir).length === 0) fs.rmdirSync(prefixDir);
    } catch (_) { /* ignore */ }
  }
}

async function main() {
  console.log('端到端验证（真实 HTTP 服务 + 假 EvernoteService）...\n');

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const api = new ApiClient(baseUrl);

  let serverLog = '';
  const child = spawn(process.execPath, ['--require', MOCK_PRELOAD, SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      STORAGE_DB_PATH: DB_PATH,
      // 测试用空配置，避免读到项目根目录的真实 token
      CONFIG_PATH: path.join(tmpDir, 'config.json'),
      LOG_LEVEL: 'error'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', d => { serverLog += d.toString(); });
  child.stderr.on('data', d => { serverLog += d.toString(); });

  try {
    // 等待服务就绪
    let ready = false;
    const readyDeadline = Date.now() + 10000;
    while (Date.now() < readyDeadline) {
      try {
        const res = await fetch(`${baseUrl}/api/auth/config`);
        if (res.ok) { ready = true; break; }
      } catch (_) {
        // 继续等待
      }
      await sleep(150);
    }
    assert.ok(ready, `服务未就绪，日志：\n${serverLog}`);

    await check('未提供凭证访问受保护接口返回 401', async () => {
      const res = await api.request('POST', '/api/export/start', { noteGuids: ['note-a'] });
      assert.strictEqual(res.status, 401);
    });

    await check('同步元数据写入 SQLite 并返回笔记本/笔记', async () => {
      const res = await api.post('/api/sync/metadata', { afterUsn: 0 });
      assert.strictEqual(res.status, 200, JSON.stringify(res.payload));
      const data = res.payload.data;
      assert.strictEqual(data.notebooks.length, 2);
      assert.strictEqual(data.notes.length, 3);
      assert.strictEqual(data.cachedCount, 0);
      assert.ok(data.notes.some(n => n.guid === 'note-a'));
      assert.ok(!data.notes.some(n => n.guid === 'note-unsynced'));
    });

    let firstTaskId = null;
    await check('导出指定笔记（含未同步笔记）任务完成且计数正确', async () => {
      await waitNextSecond();
      const res = await api.post('/api/export/start', { noteGuids: ['note-a', 'note-b', 'note-unsynced'] });
      assert.strictEqual(res.status, 200, JSON.stringify(res.payload));
      firstTaskId = res.payload.data.taskId;
      createdTaskIds.push(firstTaskId);
      assert.strictEqual(res.payload.data.total, 3);

      const progress = await waitForProgress(api, firstTaskId);
      assert.strictEqual(progress.status, 'completed');
      assert.strictEqual(progress.total, 3);
      assert.strictEqual(progress.exportedCount, 3);
      assert.strictEqual(progress.failedCount, 0);
      assert.strictEqual(progress.pendingCount, 0);
    });

    await check('下载 ZIP 结构正确，ENEX 通过 DTD 校验且内容/资源/时间戳正确', async () => {
      assert.ok(firstTaskId, '前置导出任务缺失');
      const { extractDir } = await downloadAndExtract(api, firstTaskId, 'run1');
      const enexPath = path.join(extractDir, firstTaskId, '工作笔记.enex');
      assert.ok(fs.existsSync(enexPath), 'ZIP 中应包含 工作笔记.enex');
      validateEnex(enexPath);

      const enex = fs.readFileSync(enexPath, 'utf-8');
      assert.ok(enex.includes('<title>会议纪要</title>'));
      assert.ok(enex.includes('<title>特殊字符 &amp; &lt;标签&gt; &quot;引号&quot;</title>'));
      assert.ok(enex.includes('<title>未同步笔记</title>'), '未同步笔记应出现在导出结果中');
      assert.ok(enex.includes('<created>20261221T080000Z</created>'));
      assert.ok(enex.includes('<updated>20261221T080000Z</updated>'));
      assert.ok(enex.includes(fixtures.PNG_BODY.toString('base64')), '应包含图片 base64 数据');
      assert.ok(enex.includes('<mime>image/png</mime>'));
      assert.ok(enex.includes('<width>320</width>'));
      assert.ok(enex.includes('<height>240</height>'));
      assert.ok(enex.includes('<resource-attributes><file-name>diagram.png</file-name></resource-attributes>'));
      assert.ok(enex.includes('特殊字符测试 ]]]]><![CDATA[> 结束'), 'CDATA 中的 ]]> 应被正确转义');
      assert.ok(!enex.includes('<guid>'), 'ENEX 不应包含 DTD 未定义的 <guid>');
      assert.ok(!enex.includes('<notebookGuid>'), 'ENEX 不应包含 DTD 未定义的 <notebookGuid>');
      assert.ok(!enex.includes('<fileName>'), '资源文件名应使用 DTD 定义的 file-name');
    });

    let secondTaskId = null;
    await check('同笔记二次导出（缓存命中）：不再丢资源，ENEX 仍通过 DTD 校验', async () => {
      await waitNextSecond();
      const res = await api.post('/api/export/start', { noteGuids: ['note-a'] });
      assert.strictEqual(res.status, 200, JSON.stringify(res.payload));
      secondTaskId = res.payload.data.taskId;
      createdTaskIds.push(secondTaskId);
      assert.notStrictEqual(secondTaskId, firstTaskId);

      const progress = await waitForProgress(api, secondTaskId);
      assert.strictEqual(progress.status, 'completed');
      assert.strictEqual(progress.exportedCount, 1);
      assert.strictEqual(progress.failedCount, 0);

      const { extractDir } = await downloadAndExtract(api, secondTaskId, 'run2');
      const enexPath = path.join(extractDir, secondTaskId, '工作笔记.enex');
      validateEnex(enexPath);
      const enex = fs.readFileSync(enexPath, 'utf-8');
      assert.ok(enex.includes(fixtures.PNG_BODY.toString('base64')), '缓存命中时 ENEX 仍应包含图片数据');
      assert.ok(enex.includes('<file-name>diagram.png</file-name>'));
    });

    let thirdTaskId = null;
    await check('按笔记本导出：已同步 + 未同步笔记本混合均能导出，PDF 附件通过 DTD 校验', async () => {
      await waitNextSecond();
      const res = await api.post('/api/export/start', { notebookGuids: ['nb-work', 'nb-life', 'nb-extra'] });
      assert.strictEqual(res.status, 200, JSON.stringify(res.payload));
      thirdTaskId = res.payload.data.taskId;
      createdTaskIds.push(thirdTaskId);
      assert.strictEqual(res.payload.data.total, 4, '工作笔记2条 + 生活笔记1条 + 未同步笔记本1条');

      const progress = await waitForProgress(api, thirdTaskId);
      assert.strictEqual(progress.status, 'completed');
      assert.strictEqual(progress.exportedCount, 4);
      assert.strictEqual(progress.failedCount, 0);

      const { extractDir } = await downloadAndExtract(api, thirdTaskId, 'run3');
      const workEnex = path.join(extractDir, thirdTaskId, '工作笔记.enex');
      const lifeEnex = path.join(extractDir, thirdTaskId, '生活笔记.enex');
      const extraEnex = path.join(extractDir, thirdTaskId, '未同步笔记本.enex');
      for (const p of [workEnex, lifeEnex, extraEnex]) {
        assert.ok(fs.existsSync(p), `缺少导出文件 ${path.basename(p)}`);
        validateEnex(p);
      }

      const lifeContent = fs.readFileSync(lifeEnex, 'utf-8');
      assert.ok(lifeContent.includes(fixtures.PDF_BODY.toString('base64')));
      assert.ok(lifeContent.includes('<file-name>contract.pdf</file-name>'));
      assert.ok(!lifeContent.includes('<width>0</width>'), '宽高为 0 时不应输出 width');

      const extraContent = fs.readFileSync(extraEnex, 'utf-8');
      assert.ok(extraContent.includes('<title>未同步笔记本里的笔记</title>'));
    });

    await check('Markdown 下载（标准风格）：目录/frontmatter/资源/待办/内部链接正确', async () => {
      assert.ok(firstTaskId, '前置导出任务缺失');
      const { extractDir } = await downloadAndExtract(api, firstTaskId, 'md1', 'markdown');
      const workDir = path.join(extractDir, firstTaskId, '工作笔记');
      const meetingMd = path.join(workDir, '会议纪要.md');
      const specialMd = path.join(workDir, '特殊字符 & 标签 引号.md');
      const unsyncedMd = path.join(workDir, '未同步笔记.md');
      for (const p of [meetingMd, specialMd, unsyncedMd]) {
        assert.ok(fs.existsSync(p), `缺少 Markdown 文件 ${path.basename(p)}`);
      }

      // 图片资源按 assets 落盘且内容一致
      const assetPath = path.join(workDir, 'assets', 'diagram.png');
      assert.ok(fs.existsSync(assetPath), '缺少 assets/diagram.png');
      assert.deepStrictEqual(fs.readFileSync(assetPath), fixtures.PNG_BODY);

      const md = fs.readFileSync(meetingMd, 'utf-8');
      assert.ok(md.startsWith('---\ntitle: "会议纪要"\nnotebook: "工作笔记"\n'), 'frontmatter 应包含 title 与 notebook');
      assert.ok(md.includes('created: 2026-12-21T08:00:00.000Z'));
      assert.ok(md.includes('updated: 2026-12-21T08:00:00.000Z'));
      assert.ok(md.includes('source: yinxiang'));
      assert.ok(md.includes('正文 A'));
      assert.ok(md.includes('- [x] 待办已完成'));
      assert.ok(md.includes('- [ ] 待办未完成'));
      assert.ok(md.includes('![diagram.png](./assets/diagram.png)'), '标准风格应使用相对图片链接');
      assert.ok(md.includes('[去看特殊笔记](特殊字符%20&%20标签%20引号.md)'), '内部链接应指向同任务内目标笔记');
      assert.ok(!md.includes('evernote://'), '不应残留 evernote:// 链接');

      const specialContent = fs.readFileSync(specialMd, 'utf-8');
      assert.ok(specialContent.includes('特殊字符测试 \\]\\]> 结束'), '特殊字符应按 Markdown 规则转义保留');
    });

    let obsidianTaskId = null;
    await check('Markdown 下载（Obsidian 风格）：生成 ![[...]] / [[...]] 双链', async () => {
      await waitNextSecond();
      const res = await api.post('/api/export/start', {
        noteGuids: ['note-a', 'note-b', 'note-c'],
        linkStyle: 'obsidian'
      });
      assert.strictEqual(res.status, 200, JSON.stringify(res.payload));
      obsidianTaskId = res.payload.data.taskId;
      createdTaskIds.push(obsidianTaskId);
      const progress = await waitForProgress(api, obsidianTaskId);
      assert.strictEqual(progress.status, 'completed');
      assert.strictEqual(progress.exportedCount, 3, JSON.stringify(progress));

      const { extractDir } = await downloadAndExtract(api, obsidianTaskId, 'md2', 'markdown');
      const meetingMd = path.join(extractDir, obsidianTaskId, '工作笔记', '会议纪要.md');
      const contractMd = path.join(extractDir, obsidianTaskId, '生活笔记', '合同附件.md');
      const md = fs.readFileSync(meetingMd, 'utf-8');
      assert.ok(md.includes('![[工作笔记/assets/diagram.png]]'), '图片应为 Obsidian 嵌入语法');
      assert.ok(md.includes('[[工作笔记/特殊字符 & 标签 引号|特殊字符 & 标签 引号]]'), '内部链接应为双链');
      assert.ok(fs.existsSync(path.join(extractDir, obsidianTaskId, '工作笔记', 'assets', 'diagram.png')));

      const contract = fs.readFileSync(contractMd, 'utf-8');
      assert.ok(contract.includes('[[生活笔记/assets/contract.pdf|contract.pdf]]'), '附件应为双链');
      assert.deepStrictEqual(
        fs.readFileSync(path.join(extractDir, obsidianTaskId, '生活笔记', 'assets', 'contract.pdf')),
        fixtures.PDF_BODY
      );
    });

    await check('任务列表接口返回已完成任务及 Markdown/ENEX 可用状态', async () => {
      const res = await api.getJson('/api/export/tasks');
      assert.strictEqual(res.status, 200, JSON.stringify(res.payload));
      const tasks = res.payload.data;
      assert.ok(Array.isArray(tasks));
      const found = tasks.find(t => t.taskId === obsidianTaskId);
      assert.ok(found, '应包含刚完成的 Obsidian 风格任务');
      assert.strictEqual(found.hasMarkdown, true);
      assert.strictEqual(found.hasEnex, true);
      assert.strictEqual(found.linkStyle, 'obsidian');
    });

    await check('删除任务后再次查询进度返回 404', async () => {
      assert.ok(secondTaskId, '前置导出任务缺失');
      const del = await api.deleteJson(`/api/export/task/${secondTaskId}`);
      assert.strictEqual(del.status, 200, JSON.stringify(del.payload));
      assert.strictEqual(del.payload.data.deleted, true);

      const progress = await api.getJson(`/api/export/progress/${secondTaskId}`);
      assert.strictEqual(progress.status, 404);
    });

    await check('配置接口不回传明文 Token，且未传凭证时回退到本地配置', async () => {
      const secret = 'secret-token-verify-only';
      const save = await fetch(`${baseUrl}/api/auth/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: secret, noteStoreUrl: NOTE_STORE_URL })
      });
      assert.strictEqual(save.status, 200, await save.text());

      const res = await fetch(`${baseUrl}/api/auth/config`);
      const body = await res.json();
      assert.strictEqual(body.data.hasConfig, true);
      assert.strictEqual(body.data.hasToken, true);
      assert.strictEqual(body.data.token, '', '不应回传明文 Token');
      assert.ok(!JSON.stringify(body).includes(secret), '响应中不应出现 Token 明文');

      // 不携带任何凭证访问受保护接口，服务端应使用 config.json 中保存的凭证
      const tasks = await fetch(`${baseUrl}/api/export/tasks`);
      assert.strictEqual(tasks.status, 200, `未传凭证时应回退本地配置，实际 ${tasks.status}`);
    });

    await check('拒绝外部来源的 CORS 与非本机 Host 访问', async () => {
      const evil = await fetch(`${baseUrl}/api/auth/config`, { headers: { Origin: 'https://evil.example' } });
      assert.strictEqual(evil.headers.get('access-control-allow-origin'), null, '不应向外部 Origin 放行 CORS');
      const localOrigin = `http://localhost:${port}`;
      const local = await fetch(`${baseUrl}/api/auth/config`, { headers: { Origin: localOrigin } });
      assert.ok(local.headers.get('access-control-allow-origin'), '本机来源应正常放行');

      const status = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port,
          path: '/api/auth/config',
          headers: { Host: 'evil.example' }
        }, r => {
          r.resume();
          resolve(r.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      assert.strictEqual(status, 403, '非本机 Host（DNS rebinding）应被拒绝');
    });
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    cleanFixtureCachesAndExports(createdTaskIds);
    // 清理本次测试产生的空目录（若为空）
    for (const dir of [path.join(CACHE_DIR, 'notes'), path.join(CACHE_DIR, 'exports')]) {
      try {
        if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch (_) { /* ignore */ }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n共 ${passed + failed} 项，通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
