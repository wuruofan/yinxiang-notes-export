# 同步 API + 选中逻辑重构 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现同步 API 一次性获取全部笔记本和笔记元数据，简化前端选中逻辑，支持导出断点续传和限流处理。

**Architecture:** 后端新增 `/api/sync/metadata` 接口，使用 Evernote `getFilteredSyncChunk` API 分页获取数据。前端状态结构简化为 `notesByNotebook` + `selectedGuids`，笔记本状态完全派生。localStorage 存储同步数据和导出任务进度，支持跨会话续传。

**Tech Stack:** Node.js + Express (后端)，原生 JS (前端)，Evernote SDK v2.0.5，localStorage (数据持久化)

---

## 文件结构

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `server/services/evernote.js` | 修改 | 新增 `getSyncChunk()` 和 `getAllSyncData()` |
| `server/controllers/sync.controller.js` | 新增 | 同步控制器，处理 `/api/sync/metadata` |
| `server/routes/sync.js` | 新增 | 同步路由定义 |
| `server/index.js` | 修改 | 注册同步路由 |
| `public/js/modules/api.module.js` | 修改 | 新增 `sync.getMetadata()` |
| `public/js/modules/state.module.js` | 修改 | 新增 `notesByNotebook` 状态结构 |
| `public/js/modules/export.module.js` | 重构 | 状态管理简化 + 断点续传 + 导出逻辑 |
| `public/js/modules/ui.module.js` | 修改 | 新增 `showDialog()` 和 `showToast()` |
| `public/css/style.css` | 修改 | 对话框和 Toast 样式 |
| `public/index.html` | 修改 | 对话框容器 HTML |

---

## Task 1: 后端 EvernoteService 同步方法

**Files:**
- Modify: `server/services/evernote.js`

- [ ] **Step 1: 添加 getSyncChunk 方法**

在 `server/services/evernote.js` 文件末尾，`module.exports` 之前添加：

```javascript
/**
 * 获取同步数据块
 * @param {number} afterUSN - 上次同步后的 USN
 * @param {number} maxEntries - 最大条目数
 */
async getSyncChunk(afterUSN = 0, maxEntries = 5000) {
  const noteStore = this.getNoteStore();

  const filter = new Evernote.NoteStore.SyncChunkFilter();
  filter.includeNotebooks = true;
  filter.includeNotes = true;
  filter.includeNoteResources = false;
  filter.includeExpunged = false;

  return await noteStore.getFilteredSyncChunk(afterUSN, maxEntries, filter);
}
```

- [ ] **Step 2: 添加 getAllSyncData 方法**

继续添加分页循环获取方法：

```javascript
/**
 * 获取全部同步数据（分页循环）
 * 每次获取 5000 条，循环直到全部获取
 * 最大循环 10 次，防止无限循环
 */
async getAllSyncData() {
  let usn = 0;
  let allNotebooks = [];
  let allNotes = [];
  let loopCount = 0;
  const MAX_LOOPS = 10;  // 安全限制：最多 50000 条笔记

  while (loopCount < MAX_LOOPS) {
    loopCount++;
    const chunk = await this.getSyncChunk(usn, 5000);

    allNotebooks.push(...(chunk.notebooks || []));
    allNotes.push(...(chunk.notes || []));

    // 检查是否获取完毕
    if (chunk.chunkHighUSN >= chunk.updateCount) {
      break;
    }

    usn = chunk.chunkHighUSN;

    // 控制请求频率，避免限流
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  // 笔记按更新时间倒序排序
  allNotes.sort((a, b) => b.updated - a.updated);

  // 提取笔记本数据
  const notebooks = allNotebooks.map(nb => ({
    guid: nb.guid,
    name: nb.name,
    stack: nb.stack || null,
    updateSequenceNum: nb.updateSequenceNum
  }));

  // 提取笔记数据
  const notes = allNotes.map(n => ({
    guid: n.guid,
    title: n.title,
    notebookGuid: n.notebookGuid,
    updated: n.updated
  }));

  // USN 取最后一个笔记本的 USN（如果有）
  const finalUsn = allNotebooks.length > 0
    ? allNotebooks[allNotebooks.length - 1].updateSequenceNum
    : 0;

  return {
    usn: finalUsn,
    notebooks,
    notes
  };
}
```

- [ ] **Step 3: 验证语法**

检查代码位置：方法应添加在 `getResource` 方法之后，`module.exports` 之前。

文件结构应为：
```
class EvernoteService {
  // ... 现有方法 ...

  async getResource(resourceGuid, withData = true) { ... }

  // 新增方法
  async getSyncChunk(afterUSN = 0, maxEntries = 5000) { ... }
  async getAllSyncData() { ... }
}

module.exports = EvernoteService;
```

- [ ] **Step 4: Commit**

```bash
git add server/services/evernote.js
git commit -m "feat: add getSyncChunk and getAllSyncData methods to EvernoteService"
```

---

## Task 2: 后端同步控制器

**Files:**
- Create: `server/controllers/sync.controller.js`

- [ ] **Step 1: 创建同步控制器**

创建文件 `server/controllers/sync.controller.js`：

```javascript
/**
 * 同步控制器
 * 处理同步元数据获取
 */

const EvernoteService = require('../services/evernote');
const { success, error } = require('../utils/response');
const logger = require('../utils/logger');

class SyncController {
  /**
   * 获取同步元数据
   * POST /api/sync/metadata
   */
  async getMetadata(req, res, next) {
    try {
      const { afterUsn = 0 } = req.body;

      logger.info('Starting sync metadata fetch', { afterUsn });

      const service = new EvernoteService(req.auth.token, req.auth.noteStoreUrl);
      const syncData = await service.getAllSyncData();

      logger.info('Sync metadata fetched successfully', {
        notebookCount: syncData.notebooks.length,
        noteCount: syncData.notes.length,
        usn: syncData.usn
      });

      return success(res, {
        usn: syncData.usn,
        notebooks: syncData.notebooks,
        notes: syncData.notes,
        syncedAt: new Date().toISOString()
      });
    } catch (err) {
      // 处理 Evernote 错误
      const errorCode = err?.errorCode;
      const errorMessage = err?.message || 'Unknown error';

      logger.error('Failed to sync metadata', {
        errorCode,
        errorMessage
      });

      // 限流特殊处理
      if (errorCode === 19 || err.message?.includes('RATE_LIMIT_REACHED')) {
        return error(res, 'API 限流，请稍后重试', 429);
      }

      // 认证过期
      if (errorCode === 8 || errorCode === 9) {
        return error(res, '认证已过期，请重新登录', 401);
      }

      next(err);
    }
  }
}

module.exports = new SyncController();
```

