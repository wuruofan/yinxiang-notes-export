# 印象笔记导出工具 - 同步 API + 选中逻辑设计

## 1. 问题背景

### 1.1 当前问题

**选中逻辑问题：**
- `selectedNotebooks` 作为独立状态与笔记勾选状态分离
- `allNotebooksSelected` 全选标记与缓存状态不一致
- 笔记本 checkbox 状态与笔记勾选状态计算逻辑混乱
- 需要处理"未加载笔记本"的中间状态（`loaded`/`selectAllIntent`）

**数据获取问题：**
- 点击笔记本后才加载笔记列表，每次都触发 API 调用
- 笔记本数量显示不准确（`-/-` 表示未知）
- 频繁 API 调用容易触发限流

**导出过程问题：**
- 遇到限流后无断点续传，用户只能重头开始
- 无法保存进度，用户无法中途离开

### 1.2 解决方案

| 问题 | 解决方案 |
|------|----------|
| 数据获取 | 使用同步 API `getSyncChunk` 一次性获取全部元数据 |
| 选中逻辑 | 简化状态结构，移除 `loaded`/`selectAllIntent` |
| 断点续传 | localStorage 保存进度，支持跨会话继续 |
| 限流处理 | 暂停对话框 + 自动/手动继续 |

---

## 2. 设计目标

### 2.1 核心原则

**单向数据流：**

```
笔记勾选(selectedGuids) → 笔记本状态(派生) → 全选按钮状态(派生)
```

**简化原则：**
- 移除 `loaded` 状态：初始化时所有笔记本都已加载笔记元数据
- 移除 `selectAllIntent`：不再需要"意图"中间状态
- 笔记本状态完全由 `selectedGuids` 派生

### 2.2 用户体验目标

| 场景 | 目标 |
|------|------|
| 加载笔记本 | 显示 loading，一次性获取全部数据 |
| 笔记本数量 | 永远显示准确的 `n/m`，不再是 `-/-` |
| 点击笔记本 | 纯前端切换，无 API 调用 |
| 导出遇到限流 | 可保存进度，下次继续 |
| 笔记变化 | 尽力导出，失败笔记跳过并汇总 |

---

## 3. 同步 API 设计

### 3.1 新增后端接口

**`POST /api/sync/metadata`**

请求：
```json
{
  "afterUsn": 0  // 可选，增量同步时传入上次 USN
}
```

响应：
```json
{
  "success": true,
  "data": {
    "usn": 12345,
    "notebooks": [
      { "guid": "nb1", "name": "工作笔记", "stack": "工作" }
    ],
    "notes": [
      {
        "guid": "n1",
        "title": "会议记录",
        "notebookGuid": "nb1",
        "updated": 1712635200000
      }
    ],
    "syncedAt": "2026-04-10T10:00:00Z"
  }
}
```

### 3.2 EvernoteService 新增方法

```javascript
// server/services/evernote.js

async getSyncChunk(afterUSN = 0, maxEntries = 5000) {
  const noteStore = this.getNoteStore();

  const filter = new Evernote.NoteStore.SyncChunkFilter();
  filter.includeNotebooks = true;
  filter.includeNotes = true;
  filter.includeNoteResources = false;
  filter.includeExpunged = false;

  return await noteStore.getFilteredSyncChunk(afterUSN, maxEntries, filter);
}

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
    await this.delay(200);
  }

  // 笔记按更新时间倒序排序
  allNotes.sort((a, b) => b.updated - a.updated);

  return {
    usn: allNotebooks.length > 0 ? allNotebooks[0].updateSequenceNum : 0,
    notebooks: allNotebooks,
    notes: allNotes
  };
}
```

### 3.3 同步数据说明

| 数据 | 获取方式 | 说明 |
|------|----------|------|
| 笔记本列表 | `chunk.notebooks` | 完整笔记本元数据 |
| 笔记列表 | `chunk.notes` | 笔记元数据（不含内容），按 `updated` 倒序 |
| 笔记内容 | `getNote(guid)` | 导出时按需获取 |
| USN | `chunk.chunkHighUSN` | 用于增量同步 |

### 3.4 同步 API 错误处理

