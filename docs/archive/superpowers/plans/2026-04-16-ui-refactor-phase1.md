# UI 重构 Phase 1 实现计划（修订版）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重构前端 UI：调整 Tab 结构、进度展示方式、控制台日志位置、设置页面布局

**Architecture:** 增量修改现有模块，保持核心功能不变。进度 Toast 替代内联进度卡，日志移到左下角折叠，设置下拉合并到 Tab。

**Tech Stack:** 原生 JS + CSS，无框架

---

## 文件改动概览

| 文件 | 改动类型 | 负责内容 |
|------|----------|----------|
| `public/index.html` | 修改 | Tab 导航、移除整理Tab、移除设置下拉、移除导出设置卡片、移除内联进度卡、添加日志折叠HTML |
| `public/css/style.css` | 修改 | 进度 Toast 样式、日志折叠样式、禁用状态样式、配置表单样式 |
| `public/js/modules/ui.module.js` | 修改 | Tab 切换逻辑、进度 Toast 组件、日志折叠逻辑 |
| `public/js/modules/export.module.js` | 修改 | 禁用列表操作、进度 Toast 替代内联进度卡 |
| `public/js/modules/settings.module.js` | 修改 | 移除下拉逻辑，改为 Tab 内配置（保留 autoEnableTabs、StateManager、事件） |
| `public/js/modules/state.module.js` | 修改 | 移除 organize 相关状态，修正 activeTab 默认值 |
| `public/js/app.js` | 修改 | 移除 organize 模块初始化，修正 auth 事件 Tab 启用 |
| `public/js/modules/config.module.js` | 删除引用 | 移除 script 加载（遗留死代码） |

---

### Task 1: HTML 结构调整 - Tab 导航和内容

**Files:**
- Modify: `public/index.html`

**现有代码分析：**
- Tab 导航在 line 35-39：`export | organize | help`
- 整理 Tab 内容在 line 129-167
- 帮助 Tab 内容在 line 169-222
- 设置下拉面板在 line 11-26
- 导出设置卡片在 line 89-111
- 内联进度卡在 line 114-124

- [ ] **Step 1: 修改 Tab 导航按钮**

将 line 35-39 的 Tab 导航改为：

```html
<!-- Tab 导航 -->
<nav class="tabs">
  <button class="tab-btn active" data-tab="export">导出</button>
  <button class="tab-btn" data-tab="convert">转换</button>
  <button class="tab-btn" data-tab="settings">设置</button>
</nav>
```

- [ ] **Step 2: 移除整理 Tab 内容**

删除 line 129-167 的整理 Tab section。

- [ ] **Step 3: 重命名帮助 Tab 为设置 Tab**

将 line 169 的 `id="tab-help"` 改为 `id="tab-settings"`，并在开头添加配置区域：

```html
<!-- 设置 Tab -->
<section id="tab-settings" class="tab-panel">
  <!-- 配置区（新增） -->
  <div class="card" id="settingsConfigCard">
    <h2>⚙️ 配置</h2>
    <div id="settingsConfigContent">
      <p class="placeholder">加载中...</p>
    </div>
  </div>

  <!-- 帮助文档（保留原有内容，移除获取Token部分，改为引用配置区） -->
  <div class="card">
    <h2>📖 使用帮助</h2>
    <!-- 保留：导出格式说明、常见问题 -->
    <!-- 移除：如何获取 Developer Token（已合并到配置区） -->
    ...
  </div>
</section>
```

- [ ] **Step 4: 添加转换 Tab 占位**

在设置 Tab 之前添加：

```html
<!-- 转换 Tab -->
<section id="tab-convert" class="tab-panel">
  <div class="card">
    <h2>转换为 Markdown</h2>
    <p class="placeholder">此功能将在 Phase 2 实现</p>
    <p style="font-size: 13px; color: #888;">已完成 ENEX 导出的任务将在这里显示。</p>
  </div>
</section>
```