- [ ] **Step 2: Commit**

```bash
git add server/controllers/sync.controller.js
git commit -m "feat: add sync controller for metadata API"
```

---

## Task 3: 后端同步路由

**Files:**
- Create: `server/routes/sync.js`
- Modify: `server/index.js:40-45`

- [ ] **Step 1: 创建同步路由**

创建文件 `server/routes/sync.js`：

```javascript
/**
 * 同步路由
 * 处理同步 API 端点
 */

const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth.middleware');
const syncController = require('../controllers/sync.controller');

// 应用认证中间件
router.use(requireAuth);

// POST /api/sync/metadata - 获取同步元数据
router.post('/metadata', syncController.getMetadata);

module.exports = router;
```

- [ ] **Step 2: 注册路由**

在 `server/index.js` 的 API 路由部分添加同步路由：

在 `// 导出路由` 注释之前添加：

```javascript
// 同步路由（新增）
app.use('/api/sync', require('./routes/sync'));
```

修改后该区域应为：
```javascript
// ==================== API 路由 ====================

// 认证路由（无需认证）
app.use('/api/auth', require('./routes/auth'));

// 笔记本路由
app.use('/api/notebooks', require('./routes/notebooks'));

// 笔记路由（保留原有功能）
app.use('/api/notes', require('./routes/notes'));

// 同步路由（新增）
app.use('/api/sync', require('./routes/sync'));

// 导出路由
app.use('/api/export', require('./routes/export'));

// 标签路由（新增）
app.use('/api/tags', require('./routes/tags'));
```

- [ ] **Step 3: Commit**

```bash
git add server/routes/sync.js server/index.js
git commit -m "feat: add sync routes and register in server"
```

---

## Task 4: 前端 API 模块同步方法

**Files:**
- Modify: `public/js/modules/api.module.js:88-117`

- [ ] **Step 1: 添加 sync API 方法**

在 `public/js/modules/api.module.js` 的 `return` 对象中，在 `// 导出` 注释之前添加：

```javascript
    // 同步（新增）
    sync: {
      getMetadata: (afterUsn = 0) =>
        request('/sync/metadata', {
          method: 'POST',
          body: JSON.stringify({ afterUsn })
        })
    },
```

添加位置：在 `// 笔记` 之后，`// 导出` 之前：

```javascript
    // 笔记
    notes: {
      get: (guid) => request(`/notes/${guid}`)
    },

    // 同步（新增）
    sync: {
      getMetadata: (afterUsn = 0) =>
        request('/sync/metadata', {
          method: 'POST',
          body: JSON.stringify({ afterUsn })
        })
    },

    // 导出
    export: {
      // ... 现有方法 ...
    },
```

- [ ] **Step 2: Commit**

```bash
git add public/js/modules/api.module.js
git commit -m "feat: add sync.getMetadata API method"
```

---

## Task 5: 前端状态模块更新

**Files:**
- Modify: `public/js/modules/state.module.js:17-23`

- [ ] **Step 1: 更新初始状态结构**

修改 `public/js/modules/state.module.js` 中的初始 `export` 状态：

将：
```javascript
    export: {
      notebooks: [],
      selectedNotebooks: [],
      notes: [],
      selectedNotes: [],
      currentNotebook: null
    },
```

改为：
```javascript
    export: {
      notebooks: [],
      notesByNotebook: {},  // { [guid]: { notes: [], selectedGuids: Set() } }
      currentNotebook: null,
      lastUsn: 0,
      syncedAt: null
    },
```

- [ ] **Step 2: 更新 resetState 函数**

修改 `resetState` 函数中的 `export` 状态（约 line 206-211）：

将：
```javascript
      export: {
        notebooks: [],
        selectedNotebooks: [],
        notes: [],
        selectedNotes: [],
        currentNotebook: null
      },
```

改为：
```javascript
      export: {
        notebooks: [],
        notesByNotebook: {},
        currentNotebook: null,
        lastUsn: 0,
        syncedAt: null
      },
```

- [ ] **Step 3: Commit**

```bash
git add public/js/modules/state.module.js
git commit -m "feat: update state structure for simplified selection logic"
```

---

## Task 6: 前端 UI 模块对话框和 Toast

**Files:**
- Modify: `public/js/modules/ui.module.js:233-248`

- [ ] **Step 1: 添加 Toast 方法**

在 `public/js/modules/ui.module.js` 的 `return` 对象之前添加 Toast 方法：

```javascript
  /**
   * 显示 Toast 提示
   * @param {string} message - 消息内容
   * @param {string} type - 类型: 'success' | 'error' | 'warning'
   * @param {number} duration - 显示时长（毫秒）
   */
  function showToast(message, type = 'success', duration = 5000) {
    // 创建或获取 Toast 容器
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    // 创建 Toast 元素
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    // 图标映射
    const icons = {
      success: '✅',
      error: '❌',
      warning: '⚠️'
    };

    toast.innerHTML = `<span class="toast-icon">${icons[type] || ''}</span><span class="toast-message">${escapeHtml(message)}</span>`;
    container.appendChild(toast);

    // 自动消失
    setTimeout(() => {
      toast.classList.add('toast-fade-out');
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }
```

- [ ] **Step 2: 添加 showDialog 方法**

继续添加对话框方法：