| 错误类型 | 前端处理 |
|----------|----------|
| 网络错误 | Toast 提示"网络错误"，保留"重试"按钮 |
| API 限流 | 显示限流对话框，等待后自动重试 |
| 认证过期 | Toast 提示"认证已过期"，跳转登录页 |

---

## 4. 前端状态管理

### 4.1 内存状态结构

```javascript
// StateManager.export
{
  notebooks: [
    { guid: 'nb1', name: '工作笔记', stack: '工作' },
    { guid: 'nb2', name: '生活记录', stack: null }
  ],

  // 按笔记本分组的笔记（初始化后就有数据）
  notesByNotebook: {
    'nb1': {
      notes: [
        { guid: 'n1', title: '会议记录', updated: 1712635200000 },
        { guid: 'n2', title: '项目计划', updated: 1712620000000 }
      ],
      selectedGuids: Set(['n1'])  // 勾选的笔记 guid
    },
    'nb2': {
      notes: [...],
      selectedGuids: Set()
    }
  },

  currentNotebook: 'nb1',  // 当前显示的笔记本 guid
  lastUsn: 12345,          // 同步进度标记
  syncedAt: Date           // 同步时间
}
```

### 4.2 localStorage 结构

```javascript
// key: 'yinxiang_export'
{
  // 同步数据
  sync: {
    usn: 12345,
    notebooks: [...],
    notes: [...],
    syncedAt: '2026-04-10T10:00:00Z'
  },

  // 导出任务（导出过程中保存）
  task: {
    id: 'task_1712635200000_abc',   // Date.now() + random
    status: 'paused',                // 'processing' | 'paused' | 'completed'
    progress: { current: 35, total: 120 },
    pending: {
      notebookGuids: ['nb1', 'nb2'], // 待导出的全选笔记本
      noteGuids: ['n36', 'n37']      // 待导出的部分选中笔记
    },
    exportedGuids: ['n1', 'n2', ...], // 已导出笔记（数组，便于 JSON）
    selectedNotes: {                  // 勾选状态（用于恢复）
      'nb1': ['n1', 'n2'],            // 数组形式，JSON 可序列化
      'nb2': []
    },
    pausedAt: '2026-04-10T10:30:00Z',
    rateLimitUntil: null              // 限流恢复时间
  }
}
```

### 4.3 Set/Array 转换

```javascript
// 内存中使用 Set（便于增删）
const selectedGuids = new Set(['n1', 'n2']);

// localStorage 存储为数组（JSON 可序列化）
const serialized = Array.from(selectedGuids);

// 从 localStorage 恢复为 Set
const restored = new Set(serialized);
```

### 4.4 数据大小估算

| 笔记数量 | 大约大小 |
|----------|----------|
| 1000 条 | ~250 KB |
| 3000 条 | ~750 KB |
| 5000 条 | ~1.2 MB |
| 10000 条 | ~2.5 MB |

**localStorage 限制：5MB**，足够存储 10000 条笔记元数据。

### 4.5 版本兼容性

**旧版数据清除：**

```javascript
// 检测旧版 localStorage 结构
function migrateLocalStorage() {
  const data = localStorage.getItem('yinxiang_export');
  if (!data) return;

  const parsed = JSON.parse(data);

  // 检测旧版结构字段
  const oldFields = [
    'noteSelectionCache',
    'noteTotalCache',
    'selectedNotebooks',
    'allNotebooksSelected'
  ];

  const hasOldData = oldFields.some(field => parsed[field] !== undefined);

  if (hasOldData) {
    console.warn('[Migration] 检测到旧版数据结构，清除...');
    localStorage.removeItem('yinxiang_export');
  }
}
```

### 4.6 删除的状态

| 旧状态 | 删除原因 |
|--------|----------|
| `loaded` | 同步 API 初始化时所有笔记本都已加载 |
| `selectAllIntent` | 不再有"未加载"状态，无需意图 |
| `selectedNotebooks` | 笔记本状态由 selectedGuids 派生 |
| `allNotebooksSelected` | 全选状态由派生函数计算 |
| `noteSelectionCache` | 合并到 `notesByNotebook[].selectedGuids` |
| `noteTotalCache` | 合并到 `notesByNotebook[].notes.length` |