- [ ] **Step 5: 移除右上角设置下拉面板**

删除 line 11-26 的 `<div class="settings-bar" id="settingsBar">...</div>`。

- [ ] **Step 6: 移除导出设置卡片**

删除 line 89-111 的「导出设置」card，保留导出按钮并移到笔记列表下方：

```html
<!-- 导出按钮移到 noteList card 内部 -->
<div id="noteList" class="list-container note-list">
  <p class="placeholder">请先选择笔记本</p>
</div>
<!-- 导出按钮（新增） -->
<div class="form-actions export-actions" style="margin-top: 12px;">
  <button id="exportSelectedBtn" class="btn btn-primary" disabled>导出选中</button>
  <button id="exportNotebookBtn" class="btn btn-secondary" disabled>导出全部笔记本</button>
</div>
```

- [ ] **Step 7: 移除内联进度卡**

删除 line 114-124 的进度卡（`<div id="progressCard">...</div>`），进度改用右下角 Toast。

- [ ] **Step 8: 修改日志面板为左下角折叠**

将 line 226-232 的日志面板改为：

```html
<!-- 日志面板（左下角折叠） -->
<div class="log-panel-collapsed" id="logPanel">
  <div class="log-panel-header" id="logHeader">
    <span class="log-panel-title">📜 控制台日志</span>
    <span class="log-panel-toggle" id="logToggle">▼</span>
  </div>
  <div class="log-panel-content" id="logContent" style="display: none;"></div>
</div>
```

- [ ] **Step 9: 移除 config.module.js 的 script 加载**

在 line 240-249 中移除 config.module.js 加载：

```html
<!-- 模块化脚本加载顺序 -->
<script src="js/utils/helpers.js"></script>
<script src="js/utils/dom.js"></script>
<script src="js/modules/state.module.js"></script>
<script src="js/modules/api.module.js"></script>
<script src="js/modules/settings.module.js"></script>
<!-- 移除 config.module.js -->
<script src="js/modules/export.module.js"></script>
<!-- 移除 organize.module.js -->
<script src="js/modules/ui.module.js"></script>
<script src="js/app.js"></script>
```

- [ ] **Step 10: 验证 HTML 结构**

浏览器检查 Tab 导航显示正确。

- [ ] **Step 11: 提交**

```bash
git add public/index.html
git commit -m "feat: restructure HTML - tabs, remove organize, settings dropdown, inline progress"
```

---

### Task 2: SettingsModule 改为 Tab 内配置（保留核心逻辑）

**Files:**
- Modify: `public/js/modules/settings.module.js`

**现有代码分析（settings.module.js）：**
- `cacheElements()`: 缓存下拉面板元素（需改为 Tab 内元素）
- `renderSettings()`: 动态渲染配置表单（保留）
- `handleVerify()`: 验证 + StateManager 更新 + 事件触发（保留）
- `autoEnableTabs()`: 启用 export/organize Tab（改为 export/convert）
- `toggleSettings()`, `closeSettings()`: 下拉面板逻辑（移除）

- [ ] **Step 1: 修改 cacheElements 函数**

只缓存静态容器元素（表单由 renderSettings 动态渲染，动态元素在 renderSettings 后通过 bindAuthConfigEvents 绑定）：

```javascript
function cacheElements() {
  // 只缓存静态容器，动态表单元素在 renderSettings() 后绑定
  elements.settingsConfigContent = document.getElementById('settingsConfigContent');
}
```

- [ ] **Step 2: 移除下拉面板相关函数**

删除 `toggleSettings()`、`closeSettings()` 函数，以及 bindEvents 中对 settingsTrigger/settingsClose 的监听。

- [ ] **Step 3: 修改 bindEvents 函数**

移除下拉面板事件监听，保留 config:updated 监听。动态表单元素的事件在 renderSettings() 后通过 bindAuthConfigEvents 绑定：

