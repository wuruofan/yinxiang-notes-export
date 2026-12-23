# 选中逻辑重构实现计划

> ⚠️ **DEPRECATED** - 见 [2026-04-10-sync-selection-logic.md](./2026-04-10-sync-selection-logic.md)
>
> 本计划已被新实现计划取代，原因：引入同步 API 后，状态结构大幅简化（移除 `loaded`/`selectAllIntent`），并新增断点续传、限流处理等功能。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重构选中逻辑，实现单向数据流：笔记状态 → 笔记本状态 → 全选按钮状态

**Architecture:**
- 核心状态 `notesByNotebook` 按笔记本存储笔记和勾选状态
- 笔记本状态通过派生函数计算，不再独立存储
- 导出逻辑分类处理全选笔记本和部分选中笔记

**Tech Stack:** 原生 JavaScript + CSS，无框架

---

## 文件结构

**主要改动：**
- `public/js/modules/export.module.js` - 重构状态管理和交互逻辑
- `public/index.html` - 调整导出按钮布局
- `public/css/style.css` - 可能调整 partial 状态样式

---

## Task 1: 状态结构迁移

**Files:**
- Modify: `public/js/modules/export.module.js:1-50`

**目标：** 将旧状态结构迁移到新的 `notesByNotebook` 结构

- [ ] **Step 1: 添加状态迁移函数**

在 `export.module.js` 顶部添加状态迁移函数：

```javascript
/**
 * 迁移旧状态到新状态结构
 */
function migrateToNewState() {
  const oldSelectedNotebooks = StateManager?.getState?.('export.selectedNotebooks') || [];
  const oldNoteSelectionCache = StateManager?.getState?.('export.noteSelectionCache') || {};
  const oldNoteTotalCache = StateManager?.getState?.('export.noteTotalCache') || {};
  const oldAllNotebooksSelected = StateManager?.getState?.('export.allNotebooksSelected') || false;

  // 构建 notesByNotebook
  const notesByNotebook = {};

  // 处理有缓存数据的笔记本
  Object.keys(oldNoteSelectionCache).forEach(guid => {
    const selectedGuids = oldNoteSelectionCache[guid] || [];
    const total = oldNoteTotalCache[guid] || 0;

    // 如果有选中笔记或总数已知，说明已加载
    const hasLoaded = selectedGuids.length > 0 || total > 0;

    notesByNotebook[guid] = {
      loaded: hasLoaded,
      loading: false,
      notes: hasLoaded ? Array.from({ length: total }, (_, i) => ({
        guid: selectedGuids[i] || `temp-${i}`,
        title: '',
        updated: Date.now()
      })) : [],
      selectedGuids: new Set(selectedGuids),
      selectAllIntent: oldAllNotebooksSelected && !hasLoaded
    };
  });

  // 处理在 selectedNotebooks 中但没有缓存的笔记本
  oldSelectedNotebooks.forEach(guid => {
    if (!notesByNotebook[guid]) {
      notesByNotebook[guid] = {
        loaded: false,
        loading: false,
        notes: [],
        selectedGuids: new Set(),
        selectAllIntent: true  // 之前选中了但未加载
      };
    }
  });

  // 设置新状态
  StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

  // 清除旧状态
  StateManager?.setState?.('export.selectedNotebooks', undefined);
  StateManager?.setState?.('export.allNotebooksSelected', undefined);
  StateManager?.setState?.('export.noteSelectionCache', undefined);
  StateManager?.setState?.('export.noteTotalCache', undefined);
}
```

- [ ] **Step 2: 在 init 函数中调用迁移**

修改 `init()` 函数，在开头添加迁移调用：

```javascript
function init() {
  // 迁移旧状态
  migrateToNewState();

  cacheElements();
  bindEvents();
}
```

- [ ] **Step 3: 提交状态迁移**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 添加状态结构迁移函数"
```

---

## Task 2: 实现状态派生函数

**Files:**
- Modify: `public/js/modules/export.module.js:50-100`

**目标：** 实现 `getNotebookDisplay` 和 `getSelectAllButtonState` 派生函数

- [ ] **Step 1: 实现 getNotebookDisplay 函数**

在 `export.module.js` 中添加派生函数：

```javascript
/**
 * 获取笔记本显示状态（派生）
 * @param {string} notebookGuid - 笔记本 guid
 * @returns {Object} { checkbox, displayCount, selected, total }
 */