---

## 5. 选中逻辑设计

### 5.1 状态派生关系

```
selectedGuids (笔记勾选)
       ↓ 派生
笔记本 checkbox 状态
       ↓ 派生
全选按钮状态
```

### 5.2 笔记本状态派生函数

```javascript
function getNotebookDisplay(notebookGuid) {
  const data = notesByNotebook[notebookGuid];
  if (!data) return { checkbox: 'unchecked', count: '0/0' };

  const total = data.notes.length;
  const selected = data.selectedGuids.size;

  if (selected === 0) {
    return { checkbox: 'unchecked', count: `0/${total}` };
  }
  if (selected === total) {
    return { checkbox: 'checked', count: `${total}/${total}` };
  }
  return { checkbox: 'partial', count: `${selected}/${total}` };
}
```

**显示状态：**

| selectedGuids.size | checkbox | 显示 |
|--------------------|----------|------|
| 0 | unchecked | 0/5 |
| 1-4 | partial | 3/5 |
| 5 (=total) | checked | 5/5 |

### 5.3 全选按钮状态派生函数

```javascript
function getSelectAllButtonState() {
  const notebooks = StateManager.getState('export.notebooks');

  if (notebooks.length === 0) return 'select';

  const allChecked = notebooks.every(nb => {
    const data = notesByNotebook[nb.guid];
    if (!data) return false;
    return data.selectedGuids.size === data.notes.length;
  });

  return allChecked ? 'cancel' : 'select';
}
```

### 5.4 交互逻辑

**笔记本 checkbox 点击：**

```javascript
function handleNotebookCheckboxClick(notebookGuid, checked) {
  const data = notesByNotebook[notebookGuid];
  if (!data) return;

  if (checked) {
    // 全选：将所有笔记 guid 加入 selectedGuids
    data.selectedGuids = new Set(data.notes.map(n => n.guid));
  } else {
    // 取消：清空 selectedGuids
    data.selectedGuids = new Set();
  }

  renderNotebooks();
  updateUI();
}
```

**笔记 checkbox 点击：**

```javascript
function handleNoteCheckboxClick(noteGuid, checked) {
  const currentNotebook = StateManager.getState('export.currentNotebook');
  const data = notesByNotebook[currentNotebook];
  if (!data) return;

  if (checked) {
    data.selectedGuids.add(noteGuid);
  } else {
    data.selectedGuids.delete(noteGuid);
  }

  renderNotes();
  renderNotebooks();  // 更新笔记本状态
  updateUI();
}
```

**全选按钮点击：**

```javascript
function handleSelectAllClick() {
  const buttonState = getSelectAllButtonState();
  const notebooks = StateManager.getState('export.notebooks');

  notebooks.forEach(nb => {
    const data = notesByNotebook[nb.guid];
    if (!data) return;

    if (buttonState === 'select') {
      // 全选
      data.selectedGuids = new Set(data.notes.map(n => n.guid));
    } else {
      // 取消全选
      data.selectedGuids = new Set();
    }
  });

  renderNotebooks();
  renderNotes();
  updateUI();
}
```

---

## 6. 断点续传设计

### 6.1 保存时机

| 时机 | 操作 |
|------|------|
| 开始导出 | 保存 `{ task, selectedNotes, pendingGuids }` |
| 每导出成功一个笔记 | 更新 `exportedGuids`，从 `pendingGuids` 移除 |
| 遇到限流 | 保存 `rateLimitUntil` |
| 用户点击"保存进度" | 保存当前状态到 localStorage |

### 6.2 恢复时机

| 时机 | 检测条件 |
|------|----------|
| 页面加载 | `localStorage.task.status === 'paused'` |

### 6.3 数据时效判断

| 同步数据时间 | 提示 | 选项 |
|-------------|------|------|
| < 12 小时 | 正常 | 继续导出 / 放弃并重新加载 |
| ≥ 12 小时 | 警告"笔记可能已变化" | 继续导出（尽力） / 放弃并重新加载 |

### 6.4 续传时笔记变化处理