```javascript
  /**
   * 显示模态对话框
   * @param {Object} options - 对话框配置
   * @returns {Promise<string>} 用户选择的按钮 action
   */
  function showDialog(options) {
    const { title, content, buttons, onCountdown } = options;

    return new Promise((resolve) => {
      // 创建对话框容器
      const overlay = document.createElement('div');
      overlay.className = 'dialog-overlay';

      const dialog = document.createElement('div');
      dialog.className = 'dialog';

      // 构建按钮 HTML
      const buttonsHtml = buttons.map(btn =>
        `<button class="dialog-btn ${btn.class || ''}" data-action="${btn.action}">${btn.label}</button>`
      ).join('');

      dialog.innerHTML = `
        <div class="dialog-header">
          <span class="dialog-title">${escapeHtml(title)}</span>
        </div>
        <div class="dialog-body">
          ${content}
        </div>
        <div class="dialog-footer">
          ${buttonsHtml}
        </div>
      `;

      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      // 处理倒计时
      let countdownInterval = null;
      if (onCountdown && options.countdownSeconds) {
        let seconds = options.countdownSeconds;
        countdownInterval = setInterval(() => {
          seconds--;
          onCountdown(seconds);
          if (seconds <= 0) {
            clearInterval(countdownInterval);
            resolve('auto-continue');
            closeDialog();
          }
        }, 1000);
      }

      // 关闭对话框
      function closeDialog() {
        if (countdownInterval) clearInterval(countdownInterval);
        overlay.remove();
      }

      // 绑定按钮事件
      dialog.querySelectorAll('.dialog-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const action = btn.dataset.action;
          resolve(action);
          closeDialog();
        });
      });

      // 点击遮罩层关闭（可选）
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay && options.closeOnOverlay) {
          resolve('close');
          closeDialog();
        }
      });
    });
  }
```

- [ ] **Step 3: 更新 return 对象**

在 `return` 对象中添加新方法：

```javascript
  return {
    init,
    switchTab,
    enableTab,
    disableTab,
    showStatus,
    setLoading,
    confirm,
    alert,
    updateProgress,
    setVisible,
    toggleLogPanel,
    log,
    showToast,   // 新增
    showDialog   // 新增
  };
```

- [ ] **Step 4: Commit**

```bash
git add public/js/modules/ui.module.js
git commit -m "feat: add showToast and showDialog methods to UIModule"
```

---

## Task 7: 前端 CSS 对话框和 Toast 样式

**Files:**
- Modify: `public/css/style.css` (文件末尾追加)

- [ ] **Step 1: 添加 Toast 样式**

在 `public/css/style.css` 文件末尾添加：

```css
/* Toast 样式 */
.toast-container {
  position: fixed;
  top: 20px;
  right: 20px;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.toast {
  padding: 12px 16px;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 200px;
  animation: toast-slide-in 0.3s ease;
}

.toast-success {
  border-left: 4px solid #28a745;
}

.toast-error {
  border-left: 4px solid #dc3545;
}

.toast-warning {
  border-left: 4px solid #ffc107;
}

.toast-icon {
  font-size: 16px;
}

.toast-message {
  font-size: 14px;
  color: #333;
}

.toast-fade-out {
  animation: toast-fade-out 0.3s ease forwards;
}

@keyframes toast-slide-in {
  from {
    transform: translateX(100%);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}

@keyframes toast-fade-out {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
    transform: translateX(100%);
  }
}
```

- [ ] **Step 2: 添加对话框样式**

继续添加：

```css
/* 对话框样式 */
.dialog-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  z-index: 10001;
  display: flex;
  align-items: center;
  justify-content: center;
}

.dialog {
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
  max-width: 480px;
  width: 90%;
  animation: dialog-pop-in 0.3s ease;
}

@keyframes dialog-pop-in {
  from {
    transform: scale(0.9);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}

.dialog-header {
  padding: 16px 20px;
  border-bottom: 1px solid #eee;
}

.dialog-title {
  font-size: 18px;
  font-weight: 600;
  color: #333;
}

.dialog-body {
  padding: 20px;
  color: #555;
  line-height: 1.6;
}

.dialog-footer {
  padding: 16px 20px;
  border-top: 1px solid #eee;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dialog-btn {
  padding: 10px 16px;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  transition: background-color 0.2s;
}

.dialog-btn:hover {
  opacity: 0.9;
}

.dialog-btn.btn-primary {
  background: #007bff;
  color: #fff;
}

.dialog-btn.btn-secondary {
  background: #6c757d;
  color: #fff;
}

.dialog-btn.btn-danger {
  background: #dc3545;
  color: #fff;
}

/* 对话框进度条 */
.dialog-progress-bar {
  height: 8px;
  background: #eee;
  border-radius: 4px;
  margin: 16px 0;
}

.dialog-progress-fill {
  height: 100%;
  background: #007bff;
  border-radius: 4px;
  transition: width 0.3s;
}

.dialog-countdown {
  font-size: 14px;
  color: #666;
  margin-top: 8px;
}
```

- [ ] **Step 3: Commit**

```bash
git add public/css/style.css
git commit -m "feat: add toast and dialog CSS styles"
```

---

## Task 8: 前端导出模块重构 - 同步加载

**Files:**
- Modify: `public/js/modules/export.module.js:94-145`

这是大规模重构，分多个子任务完成。

- [ ] **Step 1: 重写 loadNotebooks 函数**

将 `loadNotebooks` 函数替换为使用同步 API：