function getNotebookDisplay(notebookGuid) {
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const data = notesByNotebook[notebookGuid];

  // === 未加载的笔记本 ===
  if (!data || !data.loaded) {
    const intent = data?.selectAllIntent || false;
    if (intent) {
      return { checkbox: 'checked', displayCount: '-/-', selected: 0, total: 0 };
    }
    return { checkbox: 'unchecked', displayCount: '', selected: 0, total: 0 };
  }

  // === 已加载的笔记本 ===
  const total = data.notes.length;
  const selected = data.selectedGuids.size;

  if (selected === 0) {
    return { checkbox: 'unchecked', displayCount: `0/${total}`, selected: 0, total };
  }
  if (selected === total) {
    return { checkbox: 'checked', displayCount: `${total}/${total}`, selected: total, total };
  }
  return { checkbox: 'partial', displayCount: `${selected}/${total}`, selected, total };
}
```

- [ ] **Step 2: 实现 getSelectAllButtonState 函数**

```javascript
/**
 * 获取全选按钮状态（派生）
 * @returns {string} 'select' 或 'cancel'
 */
function getSelectAllButtonState() {
  const notebooks = StateManager?.getState?.('export.notebooks') || [];
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

  if (notebooks.length === 0) {
    return 'select';
  }

  const allChecked = notebooks.every(nb => {
    const data = notesByNotebook[nb.guid];

    if (!data || !data.loaded) {
      return data?.selectAllIntent || false;
    }

    return data.selectedGuids.size === data.notes.length;
  });

  return allChecked ? 'cancel' : 'select';
}
```

- [ ] **Step 3: 提交派生函数**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: 实现笔记本和全选按钮状态派生函数"
```

---

## Task 3: 重构笔记本渲染逻辑

**Files:**
- Modify: `public/js/modules/export.module.js:192-358`

**目标：** 重构 `renderNotebooks` 函数，使用新的派生逻辑

- [ ] **Step 1: 重构 renderNotebooks 函数**

替换原有的 `renderNotebooks` 函数：

```javascript
function renderNotebooks() {
  const notebooks = StateManager?.getState?.('export.notebooks') || [];
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const currentNotebook = StateManager?.getState?.('export.currentNotebook');
  const query = searchQuery.notebooks.toLowerCase();

  // 过滤笔记本
  const filtered = notebooks.filter(nb =>
    nb.name.toLowerCase().includes(query) ||
    (nb.stack && nb.stack.toLowerCase().includes(query))
  );

  if (filtered.length === 0) {
    elements.notebookList.innerHTML = query
      ? `<p class="no-results">没有匹配 "${escapeHtml(query)}" 的笔记本</p>`
      : '<p class="placeholder">没有找到笔记本</p>';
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
    const display = getNotebookDisplay(nb.guid);
    const isCurrent = nb.guid === currentNotebook;
    html += createNotebookItem(nb, display, false, isCurrent);
  });

  // 有 stack 的笔记本
  stacks.forEach((stackNotebooks, stackName) => {
    html += `<div class="list-item stack-header">${escapeHtml(stackName)}</div>`;
    stackNotebooks.forEach(nb => {
      const display = getNotebookDisplay(nb.guid);
      const isCurrent = nb.guid === currentNotebook;
      html += createNotebookItem(nb, display, true, isCurrent);
    });
  });

  elements.notebookList.innerHTML = html;

  // 更新全选按钮
  const buttonState = getSelectAllButtonState();
  if (elements.selectNotebooksBtn) {
    if (buttonState === 'cancel') {
      elements.selectNotebooksBtn.textContent = '取消全选';
      elements.selectNotebooksBtn.classList.add('btn-danger');
    } else {
      elements.selectNotebooksBtn.textContent = '全选';
      elements.selectNotebooksBtn.classList.remove('btn-danger');
    }
  }

  // 绑定事件
  bindNotebookEvents();
}
```

- [ ] **Step 2: 重构 createNotebookItem 函数**