| 情况 | 后端处理 | 日志 |
|------|----------|------|
| 笔记已删除 | 跳过 | `WARN 笔记 xxx 已删除，跳过` |
| 笔记内容变化 | 导出最新内容 | `INFO 笔记 xxx 内容已更新` |
| 笔记移动 | 导出到原笔记本目录 | `INFO 笔记 xxx 已移动` |
| 笔记本已删除 | 导出到默认目录 | `WARN 笔记本 xxx 已删除` |

---

## 7. 限流处理设计

### 7.1 后端限流检测

```javascript
// server/services/evernote.js

async callWithRetry(apiCall) {
  try {
    return await apiCall();
  } catch (err) {
    // EDAMErrorCode.RATE_LIMIT_REACHED = 19
    if (err.errorCode === 19 || err.message?.includes('RATE_LIMIT_REACHED')) {
      const waitSeconds = err.rateLimitDuration || 3600;
      throw new RateLimitError(waitSeconds);
    }
    throw err;
  }
}
```

### 7.2 前端处理流程

```
导出中 → 遇到限流 → 弹出暂停对话框
                    ↓
         ┌─────────┼─────────┐
         ↓                   ↓
    倒计时等待           用户选择离开
         ↓                   ↓
    自动继续            保存进度到 localStorage
```

### 7.3 暂停对话框

```
┌─────────────────────────────────────────────────────┐
│                                                     │
│              ⏸ API 限流暂停                         │
│                                                     │
│         导出进度：35/120 笔记 (29%)                 │
│         ████████░░░░░░░░                            │
│                                                     │
│         ⏱️ 等待时间：35:50                          │
│            倒计时结束自动继续...                     │
│                                                     │
│  ┌────────────────────────────────────────────────┐ │
│  │ 💾 保存进度并离开                               │ │
│  ├────────────────────────────────────────────────┤ │
│  │ 🗑️ 放弃导出                                     │ │
│  └────────────────────────────────────────────────┘ │
│                                                     │
└─────────────────────────────────────────────────────┘
```

---

## 8. 用户交互流程

### 8.1 页面加载流程

```
页面加载
    ↓
检查 localStorage
    ↓
┌───┴───┐
│       │
无任务  有任务
│       │
↓       ↓
正常   弹出断点续传对话框
使用       │
      ┌───┴───┐
      │       │
  继续导出  放弃并重新加载
```

### 8.2 断点续传对话框

```
┌─────────────────────────────────────────────────────┐
│                                                     │
│              📋 检测到未完成的导出任务               │
│                                                     │
│         上次进度：35/120 笔记 (29%)                 │
│         ████████░░░░░░░░                            │
│                                                     │
│         ⏱️ 已过去：18 小时                          │
│                                                     │
│         ⚠️ 笔记数据可能已变化，将尽力导出            │
│            失败的笔记将跳过并在最后汇总              │
│                                                     │
│  ┌────────────────────────────────────────────────┐ │
│  │ ▶️ 继续导出（尽力续传）                         │ │
│  ├────────────────────────────────────────────────┤ │
│  │ 🔄 放弃进度并重新加载                           │ │
│  └────────────────────────────────────────────────┘ │
│                                                     │
└─────────────────────────────────────────────────────┘
```

### 8.3 加载笔记本流程

```
点击"加载笔记本"
    ↓
显示 loading 动画
    ↓
调用 POST /api/sync/metadata
    ↓
构建 notesByNotebook
    ↓
渲染笔记本列表（显示准确的笔记数量）
    ↓
日志: [10:00:05] INFO 同步完成: 50 个笔记本, 1200 条笔记
Toast: ✅ 加载完成：50 个笔记本，1200 条笔记
    ↓
如果笔记 > 3000 条 → Toast: ⚠️ 数据量较大，导出可能需要较长时间
```

### 8.4 导出流程

```
勾选笔记 → 点击"导出"
    ↓
保存任务到 localStorage
    ↓
调用导出 API
    ↓
┌───┴────────────────┐
│                    │
成功                 限流
│                    │
更新进度             弹出暂停对话框
轮询继续             ┌───┴───┐
│                等待   保存离开
│                 │       │
│              继续导出  保存 localStorage
│                 │
└─────────────────┴──→ 导出完成
                         │
                         ↓
                    日志汇总失败笔记
```