```javascript
  /**
   * 加载笔记本列表（使用同步 API）
   */
  async function loadNotebooks() {
    if (!elements.notebookList) return;

    // 禁用按钮
    if (elements.loadNotebooksBtn) {
      elements.loadNotebooksBtn.disabled = true;
      elements.loadNotebooksBtn.textContent = '加载中...';
    }

    elements.notebookList.innerHTML = '<p class="placeholder">正在同步数据...</p>';
    UIModule?.log('INFO', '开始同步笔记本和笔记元数据');

    try {
      const data = await API.sync.getMetadata();

      if (data.success) {
        const { notebooks, notes, usn, syncedAt } = data.data;

        // 存储笔记本列表
        if (StateManager) {
          StateManager.setState('export.notebooks', notebooks);
          StateManager.setState('export.lastUsn', usn);
          StateManager.setState('export.syncedAt', syncedAt);
        }

        // 构建 notesByNotebook 结构
        const notesByNotebook = {};
        notebooks.forEach(nb => {
          notesByNotebook[nb.guid] = {
            notes: notes.filter(n => n.notebookGuid === nb.guid),
            selectedGuids: new Set()
          };
        });
        StateManager.setState('export.notesByNotebook', notesByNotebook);

        // 保存到 localStorage
        saveSyncDataToLocalStorage({ usn, notebooks, notes, syncedAt });

        renderNotebooks();

        // 显示全选按钮
        if (elements.selectNotebooksBtn) {
          elements.selectNotebooksBtn.style.display = 'inline-block';
        }

        // 更新按钮文本
        if (elements.loadNotebooksBtn) {
          elements.loadNotebooksBtn.disabled = false;
          elements.loadNotebooksBtn.textContent = '刷新笔记本';
        }

        // 日志和 Toast
        const noteCount = notes.length;
        UIModule?.log('INFO', `同步完成: ${notebooks.length} 个笔记本, ${noteCount} 条笔记`);
        UIModule?.showToast(`加载完成：${notebooks.length} 个笔记本，${noteCount} 条笔记`, 'success');

        // 大数据量警告
        if (noteCount > 3000) {
          UIModule?.showToast('数据量较大，导出可能需要较长时间', 'warning', 8000);
        }
      }
    } catch (err) {
      console.error('同步失败:', err);
      elements.notebookList.innerHTML = '<p class="placeholder">加载失败</p>';

      let isRateLimit = err.message.includes('限流') || err.message.includes('429');
      UIModule?.log('ERROR', `同步失败${isRateLimit ? '（限流）' : ''}: ${err.message}`);

      if (isRateLimit) {
        UIModule?.showToast('API 限流，请稍后重试', 'error', 10000);
      } else if (err.message.includes('认证')) {
        UIModule?.showToast('认证已过期，请重新登录', 'error');
      } else {
        UIModule?.showToast('网络错误，请重试', 'error');
      }

      if (elements.loadNotebooksBtn) {
        elements.loadNotebooksBtn.disabled = false;
        elements.loadNotebooksBtn.textContent = '刷新笔记本';
      }
    }
  }
```

- [ ] **Step 2: 添加 localStorage 辅助函数**

在文件顶部（`elements` 声明之后）添加：

```javascript
const LOCAL_STORAGE_KEY = 'yinxiang_export';

/**
 * 保存同步数据到 localStorage
 */
function saveSyncDataToLocalStorage(syncData) {
  try {
    const existing = localStorage.getItem(LOCAL_STORAGE_KEY);
    const data = existing ? JSON.parse(existing) : {};
    data.sync = syncData;
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    console.warn('保存同步数据失败:', err);
  }
}

/**
 * 从 localStorage 加载同步数据
 */
function loadSyncDataFromLocalStorage() {
  try {
    const data = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!data) return null;
    return JSON.parse(data);
  } catch (err) {
    console.warn('加载同步数据失败:', err);
    return null;
  }
}

/**
 * 检测并清除旧版 localStorage 数据
 */
function migrateLocalStorage() {
  const data = localStorage.getItem(LOCAL_STORAGE_KEY);
  if (!data) return;

  const parsed = JSON.parse(data);

  const oldFields = [
    'noteSelectionCache',
    'noteTotalCache',
    'selectedNotebooks',
    'allNotebooksSelected'
  ];

  const hasOldData = oldFields.some(field => parsed[field] !== undefined);

  if (hasOldData) {
    console.warn('[Migration] 检测到旧版数据结构，清除...');
    localStorage.removeItem(LOCAL_STORAGE_KEY);
  }
}
```

- [ ] **Step 3: 在 init 中调用迁移**

修改 `init` 函数，在 `cacheElements` 之后添加：

```javascript
  function init() {
    migrateLocalStorage();  // 新增：检测旧版数据
    cacheElements();
    bindEvents();
  }
```

- [ ] **Step 4: Commit**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: refactor loadNotebooks to use sync API"
```

---

## Task 9: 前端导出模块重构 - 选中逻辑

**Files:**
- Modify: `public/js/modules/export.module.js` (渲染和交互逻辑)

- [ ] **Step 1: 重写 renderNotebooks 函数**

替换 `renderNotebooks` 函数（约 line 192-323）：

```javascript
  /**
   * 渲染笔记本列表（简化状态）
   */
  function renderNotebooks() {
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    const query = searchQuery.notebooks.toLowerCase();

    if (notebooks.length === 0) {
      elements.notebookList.innerHTML = '<p class="placeholder">点击"加载笔记本"开始</p>';
      return;
    }

    // 过滤笔记本
    const filtered = notebooks.filter(nb =>
      nb.name.toLowerCase().includes(query) ||
      (nb.stack && nb.stack.toLowerCase().includes(query))
    );

    if (filtered.length === 0) {
      elements.notebookList.innerHTML = `<p class="no-results">没有匹配 "${escapeHtml(query)}" 的笔记本</p>`;
      return;
    }

    // 按 stack 分组
    const stacks = new Map();
    const noStack = [];

    filtered.forEach(nb => {
      if (nb.stack) {
        if (!stacks.has(nb.stack)) stacks.set(nb.stack, []);
        stacks.get(nb.stack).push(nb);
      } else {
        noStack.push(nb);
      }
    });

    let html = '';

    // 无 stack 的笔记本
    noStack.forEach(nb => {
      html += createNotebookItemHtml(nb, notesByNotebook, currentNotebook);
    });

    // 有 stack 的笔记本
    stacks.forEach((stackNotebooks, stackName) => {
      html += `<div class="list-item stack-header">${escapeHtml(stackName)}</div>`;
      stackNotebooks.forEach(nb => {
        html += createNotebookItemHtml(nb, notesByNotebook, currentNotebook);
      });
    });

    elements.notebookList.innerHTML = html;

    // 更新全选按钮
    updateSelectAllButton();

    // 绑定事件
    bindNotebookEvents();
  }

  /**
   * 创建笔记本项 HTML
   */
  function createNotebookItemHtml(notebook, notesByNotebook, currentNotebook) {
    const data = notesByNotebook[notebook.guid] || { notes: [], selectedGuids: new Set() };
    const total = data.notes.length;
    const selected = data.selectedGuids.size;

    // 状态计算
    let checkbox = 'unchecked';
    let countDisplay = `0/${total}`;

    if (selected === 0) {
      checkbox = 'unchecked';
      countDisplay = `0/${total}`;
    } else if (selected === total) {
      checkbox = 'checked';
      countDisplay = `${total}/${total}`;
    } else {
      checkbox = 'partial';
      countDisplay = `${selected}/${total}`;
    }

    const isCurrent = notebook.guid === currentNotebook;
    const selectedClass = checkbox === 'checked' ? 'selected' : '';
    const currentClass = isCurrent && checkbox !== 'checked' ? 'current' : '';
    const partialClass = checkbox === 'partial' ? 'partial' : '';

    let checkboxHtml;
    if (checkbox === 'partial') {
      checkboxHtml = '<span class="checkbox-partial">&#8212;</span>';
    } else {
      const checkedAttr = checkbox === 'checked' ? 'checked' : '';
      checkboxHtml = `<input type="checkbox" ${checkedAttr}>`;
    }

    return `
      <div class="notebook-item ${selectedClass} ${currentClass} ${partialClass}" data-guid="${notebook.guid}">
        ${checkboxHtml}
        <span>${escapeHtml(notebook.name)} <span class="note-count">(${countDisplay})</span></span>
      </div>
    `;
  }