```javascript
function createNotebookItem(notebook, display, indent = false, isCurrent = false) {
  const style = indent ? 'padding-left: 28px;' : '';
  const currentClass = isCurrent ? 'current' : '';
  let checkboxHtml;

  if (display.checkbox === 'partial') {
    checkboxHtml = '<span class="checkbox-partial">&#8212;</span>';
  } else {
    const checked = display.checkbox === 'checked' ? 'checked' : '';
    checkboxHtml = `<input type="checkbox" ${checked}>`;
  }

  const countHtml = display.displayCount ? ` <span class="note-count">(${display.displayCount})</span>` : '';
  const selectedClass = display.checkbox === 'checked' ? 'selected' : '';
  const partialClass = display.checkbox === 'partial' ? 'partial' : '';

  return `
    <div class="notebook-item ${selectedClass} ${currentClass} ${partialClass}" data-guid="${notebook.guid}" style="${style}">
      ${checkboxHtml}
      <span>${escapeHtml(notebook.name)}${countHtml}</span>
    </div>
  `;
}
```

- [ ] **Step 3: 提交渲染重构**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 重构笔记本渲染逻辑，使用派生状态"
```

---

## Task 4: 重构笔记本交互事件

**Files:**
- Modify: `public/js/modules/export.module.js:324-358`

**目标：** 重构笔记本点击事件处理

- [ ] **Step 1: 添加 bindNotebookEvents 函数**

```javascript
function bindNotebookEvents() {
  elements.notebookList.querySelectorAll('.notebook-item[data-guid]').forEach(item => {
    item.addEventListener('click', (e) => {
      const guid = item.dataset.guid;

      // 点击部分选中的减号图标
      if (e.target.classList.contains('checkbox-partial')) {
        e.stopPropagation();
        handlePartialClick(guid);
        return;
      }

      // 点击 checkbox
      if (e.target.tagName === 'INPUT') {
        e.stopPropagation();
        handleNotebookCheckboxClick(guid, e.target.checked);
        return;
      }

      // 点击笔记本名称
      handleNotebookNameClick(guid);
    });
  });
}
```

- [ ] **Step 2: 实现 handleNotebookCheckboxClick 函数**

```javascript
function handleNotebookCheckboxClick(guid, checked) {
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const data = notesByNotebook[guid];

  if (!data || !data.loaded) {
    // 未加载：只设置意图
    if (!notesByNotebook[guid]) {
      notesByNotebook[guid] = { loaded: false, loading: false, notes: [], selectedGuids: new Set(), selectAllIntent: false };
    }
    notesByNotebook[guid].selectAllIntent = checked;
    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);
    renderNotebooks();
    updateUI();
    return;
  }

  // 已加载：操作 selectedGuids
  if (checked) {
    data.selectedGuids = new Set(data.notes.map(n => n.guid));
  } else {
    data.selectedGuids = new Set();
    data.selectAllIntent = false;  // 取消全选时清除意图
  }

  StateManager?.setState?.('export.notesByNotebook', notesByNotebook);
  renderNotebooks();
  updateUI();

  // 如果是当前笔记本，更新右侧显示
  const currentNotebook = StateManager?.getState?.('export.currentNotebook');
  if (currentNotebook === guid) {
    renderNotes();
    updateCurrentNotebookDisplay();
  }
}
```

- [ ] **Step 3: 实现 handleNotebookNameClick 函数**

```javascript
async function handleNotebookNameClick(notebookGuid) {
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const data = notesByNotebook[notebookGuid];

  StateManager?.setState?.('export.currentNotebook', notebookGuid);

  if (!data || !data.loaded) {
    // 防止重复加载
    if (data?.loading) {
      return;
    }

    // 标记加载中
    if (!notesByNotebook[notebookGuid]) {
      notesByNotebook[notebookGuid] = { loaded: false, loading: false, notes: [], selectedGuids: new Set(), selectAllIntent: false };
    }
    notesByNotebook[notebookGuid].loading = true;
    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    elements.noteList.innerHTML = '<p class="placeholder">加载中...</p>';

    try {
      const notesData = await API.notebooks.getNotes(notebookGuid);
      const notes = notesData.data.notes || [];
      const shouldSelectAll = data?.selectAllIntent || false;

      notesByNotebook[notebookGuid] = {
        loaded: true,
        loading: false,
        notes: notes,
        selectedGuids: shouldSelectAll ? new Set(notes.map(n => n.guid)) : new Set(),
        selectAllIntent: false  // 意图已兑现
      };

      StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

      renderNotes();
      updateCurrentNotebookDisplay();
      renderNotebooks();
    } catch (err) {
      notesByNotebook[notebookGuid].loading = false;
      StateManager?.setState?.('export.notesByNotebook', notesByNotebook);
      console.error('加载笔记失败:', err);
      elements.noteList.innerHTML = '<p class="placeholder">加载失败</p>';
    }
  } else {
    // 已加载，直接显示
    renderNotes();
    updateCurrentNotebookDisplay();
    renderNotebooks();
  }
}
```

- [ ] **Step 4: 实现 handlePartialClick 函数**

```javascript
function handlePartialClick(guid) {
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const data = notesByNotebook[guid];

  if (!data || !data.loaded) {
    return;  // 未加载不处理
  }

  const total = data.notes.length;
  const selected = data.selectedGuids.size;

  if (selected === total) {
    // 全选 → 取消全选
    data.selectedGuids = new Set();
    data.selectAllIntent = false;
  } else {
    // 部分选中 → 全选
    data.selectedGuids = new Set(data.notes.map(n => n.guid));
  }

  StateManager?.setState?.('export.notesByNotebook', notesByNotebook);
  renderNotebooks();

  // 如果是当前笔记本，更新右侧显示
  const currentNotebook = StateManager?.getState?.('export.currentNotebook');
  if (currentNotebook === guid) {
    renderNotes();
    updateCurrentNotebookDisplay();
  }

  updateUI();
}
```

- [ ] **Step 5: 提交交互事件重构**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 重构笔记本交互事件处理逻辑"
```