```javascript
function bindEvents() {
  // 监听配置变化事件
  document.addEventListener('config:updated', loadConfig);

  // 注意：Token 输入框、验证按钮等动态元素的事件
  // 在 renderSettings() 渲染后由 bindAuthConfigEvents() 绑定
}
```

> **重要：** 现有 `renderSettings()` 内部已调用 `bindAuthConfigEvents()` 来绑定动态渲染的表单元素事件。需确认该函数存在且正常工作，如果现有代码中没有 `bindAuthConfigEvents`，则需在 `renderSettings()` 末尾添加事件绑定逻辑。

- [ ] **Step 4: 修改 autoEnableTabs 函数**

将 organize 改为 convert：

```javascript
function autoEnableTabs() {
  if (typeof UIModule !== 'undefined') {
    UIModule.enableTab('export');
    UIModule.enableTab('convert');  // 改为 convert

    // ... StateManager 和事件触发保持不变
  }
}
```

- [ ] **Step 5: 修改 renderSettings 中验证按钮启用逻辑**

在 handleVerify 成功后，将 Tab 启用改为：

```javascript
// 启用其他 Tab
if (UIModule) {
  UIModule.enableTab('export');
  UIModule.enableTab('convert');  // 改为 convert
}
```

- [ ] **Step 6: 修改 loadConfig 函数**

将渲染目标改为 Tab 内的 settingsConfigContent：

```javascript
async function loadConfig() {
  if (!elements.settingsConfigContent) return;

  elements.settingsConfigContent.innerHTML = '<p class="settings-loading">加载中...</p>';

  try {
    const data = await API.auth.getConfig();
    if (data.success) {
      config = data.data;
      renderSettings();
    }
  } catch (err) {
    console.error('加载配置失败:', err);
    renderSettings();
  }
}
```

- [ ] **Step 7: 更新导出的函数列表**

```javascript
return {
  init,
  refresh,
  // 移除 toggleSettings, closeSettings
};
```

- [ ] **Step 8: 验证设置 Tab 功能**

浏览器检查设置 Tab 配置表单正常，验证能触发 auth:success 事件。

- [ ] **Step 9: 提交**

```bash
git add public/js/modules/settings.module.js
git commit -m "feat: move settings dropdown to tab, preserve autoEnableTabs and events"
```

---

### Task 3: UIModule - Tab 切换和进度 Toast 组件

**Files:**
- Modify: `public/js/modules/ui.module.js`

**现有代码分析（ui.module.js）：**
- `switchTab()`: 硬编码 export/organize/help（需改为 export/convert/settings）
- `enableTab()`: 启用 Tab（保持不变）
- `updateProgress()`: 内联进度更新（移除，改用 Toast）
- `toggleLogPanel()`: 日志折叠（需适配新 HTML 结构）

- [ ] **Step 1: switchTab 函数无需修改**

> 现有 switchTab 函数（line 48-63）已是动态实现，使用 `btn.dataset.tab` 和 `panel.id` 匹配，不存在硬编码。无需修改。

现有代码：
```javascript
function switchTab(tabName) {
  elements.tabBtns.forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  elements.tabPanels.forEach(panel => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (StateManager) {
    StateManager.setState('ui.activeTab', tabName);
  }
}
```

- [ ] **Step 2: 添加进度 Toast 创建函数**