```

- [ ] **Step 2: 添加辅助函数**

添加笔记本事件绑定和全选按钮更新：

```javascript
  /**
   * 绑定笔记本事件
   */
  function bindNotebookEvents() {
    elements.notebookList.querySelectorAll('.notebook-item[data-guid]').forEach(item => {
      item.addEventListener('click', (e) => {
        const guid = item.dataset.guid;

        // 点击部分选中减号
        if (e.target.classList.contains('checkbox-partial')) {
          e.stopPropagation();
          toggleNotebookPartial(guid);
          return;
        }

        // 点击 checkbox
        if (e.target.tagName === 'INPUT') {
          e.stopPropagation();
          toggleNotebookCheckbox(guid, e.target.checked);
          return;
        }

        // 点击笔记本项：切换右侧显示
        StateManager?.setState?.('export.currentNotebook', guid);
        renderNotes();
        renderNotebooks();
        updateCurrentNotebookDisplay();
      });
    });
  }

  /**
   * 更新全选按钮状态
   */
  function updateSelectAllButton() {
    if (!elements.selectNotebooksBtn) return;

    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    const allChecked = notebooks.every(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return true;
      return data.selectedGuids.size === data.notes.length;
    });

    if (allChecked && notebooks.length > 0) {
      elements.selectNotebooksBtn.textContent = '取消全选';
      elements.selectNotebooksBtn.classList.add('btn-danger');
    } else {
      elements.selectNotebooksBtn.textContent = '全选';
      elements.selectNotebooksBtn.classList.remove('btn-danger');
    }
  }
```

- [ ] **Step 3: 重写笔记本交互函数**

添加新的交互函数：

```javascript
  /**
   * 切换笔记本 checkbox
   */
  function toggleNotebookCheckbox(guid, checked) {
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const data = notesByNotebook[guid];

    if (!data) return;

    if (checked) {
      data.selectedGuids = new Set(data.notes.map(n => n.guid));
    } else {
      data.selectedGuids = new Set();
    }

    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    renderNotebooks();
    renderNotes();
    updateUI();
  }

  /**
   * 处理部分选中减号点击
   */
  function toggleNotebookPartial(guid) {
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const data = notesByNotebook[guid];

    if (!data || data.notes.length === 0) return;

    // 当前部分选中 → 切换到全选或取消
    if (data.selectedGuids.size === data.notes.length) {
      data.selectedGuids = new Set();
    } else {
      data.selectedGuids = new Set(data.notes.map(n => n.guid));
    }

    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    renderNotebooks();
    renderNotes();
    updateUI();
  }

  /**
   * 处理全选按钮点击
   */
  function handleSelectAllNotebooks() {
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    // 判断当前状态
    const allChecked = notebooks.every(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return true;
      return data.selectedGuids.size === data.notes.length;
    });

    // 切换
    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return;

      if (allChecked) {
        data.selectedGuids = new Set();
      } else {
        data.selectedGuids = new Set(data.notes.map(n => n.guid));
      }
    });

    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    renderNotebooks();
    renderNotes();
    updateUI();
  }
```

- [ ] **Step 4: Commit**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: refactor notebook selection logic with simplified state"
```

---

## Task 10: 前端导出模块重构 - 笔记渲染和交互

**Files:**
- Modify: `public/js/modules/export.module.js` (笔记渲染部分)

- [ ] **Step 1: 重写 renderNotes 函数**

替换 `renderNotes` 函数（约 line 862-929）：

```javascript
  /**
   * 渲染笔记列表（简化状态）
   */
  function renderNotes() {
    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const query = searchQuery.notes.toLowerCase();

    if (!currentNotebook) {
      elements.noteList.innerHTML = '<p class="placeholder">请先选择笔记本</p>';
      if (elements.noteCount) elements.noteCount.textContent = '';
      return;
    }

    const data = notesByNotebook[currentNotebook];
    if (!data || data.notes.length === 0) {
      elements.noteList.innerHTML = '<p class="placeholder">此笔记本没有笔记</p>';
      if (elements.noteCount) elements.noteCount.textContent = '(0)';
      return;
    }

    const filtered = data.notes.filter(note =>
      note.title.toLowerCase().includes(query)
    );

    if (filtered.length === 0) {
      elements.noteList.innerHTML = `<p class="no-results">没有匹配 "${escapeHtml(query)}" 的笔记</p>`;
      return;
    }

    let html = '';
    filtered.forEach(note => {
      const checked = data.selectedGuids.has(note.guid) ? 'checked' : '';
      const selectedClass = checked ? 'selected' : '';
      const date = new Date(note.updated).toLocaleDateString();

      html += `
        <div class="list-item ${selectedClass}" data-guid="${note.guid}">
          <input type="checkbox" ${checked}>
          <span class="title">${escapeHtml(note.title)}</span>
          <span class="meta">${date}</span>
        </div>
      `;
    });

    elements.noteList.innerHTML = html;

    // 笔记计数
    if (elements.noteCount) {
      elements.noteCount.textContent = `(${data.selectedGuids.size}/${data.notes.length})`;
    }

    // 绑定事件
    bindNoteEvents(currentNotebook);
  }

  /**
   * 绑定笔记事件
   */
  function bindNoteEvents(currentNotebook) {
    elements.noteList.querySelectorAll('.list-item[data-guid]').forEach(item => {
      const noteGuid = item.dataset.guid;

      // 点击笔记项
      item.addEventListener('click', (e) => {
        if (e.target.tagName !== 'INPUT') {
          const checkbox = item.querySelector('input');
          checkbox.checked = !checkbox.checked;
          toggleNoteSelection(noteGuid, checkbox.checked, currentNotebook);
        }
      });

      // 点击 checkbox
      const checkbox = item.querySelector('input');
      if (checkbox) {
        checkbox.addEventListener('change', (e) => {
          e.stopPropagation();
          toggleNoteSelection(noteGuid, checkbox.checked, currentNotebook);
        });
      }
    });
  }
```