---

## Task 5: 重构笔记渲染和交互

**Files:**
- Modify: `public/js/modules/export.module.js:862-929`

**目标：** 重构 `renderNotes` 和 `toggleNoteSelection` 函数

- [ ] **Step 1: 重构 renderNotes 函数**

```javascript
function renderNotes() {
  const currentNotebook = StateManager?.getState?.('export.currentNotebook');
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const data = notesByNotebook[currentNotebook];

  if (!currentNotebook || !data || !data.loaded) {
    elements.noteList.innerHTML = '<p class="placeholder">请先选择笔记本</p>';
    return;
  }

  const notes = data.notes;
  const selectedGuids = data.selectedGuids;
  const query = searchQuery.notes.toLowerCase();

  const filtered = notes.filter(note =>
    note.title.toLowerCase().includes(query)
  );

  if (filtered.length === 0) {
    elements.noteList.innerHTML = notes.length === 0
      ? '<p class="placeholder">该笔记本无笔记</p>'
      : `<p class="no-results">没有匹配 "${escapeHtml(query)}" 的笔记</p>`;
    return;
  }

  let html = '';
  filtered.forEach(note => {
    const checked = selectedGuids.has(note.guid) ? 'checked' : '';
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

  // 绑定笔记事件
  bindNoteEvents();
}
```

- [ ] **Step 2: 添加 bindNoteEvents 函数**

```javascript
function bindNoteEvents() {
  elements.noteList.querySelectorAll('.list-item[data-guid]').forEach(item => {
    item.addEventListener('click', (e) => {
      if (e.target.tagName !== 'INPUT') {
        const checkbox = item.querySelector('input');
        checkbox.checked = !checkbox.checked;
        toggleNoteSelection(item.dataset.guid, checkbox.checked);
      }
    });

    const checkbox = item.querySelector('input');
    if (checkbox) {
      checkbox.addEventListener('change', (e) => {
        e.stopPropagation();
        toggleNoteSelection(item.dataset.guid, checkbox.checked);
      });
    }
  });
}
```

- [ ] **Step 3: 重构 toggleNoteSelection 函数**