```javascript
/**
 * 创建进度 Toast（右下角）
 * @param {string} taskId - 任务 ID
 * @returns {HTMLElement} Toast 元素
 */
function createProgressToast(taskId) {
  // 移除已有 Toast（避免堆叠）
  const existingToast = document.querySelector('.progress-toast');
  if (existingToast) existingToast.remove();

  const toast = document.createElement('div');
  toast.className = 'progress-toast';
  toast.id = `progress-toast-${taskId}`;
  toast.innerHTML = `
    <button class="progress-toast-close" data-action="close">&times;</button>
    <p class="progress-toast-title">⏳ 导出进度 0%</p>
    <div class="progress-toast-bar">
      <div class="progress-toast-fill" style="width: 0%"></div>
    </div>
    <p class="progress-toast-text">已导出 0/0 | 失败 0</p>
    <p class="progress-toast-hint" style="font-size:10px;color:#888;">点击查看详情</p>
  `;
  document.body.appendChild(toast);

  // 绑定关闭按钮（避免 onclick 内联）
  const closeBtn = toast.querySelector('.progress-toast-close');
  closeBtn?.addEventListener('click', () => closeProgressToast(taskId));

  return toast;
}
```

- [ ] **Step 3: 添加进度 Toast 更新函数**

```javascript
/**
 * 更新进度 Toast
 * @param {string} taskId - 任务 ID
 * @param {object} progress - 进度数据
 */
function updateProgressToast(taskId, progress) {
  const toast = document.getElementById(`progress-toast-${taskId}`);
  if (!toast) return;

  const percent = progress.total > 0 ? Math.round((progress.exportedCount / progress.total) * 100) : 0;
  const fill = toast.querySelector('.progress-toast-fill');
  const title = toast.querySelector('.progress-toast-title');
  const text = toast.querySelector('.progress-toast-text');
  const hint = toast.querySelector('.progress-toast-hint');

  if (fill) fill.style.width = `${percent}%`;

  if (progress.status === 'completed') {
    toast.classList.add('completed');
    if (title) title.textContent = '✅ 导出完成';
    if (text) text.innerHTML = `${progress.total}/${progress.total} 笔记`;
    if (hint) hint.remove();

    // 添加下载按钮
    let actions = toast.querySelector('.progress-toast-actions');
    if (!actions) {
      actions = document.createElement('div');
      actions.className = 'progress-toast-actions';
      actions.innerHTML = `
        <button class="btn btn-success btn-small" data-action="download">下载 ENEX</button>
        <p style="font-size:10px;color:#888;margin-top:4px;">前往「转换」Tab 可转换为 Markdown</p>
      `;
      toast.appendChild(actions);

      // 绑定下载按钮
      const downloadBtn = actions.querySelector('[data-action="download"]');
      downloadBtn?.addEventListener('click', () => {
        API.export.downloadByTask(taskId, 'enex');
      });
    }
  } else {
    if (title) title.textContent = `⏳ 导出进度 ${percent}%`;
    if (text) text.textContent = `已导出 ${progress.exportedCount}/${progress.total} | 失败 ${progress.failedCount}`;
  }
}
```

- [ ] **Step 4: 添加进度 Toast 关闭函数**

```javascript
/**
 * 关闭进度 Toast
 * @param {string} taskId - 任务 ID
 */
function closeProgressToast(taskId) {
  const toast = document.getElementById(`progress-toast-${taskId}`);
  if (toast) toast.remove();
}
```

- [ ] **Step 5: 修改 toggleLogPanel 函数**

适配新的日志面板 HTML：

```javascript
function toggleLogPanel() {
  const panel = document.getElementById('logPanel');
  const content = document.getElementById('logContent');
  const toggle = document.getElementById('logToggle');

  if (!panel || !content) return;

  const isExpanded = panel.classList.contains('log-panel-expanded');

  if (isExpanded) {
    panel.classList.remove('log-panel-expanded');
    panel.classList.add('log-panel-collapsed');
    content.style.display = 'none';
    if (toggle) toggle.textContent = '▼';
  } else {
    panel.classList.remove('log-panel-collapsed');
    panel.classList.add('log-panel-expanded');
    content.style.display = 'block';
    if (toggle) toggle.textContent = '▲';
  }
}
```

- [ ] **Step 6: 移除旧 updateProgress 函数**

删除现有的 `updateProgress()` 函数（内联进度卡不再使用）。

- [ ] **Step 7: 更新导出的函数列表**