- [ ] **Step 2: 重写 toggleNoteSelection 函数**

替换 `toggleNoteSelection` 函数：

```javascript
  /**
   * 切换笔记选择
   */
  function toggleNoteSelection(noteGuid, checked, notebookGuid) {
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const data = notesByNotebook[notebookGuid];

    if (!data) return;

    if (checked) {
      data.selectedGuids.add(noteGuid);
    } else {
      data.selectedGuids.delete(noteGuid);
    }

    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    // 更新 UI
    const item = elements.noteList.querySelector(`[data-guid="${noteGuid}"]`);
    if (item) {
      item.classList.toggle('selected', checked);
    }

    renderNotebooks();  // 更新笔记本状态
    updateCurrentNotebookDisplay();
    updateUI();
  }
```

- [ ] **Step 3: 重写 updateUI 函数**

简化 `updateUI` 函数：

```javascript
  /**
   * 更新 UI
   */
  function updateUI() {
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const notebooks = StateManager?.getState?.('export.notebooks') || [];

    // 计算选中总数
    let totalSelectedNotes = 0;
    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (data) {
        totalSelectedNotes += data.selectedGuids.size;
      }
    });

    // 更新导出按钮
    if (elements.exportBtn) {
      elements.exportBtn.disabled = totalSelectedNotes === 0;
      if (totalSelectedNotes > 0) {
        elements.exportBtn.textContent = `导出选中 (${totalSelectedNotes} 笔记)`;
      } else {
        elements.exportBtn.textContent = '导出选中';
      }
    }
  }
```

- [ ] **Step 4: Commit**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: refactor note rendering and selection logic"
```

---

## Task 11: 前端导出模块重构 - 导出逻辑

**Files:**
- Modify: `public/js/modules/export.module.js` (导出函数)

- [ ] **Step 1: 重写 handleExport 函数**

替换 `handleExport` 函数，增加 localStorage 任务保存：

```javascript
  /**
   * 处理导出
   */
  async function handleExport() {
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    // 分类：全选笔记本 vs 部分选中笔记
    const fullNotebooks = [];
    const partialNoteGuids = [];

    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return;

      const total = data.notes.length;
      const selected = data.selectedGuids.size;

      if (selected === total && total > 0) {
        fullNotebooks.push(nb.guid);
      } else if (selected > 0) {
        partialNoteGuids.push(...Array.from(data.selectedGuids));
      }
    });

    const totalToExport = fullNotebooks.length + partialNoteGuids.length;
    if (totalToExport === 0) {
      UIModule?.showToast('请先选择要导出的笔记', 'warning');
      return;
    }

    const imageFormat = document.querySelector('input[name="imageFormat"]:checked')?.value || 'obsidian';

    // 创建任务并保存
    const task = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      status: 'processing',
      progress: { current: 0, total: totalToExport },
      pending: {
        notebookGuids: fullNotebooks,
        noteGuids: partialNoteGuids
      },
      exportedGuids: [],
      selectedNotes: getSelectedNotesSnapshot(),
      pausedAt: null,
      rateLimitUntil: null
    };
    saveTaskToLocalStorage(task);

    // 禁用按钮
    elements.exportBtn.disabled = true;
    elements.exportBtn.textContent = '导出中...';

    showProgressCard(true);
    updateProgress(0, '准备导出...');
    UIModule?.log('INFO', `开始导出: ${totalToExport} 笔记 (${fullNotebooks.length} 全选笔记本 + ${partialNoteGuids.length} 部分笔记)`);

    try {
      // 先导出全选笔记本
      if (fullNotebooks.length > 0) {
        const result = await API.export.batch(fullNotebooks, imageFormat);
        if (result.data?.taskId) {
          await pollExportProgress(result.data.taskId, task);
        }
      }

      // 再导出部分选中笔记
      if (partialNoteGuids.length > 0) {
        const result = await API.export.notes(partialNoteGuids, imageFormat);
        if (result.data?.taskId) {
          await pollExportProgress(result.data.taskId, task);
        }
      }

      // 清除任务
      clearTaskFromLocalStorage();

    } catch (err) {
      // 检查是否是限流错误
      if (err.message.includes('限流') || err.message.includes('429')) {
        await handleRateLimitError(task, err);
      } else {
        UIModule?.showToast('导出失败: ' + err.message, 'error');
        UIModule?.log('ERROR', `导出失败: ${err.message}`);
        showProgressCard(false);
      }
    } finally {
      elements.exportBtn.disabled = false;
      elements.exportBtn.textContent = '导出选中';
    }
  }
```

- [ ] **Step 2: 添加辅助函数**

添加 localStorage 任务管理和导出辅助函数：

```javascript
  /**
   * 获取选中笔记快照（用于恢复）
   */
  function getSelectedNotesSnapshot() {
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    const snapshot = {};
    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (data && data.selectedGuids.size > 0) {
        snapshot[nb.guid] = Array.from(data.selectedGuids);
      }
    });
    return snapshot;
  }

  /**
   * 保存任务到 localStorage
   */
  function saveTaskToLocalStorage(task) {
    try {
      const data = localStorage.getItem(LOCAL_STORAGE_KEY);
      const existing = data ? JSON.parse(data) : {};
      existing.task = task;
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(existing));
    } catch (err) {
      console.warn('保存任务失败:', err);
    }
  }

  /**
   * 清除任务
   */
  function clearTaskFromLocalStorage() {
    try {
      const data = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (data) {
        const existing = JSON.parse(data);
        delete existing.task;
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(existing));
      }
    } catch (err) {
      console.warn('清除任务失败:', err);
    }
  }

  /**
   * 从 localStorage 加载任务
   */
  function loadTaskFromLocalStorage() {
    try {
      const data = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (data) {
        const parsed = JSON.parse(data);
        return parsed.task || null;
      }
      return null;
    } catch (err) {
      return null;
    }
  }