```javascript
function toggleNoteSelection(guid, checked) {
  const currentNotebook = StateManager?.getState?.('export.currentNotebook');
  if (!currentNotebook) return;

  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const data = notesByNotebook[currentNotebook];

  if (!data || !data.loaded) return;

  if (checked) {
    data.selectedGuids.add(guid);
  } else {
    data.selectedGuids.delete(guid);

    // 取消所有笔记时清除意图
    if (data.selectedGuids.size === 0) {
      data.selectAllIntent = false;
    }
  }

  StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

  // 更新 UI
  const item = elements.noteList.querySelector(`[data-guid="${guid}"]`);
  if (item) {
    item.classList.toggle('selected', checked);
  }

  updateNotebookCheckboxState(currentNotebook);
  updateCurrentNotebookDisplay();
  renderNotebooks();
  updateUI();
}
```

- [ ] **Step 4: 提交笔记交互重构**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 重构笔记渲染和交互逻辑"
```

---

## Task 6: 重构全选按钮处理

**Files:**
- Modify: `public/js/modules/export.module.js:661-707`

**目标：** 重构 `handleSelectAllNotebooks` 函数

- [ ] **Step 1: 重构 handleSelectAllNotebooks 函数**

```javascript
function handleSelectAllNotebooks() {
  const notebooks = StateManager?.getState?.('export.notebooks') || [];
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const buttonState = getSelectAllButtonState();

  if (buttonState === 'cancel') {
    // 取消全选
    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (data) {
        data.selectAllIntent = false;
        if (data.loaded) {
          data.selectedGuids = new Set();
        }
      }
    });
  } else {
    // 全选
    notebooks.forEach(nb => {
      if (!notesByNotebook[nb.guid]) {
        notesByNotebook[nb.guid] = { loaded: false, loading: false, notes: [], selectedGuids: new Set(), selectAllIntent: false };
      }
      const data = notesByNotebook[nb.guid];
      data.selectAllIntent = true;
      if (data.loaded) {
        data.selectedGuids = new Set(data.notes.map(n => n.guid));
      }
    });
  }

  StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

  renderNotebooks();
  renderNotes();
  updateUI();
}
```

- [ ] **Step 2: 提交全选按钮重构**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 重构全选按钮处理逻辑"
```

---

## Task 7: 重构导出逻辑

**Files:**
- Modify: `public/js/modules/export.module.js:1161-1199`

**目标：** 重构 `handleExport` 函数，实现分类导出

- [ ] **Step 1: 重构 handleExport 函数**

```javascript
async function handleExport() {
  const notebooks = StateManager?.getState?.('export.notebooks') || [];
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
  const imageFormat = document.querySelector('input[name="imageFormat"]:checked')?.value || 'obsidian';

  // 分类
  const fullNotebooks = [];
  const partialNoteGuids = [];

  notebooks.forEach(nb => {
    const data = notesByNotebook[nb.guid];

    if (!data) return;

    if (!data.loaded) {
      if (data.selectAllIntent) {
        fullNotebooks.push(nb.guid);
      }
    } else {
      const total = data.notes.length;
      const selected = data.selectedGuids.size;

      if (selected === total) {
        fullNotebooks.push(nb.guid);
      } else if (selected > 0) {
        partialNoteGuids.push(...Array.from(data.selectedGuids));
      }
    }
  });

  if (fullNotebooks.length === 0 && partialNoteGuids.length === 0) {
    showStatus('请先选择要导出的笔记', 'error');
    return;
  }

  const hasFull = fullNotebooks.length > 0;
  const hasPartial = partialNoteGuids.length > 0;

  showProgressCard(true);

  try {
    if (hasFull && hasPartial) {
      // 两个阶段
      updateProgress(0, '准备导出笔记本...');
      const taskId1 = await API.export.batch(fullNotebooks, imageFormat);
      await pollExportProgress(taskId1, progress => {
        updateProgress(progress / 2, `笔记本: ${progress}%`);
      });

      updateProgress(50, '准备导出笔记...');
      const taskId2 = await API.export.notes(partialNoteGuids, imageFormat);
      await pollExportProgress(taskId2, progress => {
        updateProgress(50 + progress / 2, `笔记: ${progress}%`);
      });
    } else if (hasFull) {
      updateProgress(0, '准备导出笔记本...');
      const taskId = await API.export.batch(fullNotebooks, imageFormat);
      await pollExportProgress(taskId, progress => {
        updateProgress(progress, `笔记本: ${progress}%`);
      });
    } else if (hasPartial) {
      updateProgress(0, '准备导出笔记...');
      const taskId = await API.export.notes(partialNoteGuids, imageFormat);
      await pollExportProgress(taskId, progress => {
        updateProgress(progress, `笔记: ${progress}%`);
      });
    }

    updateProgress(100, '导出完成');
  } catch (err) {
    showStatus('导出失败: ' + err.message, 'error');
    showProgressCard(false);
  }
}
```