```javascript
return {
  init,
  switchTab,
  enableTab,
  disableTab,
  showToast,
  showDialog,
  log,
  createProgressToast,
  updateProgressToast,
  closeProgressToast,
  toggleLogPanel,
  // 移除 updateProgress
};
```

- [ ] **Step 8: 提交**

```bash
git add public/js/modules/ui.module.js
git commit -m "feat: add progress toast, modify tab switch, remove inline updateProgress"
```

---

### Task 4: ExportModule - 禁用列表操作和进度 Toast

**Files:**
- Modify: `public/js/modules/export.module.js`

**现有代码分析（export.module.js）：**
- `handleExport()` (line 930-1014): 需在开头加 `setListDisabled(true)`
- `pollExportProgress()` (line 1080-1156): 需用 Toast 替代 `showProgressCard`/`updateProgress`
- `showProgressCard()` (line 1186-1194): 移除
- `updateProgress()` (line 1199-1207): 移除（改用 UIModule.updateProgressToast）
- `showExportResult()` (line 1161-1181): 改用 Toast 显示完成状态
- 图片格式读取 (line 959, 1028, 1227): 移除（ENEX 格式不需要）

- [ ] **Step 1: 添加禁用列表操作函数**

在 export.module.js 开头添加：

```javascript
/**
 * 禁用列表选择操作
 * @param {boolean} disabled - 是否禁用
 */
function setListDisabled(disabled) {
  const notebookList = document.getElementById('notebookList');
  const noteList = document.getElementById('noteList');
  const exportBtn = document.getElementById('exportSelectedBtn');
  const exportNotebookBtn = document.getElementById('exportNotebookBtn');

  if (disabled) {
    // 添加禁用类（仅 checkbox）
    if (notebookList) {
      notebookList.classList.add('export-disabled');
      notebookList.querySelectorAll('.list-item').forEach(item => item.classList.add('exporting'));
    }
    if (noteList) {
      noteList.classList.add('export-disabled');
      noteList.querySelectorAll('.list-item').forEach(item => item.classList.add('exporting'));
    }

    // 禁用导出按钮
    if (exportBtn) {
      exportBtn.disabled = true;
      exportBtn.textContent = '任务运行中';
    }
    if (exportNotebookBtn) exportNotebookBtn.disabled = true;

  } else {
    // 移除禁用类
    if (notebookList) {
      notebookList.classList.remove('export-disabled');
      notebookList.querySelectorAll('.list-item').forEach(item => item.classList.remove('exporting'));
    }
    if (noteList) {
      noteList.classList.remove('export-disabled');
      noteList.querySelectorAll('.list-item').forEach(item => item.classList.remove('exporting'));
    }

    // 恢复导出按钮
    if (exportBtn) {
      exportBtn.disabled = false;
      exportBtn.textContent = '导出选中';
    }
    if (exportNotebookBtn) exportNotebookBtn.disabled = false;
  }
}
```

- [ ] **Step 2: 修改 handleExport 函数**

在现有 `handleExport` 函数中，`API.export.start()` 返回格式为 `result.data.taskId`（见 line 989）。在调用 API 前禁用列表，调用后创建 Toast：

```javascript
// 在 const result = await API.export.start(...) 之前添加：
setListDisabled(true);

// 替换现有 showProgressCard(true) 和 updateProgress 调用（line 981-982）：
// 删除：showProgressCard(true); updateProgress(0, '准备导出...');

// 在 if (result.success && result.data?.taskId) 块内添加：
const taskId = result.data.taskId;
UIModule?.createProgressToast?.(taskId);
UIModule?.updateProgressToast?.(taskId, { exportedCount: 0, total: result.data.total || totalToExport, status: 'processing' });
UIModule?.log('INFO', `开始导出: ${totalToExport} 笔记`);

// 在 catch 块中添加（line 1001-1009）：
setListDisabled(false);
```