```

- [ ] **Step 3: Commit**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: add localStorage task persistence for checkpoint resume"
```

---

## Task 12: 前端导出模块重构 - 断点续传

**Files:**
- Modify: `public/js/modules/export.module.js` (断点续传逻辑)

- [ ] **Step 1: 添加页面加载检测**

修改 `init` 函数，添加断点续传检测：

```javascript
  function init() {
    migrateLocalStorage();
    cacheElements();
    bindEvents();

    // 检测未完成的导出任务
    checkPendingTask();
  }

  /**
   * 检测未完成的导出任务
   */
  async function checkPendingTask() {
    const task = loadTaskFromLocalStorage();

    if (!task || task.status !== 'paused') return;

    const syncData = loadSyncDataFromLocalStorage();
    const syncedAt = syncData?.sync?.syncedAt;

    if (!syncedAt) return;

    // 计算时间差
    const elapsedMs = Date.now() - new Date(syncedAt).getTime();
    const elapsedHours = elapsedMs / (1000 * 60 * 60);

    // 构建对话框内容
    const progressPercent = Math.round((task.progress.current / task.progress.total) * 100);
    const content = `
      <p>上次进度：${task.progress.current}/${task.progress.total} 笔记 (${progressPercent}%)</p>
      <div class="dialog-progress-bar">
        <div class="dialog-progress-fill" style="width: ${progressPercent}%"></div>
      </div>
      <p class="dialog-countdown">⏱️ 已过去：${Math.round(elapsedHours)} 小时</p>
      ${elapsedHours >= 12 ? '<p class="warning-text">⚠️ 笔记数据可能已变化，将尽力导出。失败的笔记将跳过并在最后汇总。</p>' : ''}
    `;

    const result = await UIModule?.showDialog({
      title: '📋 检测到未完成的导出任务',
      content,
      buttons: [
        { label: '▶️ 继续导出（尽力续传）', action: 'continue', class: 'btn-primary' },
        { label: '🔄 放弃进度并重新加载', action: 'discard', class: 'btn-secondary' }
      ]
    });

    if (result === 'continue') {
      await resumeExportTask(task);
    } else if (result === 'discard') {
      clearTaskFromLocalStorage();
      UIModule?.showToast('已清除未完成的任务', 'success');
    }
  }
```

- [ ] **Step 2: 添加恢复导出函数**

```javascript
  /**
   * 恢复导出任务
   */
  async function resumeExportTask(task) {
    // 恢复选中状态
    restoreSelectionFromSnapshot(task.selectedNotes);

    // 获取剩余待导出的笔记
    const remaining = {
      notebookGuids: task.pending.notebookGuids,
      noteGuids: task.pending.noteGuids.filter(guid => !task.exportedGuids.includes(guid))
    };

    if (remaining.notebookGuids.length === 0 && remaining.noteGuids.length === 0) {
      UIModule?.showToast('任务已完成，无需继续', 'success');
      clearTaskFromLocalStorage();
      return;
    }

    const imageFormat = document.querySelector('input[name="imageFormat"]:checked')?.value || 'obsidian';

    elements.exportBtn.disabled = true;
    elements.exportBtn.textContent = '导出中...';
    showProgressCard(true);
    updateProgress(
      Math.round((task.exportedGuids.length / task.progress.total) * 100),
      `继续导出: ${task.exportedGuids.length}/${task.progress.total}`
    );

    try {
      if (remaining.notebookGuids.length > 0) {
        const result = await API.export.batch(remaining.notebookGuids, imageFormat);
        if (result.data?.taskId) {
          await pollExportProgress(result.data.taskId, task);
        }
      }

      if (remaining.noteGuids.length > 0) {
        const result = await API.export.notes(remaining.noteGuids, imageFormat);
        if (result.data?.taskId) {
          await pollExportProgress(result.data.taskId, task);
        }
      }

      clearTaskFromLocalStorage();

    } catch (err) {
      if (err.message.includes('限流') || err.message.includes('429')) {
        await handleRateLimitError(task, err);
      } else {
        UIModule?.showToast('继续导出失败: ' + err.message, 'error');
        showProgressCard(false);
      }
    } finally {
      elements.exportBtn.disabled = false;
      elements.exportBtn.textContent = '导出选中';
    }
  }

  /**
   * 从快照恢复选中状态
   */
  function restoreSelectionFromSnapshot(snapshot) {
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    Object.keys(snapshot).forEach(nbGuid => {
      const data = notesByNotebook[nbGuid];
      if (data) {
        data.selectedGuids = new Set(snapshot[nbGuid]);
      }
    });

    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);
    renderNotebooks();
    renderNotes();
    updateUI();
  }
```

- [ ] **Step 3: Commit**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: add checkpoint resume detection and restoration"
```

---

## Task 13: 前端导出模块重构 - 限流处理

**Files:**
- Modify: `public/js/modules/export.module.js` (限流处理)

- [ ] **Step 1: 添加限流处理函数**

```javascript
  /**
   * 处理限流错误
   */
  async function handleRateLimitError(task, err) {
    // 估算等待时间（Evernote 通常 1 小时）
    const waitSeconds = err.rateLimitDuration || 3600;

    // 更新任务状态
    task.status = 'paused';
    task.rateLimitUntil = new Date(Date.now() + waitSeconds * 1000).toISOString();
    saveTaskToLocalStorage(task);

    UIModule?.log('WARN', `API 限流，需要等待 ${Math.round(waitSeconds / 60)} 分钟`);

    let remainingSeconds = waitSeconds;
    let action = null;

    // 显示限流对话框（带倒计时）
    const countdownInterval = setInterval(() => {
      remainingSeconds--;
      updateCountdownDisplay(remainingSeconds);
    }, 1000);

    action = await showRateLimitDialog(task, remainingSeconds);

    clearInterval(countdownInterval);

    if (action === 'save-and-leave') {
      UIModule?.showToast('进度已保存，下次加载时可继续', 'success');
      showProgressCard(false);
    } else if (action === 'discard') {
      clearTaskFromLocalStorage();
      UIModule?.showToast('已放弃导出任务', 'warning');
      showProgressCard(false);
    } else if (action === 'auto-continue') {
      // 倒计时结束，自动继续
      await resumeExportTask(task);
    }
  }

  /**
   * 显示限流对话框
   */
  async function showRateLimitDialog(task, initialSeconds) {
    const progressPercent = Math.round((task.progress.current / task.progress.total) * 100);

    return await UIModule?.showDialog({
      title: '⏸ API 限流暂停',
      content: `
        <p>导出进度：${task.progress.current}/${task.progress.total} 笔记 (${progressPercent}%)</p>
        <div class="dialog-progress-bar">
          <div class="dialog-progress-fill" style="width: ${progressPercent}%"></div>
        </div>
        <p class="dialog-countdown">⏱️ 等待时间：<span id="rateLimitCountdown">${formatCountdown(initialSeconds)}</span></p>
        <p style="color: #666;">倒计时结束自动继续...</p>
      `,
      buttons: [
        { label: '💾 保存进度并离开', action: 'save-and-leave', class: 'btn-secondary' },
        { label: '🗑️ 放弃导出', action: 'discard', class: 'btn-danger' }
      ],
      countdownSeconds: initialSeconds,
      onCountdown: (seconds) => {
        const el = document.getElementById('rateLimitCountdown');
        if (el) el.textContent = formatCountdown(seconds);
      }
    });
  }

  /**
   * 更新倒计时显示
   */
  function updateCountdownDisplay(seconds) {
    const el = document.getElementById('rateLimitCountdown');
    if (el) el.textContent = formatCountdown(seconds);
  }

  /**
   * 格式化倒计时
   */
  function formatCountdown(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }
```

- [ ] **Step 2: 更新 pollExportProgress**

修改进度轮询函数以支持任务更新：

```javascript
  /**
   * 轮询导出进度（带任务更新）
   */
  async function pollExportProgress(taskId, task) {
    if (exportPollInterval) {
      clearInterval(exportPollInterval);
    }

    return new Promise((resolve, reject) => {
      exportPollInterval = setInterval(async () => {
        try {
          const data = await API.export.getProgress(taskId);

          const progress = data.data.progress || 0;
          const success = data.data.success || 0;
          const total = data.data.total || 0;

          updateProgress(progress, `导出进度: ${progress}% (${success}/${total})`);
          UIModule?.log('INFO', `进度更新: ${progress}% (${success}/${total})`);

          // 更新任务进度
          if (task) {
            task.progress.current = success;
            task.progress.total = total;
            saveTaskToLocalStorage(task);
          }

          if (data.data.status === 'completed') {
            clearInterval(exportPollInterval);
            exportPollInterval = null;

            showExportResult(success, data.data.errors?.length || 0);

            if (data.data.errors?.length === 0) {
              setTimeout(handleDownload, 1000);
            }

            resolve();
          } else if (data.data.status === 'failed') {
            clearInterval(exportPollInterval);
            exportPollInterval = null;

            // 检查是否限流
            const errors = data.data.errors || [];
            const rateLimitError = errors.find(e => e.message?.includes('RATE_LIMIT'));
            if (rateLimitError && task) {
              clearInterval(exportPollInterval);
              await handleRateLimitError(task, rateLimitError);
              resolve();
            } else {
              UIModule?.showToast('导出失败', 'error');
              showProgressCard(false);
              reject(new Error('导出失败'));
            }
          }
        } catch (err) {
          clearInterval(exportPollInterval);
          exportPollInterval = null;
          UIModule?.showToast('获取进度失败: ' + err.message, 'error');
          showProgressCard(false);
          reject(err);
        }
      }, 1000);
    });
  }
```

- [ ] **Step 3: Commit**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: add rate limit handling with countdown dialog"
```

---

## Task 14: 清理和测试验证

**Files:**
- 多文件清理

- [ ] **Step 1: 清理废弃函数**

删除或注释掉以下废弃函数（如果仍然存在）：
- `getNoteSelectionCache`
- `saveNoteSelectionCache`
- `getNoteTotalCache`
- `saveNoteTotalCache`
- `loadNotesForNotebookWithSelection`
- `loadNotesForNotebookTotalOnly`
- `updateNotebookCheckboxState`
- `updateAllNotebooksCheckboxState`

这些函数在新架构中不再需要。

- [ ] **Step 2: 更新 updateCurrentNotebookDisplay**

简化函数：

```javascript
  /**
   * 更新当前笔记本名称显示
   */
  function updateCurrentNotebookDisplay() {
    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    if (!elements.currentNotebookName) return;

    if (!currentNotebook) {
      elements.currentNotebookName.textContent = '';
      return;
    }

    const notebook = notebooks.find(nb => nb.guid === currentNotebook);
    const data = notesByNotebook[currentNotebook];
    const selectedCount = data?.selectedGuids?.size || 0;

    if (selectedCount > 0) {
      elements.currentNotebookName.textContent = `${notebook?.name || ''} (已选择 ${selectedCount} 篇)`;
    } else {
      elements.currentNotebookName.textContent = notebook?.name || '';
    }
  }
```

- [ ] **Step 3: 启动服务器测试**

```bash
npm start
```

访问 `http://localhost:3000`，验证：
1. 点击"加载笔记本"按钮，调用同步 API
2. 笔记本列表显示准确的笔记数量 `n/m`
3. 点击笔记本切换右侧笔记，无 API 调用
4. 勾选笔记本 checkbox 全选该笔记本笔记
5. 全选按钮状态正确切换

- [ ] **Step 4: Commit 最终版本**

```bash
git add -A
git commit -m "refactor: complete selection logic refactor with sync API"
```

---

## 自检清单

实现完成后请验证：

1. **同步 API 工作正常**
   - POST `/api/sync/metadata` 返回 notebooks 和 notes
   - 分页循环最多 10 次，避免无限循环
   - 笔记按 updated 倒序排序

2. **选中逻辑简化**
   - 笔记本状态完全派生自 `selectedGuids`
   - 全选按钮状态正确计算
   - 无 `loaded`、`selectAllIntent`、`selectedNotebooks` 状态

3. **localStorage 数据**
   - 同步数据正确保存和加载
   - 任务进度保存和恢复
   - 旧版数据自动清除

4. **限流处理**
   - 对话框显示倒计时
   - 保存进度选项可用
   - 放弃导出选项可用

5. **Toast 和日志**
   - 加载成功显示 Toast
   - 大数据量警告显示
   - 日志面板记录关键操作