- [ ] **Step 2: 提交导出逻辑重构**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 重构导出逻辑，分类处理全选和部分选中"
```

---

## Task 8: 清理废弃代码

**Files:**
- Modify: `public/js/modules/export.module.js`

**目标：** 删除不再使用的函数和状态访问

- [ ] **Step 1: 删除废弃的辅助函数**

删除以下函数（如果存在）：
- `getNoteSelectionCache()`
- `saveNoteSelectionCache()`
- `getNoteTotalCache()`
- `saveNoteTotalCache()`
- `loadNotesForNotebookWithSelection()`（已合并到 `handleNotebookNameClick`）
- `loadNotesForNotebookTotalOnly()`
- `updateAllNotebooksCheckboxState()`

- [ ] **Step 2: 清理状态访问**

搜索并删除所有对以下状态的访问：
- `export.selectedNotebooks`
- `export.allNotebooksSelected`
- `export.noteSelectionCache`
- `export.noteTotalCache`
- `export.notes`（改为 `notesByNotebook[currentNotebook].notes`）

- [ ] **Step 3: 提交清理**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 清理废弃的函数和状态访问"
```

---

## Task 9: 更新 UI 按钮

**Files:**
- Modify: `public/index.html:200-250`

**目标：** 合并导出按钮，添加"导出全部笔记本"按钮

- [ ] **Step 1: 查看当前按钮结构**

```bash
grep -n "exportSelectedBtn\|exportNotebookBtn" public/index.html
```

预期输出：找到两个按钮的位置

- [ ] **Step 2: 修改导出按钮布局**

找到导出按钮区域，修改为：

```html
<div class="button-group">
  <button id="exportSelectedBtn" class="btn btn-primary" disabled>导出</button>
  <button id="exportAllNotebooksBtn" class="btn btn-secondary">导出全部笔记本</button>
</div>
```

- [ ] **Step 3: 提交 UI 修改**

```bash
git add public/index.html
git commit -m "feat: 合并导出按钮，添加导出全部笔记本按钮"
```

---

## Task 10: 绑定新按钮事件

**Files:**
- Modify: `public/js/modules/export.module.js:42-83`

**目标：** 绑定新的导出按钮事件

- [ ] **Step 1: 缓存新按钮元素**

在 `cacheElements()` 中添加：

```javascript
elements.exportAllNotebooksBtn = document.getElementById('exportAllNotebooksBtn');
```

- [ ] **Step 2: 绑定新按钮事件**

在 `bindEvents()` 中添加：

```javascript
if (elements.exportAllNotebooksBtn) {
  elements.exportAllNotebooksBtn.addEventListener('click', handleExportAllNotebooks);
}
```

- [ ] **Step 3: 实现 handleExportAllNotebooks 函数**

```javascript
async function handleExportAllNotebooks() {
  const notebooks = StateManager?.getState?.('export.notebooks') || [];
  const notebookGuids = notebooks.map(nb => nb.guid);
  const imageFormat = document.querySelector('input[name="imageFormat"]:checked')?.value || 'obsidian';

  if (notebookGuids.length === 0) {
    showStatus('没有可导出的笔记本', 'error');
    return;
  }

  showProgressCard(true);
  updateProgress(0, '准备导出...');

  try {
    const result = await API.export.batch(notebookGuids, imageFormat);
    await pollExportProgress(result.data.taskId);
  } catch (err) {
    showStatus('导出失败: ' + err.message, 'error');
    showProgressCard(false);
  }
}
```