---

## 9. 导出逻辑设计

### 9.1 导出按钮

| 按钮 | 功能 |
|------|------|
| 导出 | 导出选中笔记（N=0 时禁用） |
| 导出全部笔记本 | 无视选择，导出所有笔记本 |

### 9.2 导出选中笔记

```javascript
async function handleExport() {
  const notebooks = StateManager.getState('export.notebooks');

  // 分类：全选笔记本 vs 部分选中笔记
  const fullNotebooks = [];
  const partialNoteGuids = [];

  notebooks.forEach(nb => {
    const data = notesByNotebook[nb.guid];
    if (!data) return;

    const total = data.notes.length;
    const selected = data.selectedGuids.size;

    if (selected === total && total > 0) {
      fullNotebooks.push(nb.guid);
    } else if (selected > 0) {
      partialNoteGuids.push(...Array.from(data.selectedGuids));
    }
  });

  // 保存任务（分开存储）
  const task = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    status: 'processing',
    progress: { current: 0, total: fullNotebooks.length + partialNoteGuids.length },
    pending: {
      notebookGuids: fullNotebooks,
      noteGuids: partialNoteGuids
    },
    exportedGuids: [],
    selectedNotes: getSelectedNotesSnapshot(),  // 用于恢复勾选状态
    pausedAt: null,
    rateLimitUntil: null
  };
  saveTask(task);

  // 禁止重复点击
  elements.exportBtn.disabled = true;
  elements.exportBtn.textContent = '导出中...';

  // 调用导出 API
  try {
    if (fullNotebooks.length > 0) {
      await API.export.batch(fullNotebooks, imageFormat);
    }
    if (partialNoteGuids.length > 0) {
      await API.export.notes(partialNoteGuids, imageFormat);
    }
  } finally {
    // 恢复按钮状态
    elements.exportBtn.disabled = false;
    elements.exportBtn.textContent = '导出';
  }
}
```

### 9.3 导出结果汇总

**日志面板显示：**

```
[10:45:00] INFO  导出完成: 118/120 笔记
[10:45:00] WARN  ⚠️ 以下 2 笔记导出失败:
[10:45:00] WARN  • [工作笔记] 晨会记录 (已删除)
[10:45:00] WARN  • [生活] 2024年计划 (内容为空)
```

---

## 10. 通知系统

### 10.1 Toast（右上角）

| 类型 | 示例 | 自动消失 |
|------|------|----------|
| 成功 | ✅ 加载完成：50 个笔记本 | 5 秒 |
| 错误 | ❌ 导出失败：网络错误 | 10 秒 |
| 警告 | ⚠️ 同步数据已过期 | 8 秒 |

### 10.2 日志面板（底部）

- 通过 `UIModule.log(level, message)` 记录
- 最多保留 200 条
- 级别：`INFO` / `WARN` / `ERROR` / `DEBUG`

---

## 11. 后端改动清单

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `server/routes/sync.js` | 新增 | 同步路由 |
| `server/controllers/sync.controller.js` | 新增 | 同步控制器 |
| `server/services/evernote.js` | 修改 | 新增 `getSyncChunk()` 方法 |
| `server/controllers/export.controller.js` | 修改 | 限流处理 + 断点续传参数 |

---

## 12. 前端改动清单

| 文件 | 改动类型 | 说明 |
|------|----------|------|
| `public/js/modules/api.module.js` | 修改 | 新增 `sync.getMetadata()` |
| `public/js/modules/export.module.js` | 重构 | 状态管理 + 断点续传逻辑 |
| `public/js/modules/ui.module.js` | 修改 | 新增对话框组件 |
| `public/css/style.css` | 修改 | 对话框样式 |
| `public/index.html` | 修改 | 对话框 HTML |

---

## 13. 实现优先级

1. 后端：新增同步 API
2. 前端：重构状态管理（简化结构）
3. 前端：实现断点续传逻辑
4. 前端：实现限流处理对话框
5. 测试验证