- [ ] **Step 3: 修改 pollExportProgress 函数**

将 `updateProgress()` 改为 `UIModule.updateProgressToast()`，保持 1 秒轮询间隔。

> **注意：** `updateProgressToast` 接收 `{ exportedCount, failedCount, total, status }`，需确认 `API.export.progress()` 返回的字段名与此映射一致。现有 `pollExportProgress` 中从 API 返回解构出的变量名可能不同（如 `progress.exported` vs `progress.exportedCount`），实现时需对照实际 API 返回格式做映射。

```javascript
// line 1100-1102 替换为：
UIModule?.updateProgressToast?.(taskId, {
  exportedCount,
  failedCount,
  total,
  status
});
UIModule?.log('INFO', `进度: ${exportedCount}/${total}, 失败 ${failedCount}`);
```

在 completed/failed 分支添加 `setListDisabled(false)`：

```javascript
if (status === 'completed') {
  clearInterval(exportPollInterval);
  exportPollInterval = null;
  setListDisabled(false);  // 新增

  UIModule?.updateProgressToast?.(taskId, { exportedCount, failedCount, total, status: 'completed' });
  // ...
}
```

- [ ] **Step 4: 移除图片格式相关读取**

删除 line 959、1028、1227 的 `document.querySelector('input[name="exportFormat"]:checked')?.value`，ENEX 格式固定为 'enex'。

- [ ] **Step 5: 移除 showProgressCard 和 updateProgress 函数**

删除 line 1186-1194 的 `showProgressCard()` 和 line 1199-1207 的 `updateProgress()`。

- [ ] **Step 6: 修改 showExportResult 函数**

改用 Toast 显示完成状态（已在 pollExportProgress 中通过 updateProgressToast 处理），移除内联结果显示。

- [ ] **Step 7: 提交**

```bash
git add public/js/modules/export.module.js
git commit -m "feat: add list disable, use progress toast, remove inline progress card"
```

---

### Task 5: App.js - 移除 organize 模块，修正 auth 事件

**Files:**
- Modify: `public/js/app.js`

**现有代码分析（app.js）：**
- line 37-39: OrganizeModule.init() 初始化（移除）
- line 69-70: UIModule.enableTab('organize')（改为 'convert')

- [ ] **Step 1: 移除 OrganizeModule 初始化**

删除 line 35-39：

```javascript
// 移除：初始化整理模块
// if (typeof OrganizeModule !== 'undefined') {
//   OrganizeModule.init();
// }
```

- [ ] **Step 2: 修改 handleAuthSuccess 函数**

将 line 69-70 的 organize 改为 convert：

```javascript
// 启用导出和转换 Tab
if (typeof UIModule !== 'undefined') {
  UIModule.enableTab('export');
  UIModule.enableTab('convert');  // 改为 convert
}
```

- [ ] **Step 3: 提交**

```bash
git add public/js/app.js
git commit -m "feat: remove organize module, change auth event to enable convert tab"
```

---

### Task 6: StateManager - 移除 organize 相关状态

**Files:**
- Modify: `public/js/modules/state.module.js`

**现有代码分析（state.module.js）：**
- line 24-27: organize 状态定义（移除）
- line 218: resetState 中 activeTab 为 'config'（改为 'export')

- [ ] **Step 1: 移除 organize 状态定义**

删除 line 24-27：

```javascript
// 初始状态（移除 organize）
let state = {
  auth: { ... },
  export: { ... },
  // organize: { tags: [], selectedTags: [] },  // 移除
  ui: { activeTab: 'export', theme: 'light' }
};
```

- [ ] **Step 2: 修正 resetState 中 activeTab**

将 line 218 的 `'config'` 改为 `'export'`：

```javascript
ui: {
  activeTab: 'export',  // 改为 export
  theme: 'light'
}
```

- [ ] **Step 3: 移除 resetState 中 organize 状态**