- [ ] **Step 4: 提交新按钮事件**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: 实现导出全部笔记本按钮功能"
```

---

## Task 11: 更新 updateUI 函数

**Files:**
- Modify: `public/js/modules/export.module.js:1132-1156`

**目标：** 更新 `updateUI` 函数以适配新状态结构

- [ ] **Step 1: 重构 updateUI 函数**

```javascript
function updateUI() {
  const notebooks = StateManager?.getState?.('export.notebooks') || [];
  const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

  // 计算选中笔记总数
  let totalSelectedNotes = 0;

  Object.values(notesByNotebook).forEach(data => {
    if (data.loaded) {
      totalSelectedNotes += data.selectedGuids.size;
    } else if (data.selectAllIntent) {
      // 未加载但有意图的笔记本，无法计算具体数量
      totalSelectedNotes += 1;  // 至少有一个
    }
  });

  // 更新导出按钮
  if (elements.exportBtn) {
    elements.exportBtn.disabled = totalSelectedNotes === 0;

    if (totalSelectedNotes > 0) {
      elements.exportBtn.textContent = `导出 (${totalSelectedNotes} 笔记)`;
    } else {
      elements.exportBtn.textContent = '导出';
    }
  }
}
```

- [ ] **Step 2: 提交 updateUI 重构**

```bash
git add public/js/modules/export.module.js
git commit -m "refactor: 更新 updateUI 函数适配新状态结构"
```

---

## Task 12: 测试验证

**目标：** 手动测试所有交互场景

- [ ] **Step 1: 测试笔记本 checkbox 交互**

测试场景：
1. 点击未加载笔记本 checkbox → 显示 checked/-/-
2. 再次点击取消 → 显示 unchecked
3. 点击已加载笔记本 checkbox → 笔记全选/取消全选
4. 点击 partial（减号）→ 切换全选/取消全选

- [ ] **Step 2: 测试笔记勾选交互**

测试场景：
1. 勾选笔记 → 笔记本显示 partial
2. 勾选所有笔记 → 笔记本显示 checked
3. 取消所有笔记 → 笔记本显示 unchecked
4. 有意图的笔记本，取消笔记后意图清除

- [ ] **Step 3: 测试全选按钮**

测试场景：
1. 点击"全选" → 所有笔记本显示 checked
2. 点击"取消全选" → 所有笔记本显示 unchecked
3. 部分选中时，按钮显示"全选"
4. 全部选中时，按钮显示"取消全选"

- [ ] **Step 4: 测试导出功能**

测试场景：
1. 只导出全选笔记本 → 调用 `/api/export/batch`
2. 只导出部分笔记 → 调用 `/api/export/notes`
3. 混合导出 → 串行调用两个接口
4. 点击"导出全部笔记本" → 调用 `/api/export/batch`

- [ ] **Step 5: 提交测试验证**

```bash
git add -A
git commit -m "test: 完成交互场景测试验证"
```

---

## Task 13: 更新文档

**Files:**
- Modify: `CLAUDE.md`

**目标：** 更新 Recent Changes 记录

- [ ] **Step 1: 更新 Recent Changes**

在 `CLAUDE.md` 的 `## Recent Changes` 区段顶部添加：

```markdown
### 2026-04-08
- 重构选中逻辑：实现单向数据流（笔记状态 → 笔记本状态 → 全选按钮状态）
- 新增 `notesByNotebook` 状态结构，删除冗余状态
- 导出逻辑重构：分类处理全选笔记本和部分选中笔记
- 合并导出按钮，新增"导出全部笔记本"功能
- 修复：笔记本 checkbox 状态与笔记勾选不一致的问题
```

- [ ] **Step 2: 提交文档更新**

```bash
git add CLAUDE.md
git commit -m "docs: 更新 Recent Changes 记录选中逻辑重构"
```

---

## Task 14: 最终提交

**目标：** 合并所有改动并推送到远程仓库

- [ ] **Step 1: 查看所有改动**

```bash
git log --oneline -15
```

- [ ] **Step 2: 推送到远程仓库**

```bash
git push origin main
```

- [ ] **Step 3: 验证部署**

在浏览器中打开应用，验证所有功能正常工作。

---

## 执行说明

本计划共有 14 个主要任务，每个任务包含多个步骤。建议使用 **subagent-driven-development** 方式执行，每个任务分配给一个新的 subagent，确保任务之间有清晰的检查点。

**预期时间：**
- 状态迁移和派生函数：30 分钟
- 渲染和交互重构：1-2 小时
- 导出逻辑重构：30 分钟
- 测试验证：30 分钟
- 文档更新：10 分钟

**总计：约 3-4 小时**