删除 line 213-216：

```javascript
// organize: { tags: [], selectedTags: [] },  // 移除
```

- [ ] **Step 4: 提交**

```bash
git add public/js/modules/state.module.js
git commit -m "feat: remove organize state, fix activeTab default to export"
```

---

### Task 7: CSS 样式调整

**Files:**
- Modify: `public/css/style.css`

- [ ] **Step 1: 添加进度 Toast 样式（右下角）**

```css
/* 进度 Toast 样式（右下角） */
.progress-toast {
  position: fixed;
  bottom: 20px;
  right: 20px;
  background: #fff;
  border-radius: 4px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.15);
  padding: 12px 16px;
  min-width: 220px;
  max-width: 280px;
  z-index: 1000;
  border-left: 4px solid #1976d2;
}

.progress-toast.completed {
  border-left-color: #28a745;
}

.progress-toast-title {
  font-size: 13px;
  font-weight: 500;
  margin: 0;
}

.progress-toast-bar {
  margin-top: 8px;
  height: 6px;
  background: #e9ecef;
  border-radius: 3px;
}

.progress-toast-fill {
  height: 100%;
  background: #1976d2;
  border-radius: 3px;
  transition: width 0.3s ease;
}

.progress-toast-text {
  margin-top: 4px;
  font-size: 11px;
  color: #666;
}

.progress-toast-actions {
  margin-top: 12px;
}

.progress-toast-close {
  position: absolute;
  top: 8px;
  right: 8px;
  background: none;
  border: none;
  font-size: 16px;
  color: #888;
  cursor: pointer;
  padding: 2px;
}
```

- [ ] **Step 2: 添加日志折叠样式（左下角）**

```css
/* 控制台日志折叠样式（左下角） */
.log-panel-collapsed {
  position: fixed;
  bottom: 20px;
  left: 20px;
  background: #f5f5f5;
  border: 1px solid #ddd;
  border-radius: 4px;
  padding: 8px 12px;
  min-width: 160px;
  z-index: 1000;
  cursor: pointer;
}

.log-panel-expanded {
  position: fixed;
  bottom: 20px;
  left: 20px;
  background: #f5f5f5;
  border: 1px solid #ddd;
  border-radius: 4px;
  min-width: 300px;
  max-width: 400px;
  z-index: 1000;
}

.log-panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
}

.log-panel-title {
  font-size: 12px;
}

.log-panel-toggle {
  font-size: 12px;
  color: #888;
}

.log-panel-content {
  padding: 8px 12px;
  font-size: 11px;
  overflow-y: auto;
  max-height: 150px;
  border-top: 1px solid #ddd;
}
```

- [ ] **Step 3: 添加禁用状态样式**

```css
/* 导出过程中的禁用状态 */
.export-disabled {
  /* 不降低 opacity，保持可读性 */
}

.export-disabled .list-item.exporting {
  cursor: not-allowed;
}

/* 仅 checkbox 禁用 */
.list-item.exporting input[type="checkbox"] {
  pointer-events: none;
  opacity: 0.5;
}

/* 列表项 hover 正常显示 */
.list-item.exporting:hover {
  background-color: #f5f5f5;
}
```

- [ ] **Step 4: 添加设置 Tab 配置表单样式**

```css
/* 设置 Tab 配置表单样式 */
#settingsConfigContent .settings-section {
  margin-bottom: 16px;
}

#settingsConfigContent .form-group {
  margin-bottom: 12px;
}

#settingsConfigContent .form-control {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 14px;
}

#settingsConfigContent .status {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: 4px;
  font-size: 13px;
}

#settingsConfigContent .status.success {
  background: #d4edda;
  color: #155724;
}

#settingsConfigContent .status.error {
  background: #f8d7da;
  color: #721c24;
}

#settingsConfigContent .status.loading {
  background: #e3f2fd;
  color: #1976d2;
}
```

- [ ] **Step 5: 删除旧日志面板 CSS**

删除旧的 `.log-panel`、`.log-header`、`.log-content`、`.log-entry` 等样式（从 `.log-panel` 开始，约 line 938 开始的整个日志区块）。

> 实际位置：`.log-panel` 在 line 938。删除范围需确认：从 line 938 到该区块结束（约 line 1036）。

- [ ] **Step 6: 删除旧内联进度卡 CSS**

删除旧的 `.progress-bar`、`.progress-fill`、`.progress-text`、`.result` 等样式（line 758-787）。

> 实际位置：
> - `.progress-bar` 在 line 758
> - `.progress-fill` 在 line 766
> - `.progress-text` 在 line 773
> - `.result` 在 line 779-787

- [ ] **Step 7: 提交**

```bash
git add public/css/style.css
git commit -m "feat: add progress toast, log collapse, disabled state, settings config styles"
```

---

### Task 8: 最终验证和清理

**Files:**
- All modified files

- [ ] **Step 1: 启动开发服务器验证**

```bash
npm run dev
```

验证清单：
1. Tab 导航：导出 | 转换 | 设置
2. 点击导出 Tab，笔记本/笔记列表显示正常
3. 点击导出按钮，右下角出现进度 Toast
4. 导出过程中 checkbox 禁用但 hover 正常
5. 导出完成后 Toast 显示下载按钮
6. 日志面板在左下角，点击可展开/折叠
7. 设置 Tab 显示配置表单 + 帮助文档
8. 右上角无设置下拉按钮
9. 整理 Tab 已消失
10. auth:success 事件能启用 export 和 convert Tab

- [ ] **Step 2: 清理无用代码**

- `organize.module.js` 文件保留（不删除文件本身，仅移除 script 加载和初始化调用）
- 确认没有其他代码引用 `OrganizeModule` 全局变量
- 确认 `config.module.js` 文件可保留（仅移除 script 加载），或直接删除文件

- [ ] **Step 3: 更新 PROGRESS.md**

记录 UI 重构 Phase 1 完成。

- [ ] **Step 4: 最终提交**

```bash
git add -A
git commit -m "feat: complete UI refactor Phase 1"
```

---

## Plan 自检

| 检查项 | 状态 | 说明 |
|--------|------|------|
| Spec 覆盖 | ✅ | P0/P1 任务全部覆盖，autoEnableTabs/StateManager/事件保留 |
| Placeholder 扫描 | ✅ | 无 TBD/TODO |
| 与现有代码对齐 | ✅ | 增量修改而非替换，保留 handleExport/pollProgress 核心逻辑 |
| 迁移路径 | ✅ | 内联进度卡 → Toast，showProgressCard/updateProgress 移除 |
| 死代码清理 | ✅ | ConfigModule script 移除，organize 状态移除，旧 CSS 清理 |
| Tab 切换 | ✅ | switchTab 已是动态实现，无需修改 |
| auth 事件 | ✅ | app.js handleAuthSuccess 改为启用 convert Tab |
| 轮询间隔 | ✅ | 保持 1 秒（现有代码） |
| onclick 内联 | ✅ | 改用 addEventListener 绑定 |
| Toast 堆叠 | ✅ | createProgressToast 先移除已有 Toast |
| layout.css | ✅ | 概览表已移除（本次不修改） |
| 小屏响应 | ✅ | 已移除（桌面端工具不需要） |
| cacheElements 时序 | ✅ | 只缓存静态容器，动态元素在 renderSettings 后绑定 |
| handleExport taskId | ✅ | 使用 result.data.taskId（与现有代码一致） |
| progress 数据映射 | ⚠️ | 需实现时确认 API.export.progress() 返回字段名 |
| 旧 CSS 清理 | ✅ | progress-bar line 758-787, log-panel line 938 开始 |
| organize 文件 | ✅ | 保留文件，仅移除加载和初始化 |