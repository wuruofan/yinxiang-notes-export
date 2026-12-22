/**
 * 导出模块
 * 处理笔记本和笔记的选择与导出
 */

const ExportModule = (function() {
  const elements = {};
  const searchQuery = { notebooks: '', notes: '' };
  const LINK_STYLE_KEY = 'yinxiang_linkStyle';

  let pollTimer = null;
  let isBusy = false;
  let isSyncing = false;

  /**
   * 初始化
   */
  function init() {
    cacheElements();
    bindEvents();
    // 打开页面先用本地 SQLite 缓存渲染，无需重新访问印象笔记 API
    hydrateFromCache();
  }

  /**
   * 缓存 DOM 元素
   */
  function cacheElements() {
    elements.linkStyleSelect = document.getElementById('linkStyleSelect');
    elements.notebookSearch = document.getElementById('notebookSearch');
    elements.clearNotebookSearch = document.getElementById('clearNotebookSearch');
    elements.notebookList = document.getElementById('notebookList');
    elements.noteSearch = document.getElementById('noteSearch');
    elements.clearNoteSearch = document.getElementById('clearNoteSearch');
    elements.noteList = document.getElementById('noteList');
    elements.currentNotebookName = document.getElementById('currentNotebookName');
    elements.divider = document.getElementById('notebookNameDivider');
    elements.selectNotebooksBtn = document.getElementById('selectNotebooksBtn');
    elements.exportBtn = document.getElementById('exportSelectedBtn');
    elements.exportNotebookBtn = document.getElementById('exportNotebookBtn');
    elements.loadNotebooksBtn = document.getElementById('loadNotebooksBtn');
    elements.notebooksErrorMsg = document.getElementById('notebooksErrorMsg');
    elements.syncStatus = document.getElementById('syncStatus');
    elements.selectionSummary = document.getElementById('selectionSummary');
  }

  /**
   * 绑定事件（列表使用事件委托，避免每次渲染重复绑定）
   */
  function bindEvents() {
    if (elements.linkStyleSelect) {
      try {
        const saved = localStorage.getItem(LINK_STYLE_KEY);
        if (saved === 'obsidian' || saved === 'standard') {
          elements.linkStyleSelect.value = saved;
        }
      } catch (_) { /* ignore */ }
      elements.linkStyleSelect.addEventListener('change', () => {
        try {
          localStorage.setItem(LINK_STYLE_KEY, elements.linkStyleSelect.value);
        } catch (_) { /* ignore */ }
      });
    }

    if (elements.notebookSearch) {
      elements.notebookSearch.addEventListener('input', handleNotebookSearch);
    }
    if (elements.clearNotebookSearch) {
      elements.clearNotebookSearch.addEventListener('click', () => {
        resetNotebookSearch();
        renderNotebooks();
      });
    }
    if (elements.noteSearch) {
      elements.noteSearch.addEventListener('input', handleNoteSearch);
    }
    if (elements.clearNoteSearch) {
      elements.clearNoteSearch.addEventListener('click', () => {
        resetNoteSearch();
        renderNotes();
      });
    }
    if (elements.selectNotebooksBtn) {
      elements.selectNotebooksBtn.addEventListener('click', handleSelectAllNotebooks);
    }
    if (elements.exportBtn) {
      elements.exportBtn.addEventListener('click', handleExport);
    }
    if (elements.exportNotebookBtn) {
      elements.exportNotebookBtn.addEventListener('click', handleExportNotebook);
    }
    if (elements.loadNotebooksBtn) {
      elements.loadNotebooksBtn.addEventListener('click', loadNotebooks);
    }
    if (elements.notebookList) {
      elements.notebookList.addEventListener('click', handleNotebookListClick);
    }
    if (elements.noteList) {
      elements.noteList.addEventListener('click', handleNoteListClick);
    }
  }

  /**
   * 获取当前选择的链接风格（standard / obsidian）
   */
  function getLinkStyle() {
    const select = elements.linkStyleSelect;
    if (select && (select.value === 'obsidian' || select.value === 'standard')) {
      return select.value;
    }
    try {
      if (localStorage.getItem(LINK_STYLE_KEY) === 'obsidian') return 'obsidian';
    } catch (_) { /* ignore */ }
    return 'standard';
  }

  // ==================== 数据加载 ====================

  /**
   * 从本地 SQLite 缓存加载元数据（秒开）
   */
  async function hydrateFromCache() {
    try {
      const result = await API.sync.getCached();
      const data = result?.data;
      if (data && Array.isArray(data.notebooks) && data.notebooks.length > 0) {
        applySyncData(data, { fromCache: true });
      } else {
        renderNotebooks();
        updateSyncStatus();
      }
    } catch (err) {
      console.warn('读取本地缓存失败:', err);
      renderNotebooks();
      updateSyncStatus();
    }
  }

  /**
   * 从印象笔记全量同步元数据（点击「重新同步」）
   */
  async function loadNotebooks() {
    if (isSyncing || isBusy) return;

    const hasData = (StateManager?.getState?.('export.notebooks') || []).length > 0;
    if (hasData && UIModule?.showDialog) {
      const confirmResult = await UIModule.showDialog({
        title: '重新同步',
        content: `
          <p>将重新从印象笔记拉取全部笔记本和笔记，可能需要十几秒。</p>
          <p>当前列表会保留，同步期间暂不可操作。</p>
        `,
        buttons: [
          { label: '重新同步', action: 'confirm', class: 'btn-primary' },
          { label: '取消', action: 'cancel', class: 'btn-secondary' }
        ]
      });
      if (confirmResult !== 'confirm') return;
    }

    isSyncing = true;
    const btn = elements.loadNotebooksBtn;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '同步中…';
    }
    hideSyncError();
    if (elements.syncStatus) {
      elements.syncStatus.textContent = '正在从印象笔记同步…';
    }

    if (!hasData && elements.notebookList) {
      elements.notebookList.innerHTML = '<p class="placeholder">正在同步笔记本和笔记，请稍候…</p>';
    }
    UIModule?.log('INFO', '开始同步笔记本和笔记元数据');

    try {
      const result = await API.sync.getMetadata();
      if (!result?.success) {
        throw new Error(result?.message || '同步失败');
      }

      const data = result.data || {};
      resetNotebookSearch();
      resetNoteSearch();
      applySyncData(data, { fromCache: false });

      const notebookCount = (data.notebooks || []).length;
      const noteCount = (data.notes || []).length;
      UIModule?.log('INFO', `同步完成: ${notebookCount} 个笔记本, ${noteCount} 条笔记`);
      UIModule?.showToast(`同步完成：${notebookCount} 个笔记本，${noteCount} 条笔记`, 'success');
      if (noteCount > 3000) {
        UIModule?.showToast('数据量较大，导出可能需要较长时间', 'warning', 8000);
      }
    } catch (err) {
      console.error('同步失败:', err);
      const message = classifySyncError(err);
      UIModule?.log('ERROR', `同步失败: ${err.message}`);
      UIModule?.showToast(message, 'error', 8000);
      showSyncError(message);
      if (!hasData && elements.notebookList) {
        elements.notebookList.innerHTML = '<p class="placeholder">同步失败，点击「重新同步」重试</p>';
      }
      updateSyncStatus();
    } finally {
      isSyncing = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '重新同步';
      }
    }
  }

  function classifySyncError(err) {
    const msg = String(err?.message || '');
    if (/限流|429/.test(msg)) return 'API 限流，请稍后重试';
    if (/认证|401/.test(msg)) return '认证已过期，请在「设置」中重新验证连接';
    return `同步失败：${msg || '未知错误'}`;
  }

  function showSyncError(message) {
    if (!elements.notebooksErrorMsg) return;
    elements.notebooksErrorMsg.textContent = message;
    elements.notebooksErrorMsg.classList.add('show');
    clearTimeout(showSyncError._timer);
    showSyncError._timer = setTimeout(() => hideSyncError(), 6000);
  }

  function hideSyncError() {
    if (!elements.notebooksErrorMsg) return;
    elements.notebooksErrorMsg.classList.remove('show');
    elements.notebooksErrorMsg.textContent = '';
  }

  /**
   * 将同步数据写入状态并刷新界面
   * @param {object} data - { notebooks, notes, usn, syncedAt }
   * @param {object} options - { fromCache }
   */
  function applySyncData(data, { fromCache = false } = {}) {
    const notebooks = (data.notebooks || []).map(nb => ({
      guid: nb.guid,
      name: nb.name || '(未命名笔记本)',
      stack: nb.stack || null
    }));
    const notes = (data.notes || []).map(note => ({
      guid: note.guid,
      title: note.title || '(无标题)',
      notebookGuid: note.notebookGuid || note.notebook_guid,
      created: note.created,
      updated: note.updated
    }));

    const notesByNotebook = {};
    notebooks.forEach(nb => {
      notesByNotebook[nb.guid] = {
        notes: notes.filter(n => n.notebookGuid === nb.guid),
        selectedGuids: new Set()
      };
    });

    // 刷新数据时保留仍然存在的当前笔记本
    const prevCurrent = StateManager?.getState?.('export.currentNotebook');
    const currentNotebook = notebooks.some(nb => nb.guid === prevCurrent) ? prevCurrent : null;

    StateManager?.setState?.('export.notebooks', notebooks);
    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);
    StateManager?.setState?.('export.lastUsn', data.usn || 0);
    StateManager?.setState?.('export.syncedAt', data.syncedAt || null);
    StateManager?.setState?.('export.currentNotebook', currentNotebook);

    if (elements.selectNotebooksBtn) {
      elements.selectNotebooksBtn.style.display = notebooks.length > 0 ? 'inline-flex' : 'none';
    }

    renderNotebooks();
    updateCurrentNotebookDisplay();
    if (currentNotebook) {
      renderNotes();
    } else if (elements.noteList) {
      elements.noteList.innerHTML = '<p class="placeholder">从左侧选择一个笔记本查看笔记</p>';
    }
    updateSyncStatus({ fromCache });
    updateUI();
  }

  function updateSyncStatus({ fromCache = false } = {}) {
    if (!elements.syncStatus) return;

    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    if (notebooks.length === 0) {
      elements.syncStatus.textContent = '尚未同步';
      elements.syncStatus.title = '';
      return;
    }

    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    let noteCount = 0;
    notebooks.forEach(nb => {
      noteCount += notesByNotebook[nb.guid]?.notes?.length || 0;
    });

    const timeText = StateManager?.getState?.('export.syncedAt')
      ? ` · ${fromCache ? '缓存' : '同步'} ${formatDateTime(StateManager.getState('export.syncedAt'))}`
      : '';
    const text = `${notebooks.length} 个笔记本 · ${noteCount.toLocaleString()} 条笔记${timeText}`;
    elements.syncStatus.textContent = text;
    elements.syncStatus.title = text;
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  // ==================== 笔记本列表 ====================

  /**
   * 渲染笔记本列表（保留滚动位置）
   */
  function renderNotebooks() {
    if (!elements.notebookList) return;

    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    const scrollTop = elements.notebookList.scrollTop;

    if (notebooks.length === 0) {
      elements.notebookList.innerHTML = '<p class="placeholder">点击右上角「重新同步」拉取笔记本</p>';
      updateSelectAllButton();
      return;
    }

    const query = searchQuery.notebooks.trim().toLowerCase();
    const filtered = notebooks.filter(nb =>
      nb.name.toLowerCase().includes(query) ||
      (nb.stack && nb.stack.toLowerCase().includes(query))
    );

    if (filtered.length === 0) {
      elements.notebookList.innerHTML = `<p class="no-results">没有匹配「${escapeHtml(searchQuery.notebooks)}」的笔记本</p>`;
      updateSelectAllButton();
      return;
    }

    // 按 stack 分组：非 stack 笔记本在前，按 stack 分组在后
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
    noStack.forEach(nb => {
      html += createNotebookItemHtml(nb, notesByNotebook, currentNotebook);
    });
    stacks.forEach((stackNotebooks, stackName) => {
      html += `<div class="list-item stack-header">${escapeHtml(stackName)}</div>`;
      stackNotebooks.forEach(nb => {
        html += createNotebookItemHtml(nb, notesByNotebook, currentNotebook);
      });
    });

    elements.notebookList.innerHTML = html;

    // 部分选中使用原生 indeterminate 状态
    elements.notebookList.querySelectorAll('input[data-indeterminate="1"]').forEach(cb => {
      cb.indeterminate = true;
    });
    elements.notebookList.scrollTop = scrollTop;

    updateSelectAllButton();
  }

  /**
   * 创建笔记本项 HTML
   */
  function createNotebookItemHtml(notebook, notesByNotebook, currentNotebook) {
    const data = notesByNotebook[notebook.guid] || { notes: [], selectedGuids: new Set() };
    const total = data.notes.length;
    const selected = data.selectedGuids.size;
    const isFull = total > 0 && selected === total;
    const isPartial = selected > 0 && selected < total;
    const isCurrent = notebook.guid === currentNotebook;

    const classes = ['notebook-item'];
    if (isCurrent) classes.push('current');
    if (isFull) classes.push('selected');
    if (isPartial) classes.push('partial');

    const countDisplay = selected > 0 ? `${selected}/${total}` : String(total);
    const checkboxHtml = total === 0
      ? '<input type="checkbox" disabled aria-label="空笔记本">'
      : `<input type="checkbox" ${isFull ? 'checked' : ''} ${isPartial ? 'data-indeterminate="1"' : ''} aria-label="选择 ${escapeHtml(notebook.name)} 下全部笔记">`;

    return `
      <div class="${classes.join(' ')}" data-guid="${escapeHtml(notebook.guid)}">
        ${checkboxHtml}
        <span class="notebook-name">${escapeHtml(notebook.name)}</span>
        <span class="note-count" title="已选 ${selected} / 共 ${total} 条笔记">${countDisplay}</span>
      </div>
    `;
  }

  /**
   * 笔记本列表点击（事件委托）
   */
  function handleNotebookListClick(e) {
    if (isBusy) return;
    const item = e.target.closest('.notebook-item[data-guid]');
    if (!item) return;

    const guid = item.dataset.guid;
    if (e.target.tagName === 'INPUT') {
      toggleNotebookCheckbox(guid, e.target.checked);
      return;
    }

    // 点击笔记本行：切换右侧显示
    const current = StateManager?.getState?.('export.currentNotebook');
    if (current !== guid) {
      StateManager?.setState?.('export.currentNotebook', guid);
      resetNoteSearch();
      if (elements.noteList) elements.noteList.scrollTop = 0;
      renderNotes();
      renderNotebooks();
      updateCurrentNotebookDisplay();
      updateUI();
    }
  }

  /**
   * 勾选/取消笔记本（选中该笔记本下全部笔记）
   */
  function toggleNotebookCheckbox(guid, checked) {
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};
    const data = notesByNotebook[guid];
    if (!data || data.notes.length === 0) return;

    data.selectedGuids = checked ? new Set(data.notes.map(n => n.guid)) : new Set();
    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    renderNotebooks();
    if (StateManager?.getState?.('export.currentNotebook') === guid) {
      renderNotes();
    }
    updateUI();
  }

  /**
   * 全选/取消全选所有笔记本
   */
  function handleSelectAllNotebooks() {
    if (isBusy) return;
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    const allChecked = notebooks.every(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return true;
      return data.selectedGuids.size === data.notes.length;
    });

    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return;
      data.selectedGuids = allChecked ? new Set() : new Set(data.notes.map(n => n.guid));
    });

    StateManager?.setState?.('export.notesByNotebook', notesByNotebook);

    renderNotebooks();
    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    if (currentNotebook && notesByNotebook[currentNotebook]) {
      renderNotes();
    }
    updateUI();
  }

  /**
   * 更新全选按钮状态
   */
  function updateSelectAllButton() {
    const btn = elements.selectNotebooksBtn;
    if (!btn) return;

    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    const hasNotes = notebooks.some(nb => (notesByNotebook[nb.guid]?.notes?.length || 0) > 0);
    btn.style.display = hasNotes ? 'inline-flex' : 'none';

    const allChecked = notebooks.length > 0 && notebooks.every(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return true;
      return data.selectedGuids.size === data.notes.length;
    });

    if (allChecked) {
      btn.textContent = '取消全选';
      btn.classList.add('btn-danger');
    } else {
      btn.textContent = '全选';
      btn.classList.remove('btn-danger');
    }
  }

  // ==================== 搜索 ====================

  function handleNotebookSearch(e) {
    searchQuery.notebooks = e.target.value;
    elements.clearNotebookSearch?.classList.toggle('visible', searchQuery.notebooks.length > 0);
    renderNotebooks();
  }

  function resetNotebookSearch() {
    searchQuery.notebooks = '';
    if (elements.notebookSearch) elements.notebookSearch.value = '';
    elements.clearNotebookSearch?.classList.remove('visible');
  }

  function handleNoteSearch(e) {
    searchQuery.notes = e.target.value;
    elements.clearNoteSearch?.classList.toggle('visible', searchQuery.notes.length > 0);
    renderNotes();
  }

  function resetNoteSearch() {
    searchQuery.notes = '';
    if (elements.noteSearch) elements.noteSearch.value = '';
    elements.clearNoteSearch?.classList.remove('visible');
  }

  // ==================== 笔记列表 ====================

  /**
   * 渲染当前笔记本下的笔记列表
   */
  function renderNotes() {
    if (!elements.noteList) return;

    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    if (!currentNotebook) {
      elements.noteList.innerHTML = '<p class="placeholder">从左侧选择一个笔记本查看笔记</p>';
      return;
    }

    const data = notesByNotebook[currentNotebook];
    if (!data || data.notes.length === 0) {
      elements.noteList.innerHTML = '<p class="placeholder">此笔记本没有笔记</p>';
      return;
    }

    const query = searchQuery.notes.trim().toLowerCase();
    const filtered = query
      ? data.notes.filter(note => note.title.toLowerCase().includes(query))
      : data.notes;

    if (filtered.length === 0) {
      elements.noteList.innerHTML = `<p class="no-results">没有匹配「${escapeHtml(searchQuery.notes)}」的笔记</p>`;
      return;
    }

    const html = filtered.map(note => {
      const checked = data.selectedGuids.has(note.guid);
      return `
        <div class="list-item note-item ${checked ? 'selected' : ''}" data-guid="${escapeHtml(note.guid)}">
          <input type="checkbox" ${checked ? 'checked' : ''} aria-label="选择笔记">
          <span class="title">${escapeHtml(note.title)}</span>
          <span class="meta">${escapeHtml(formatNoteDate(note.updated))}</span>
        </div>
      `;
    }).join('');

    elements.noteList.innerHTML = html;
  }

  function formatNoteDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /**
   * 笔记列表点击（事件委托）
   */
  function handleNoteListClick(e) {
    if (isBusy) return;
    const item = e.target.closest('.note-item[data-guid]');
    if (!item) return;

    const checkbox = item.querySelector('input[type="checkbox"]');
    if (!checkbox) return;

    // 点击行任意位置都切换勾选；点击 checkbox 时浏览器已更新 checked
    if (e.target.tagName !== 'INPUT') {
      checkbox.checked = !checkbox.checked;
    }

    const notebookGuid = StateManager?.getState?.('export.currentNotebook');
    if (!notebookGuid) return;
    toggleNoteSelection(item.dataset.guid, checkbox.checked, notebookGuid);
  }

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

    const item = elements.noteList?.querySelector(`.note-item[data-guid="${noteGuid}"]`);
    if (item) item.classList.toggle('selected', checked);

    renderNotebooks(); // 更新笔记本勾选状态与计数（保留滚动位置）
    updateUI();
  }

  /**
   * 更新当前笔记本标题显示
   */
  function updateCurrentNotebookDisplay() {
    const currentNotebook = StateManager?.getState?.('export.currentNotebook');
    const notebooks = StateManager?.getState?.('export.notebooks') || [];

    if (!elements.currentNotebookName) return;

    if (!currentNotebook) {
      if (elements.divider) elements.divider.style.display = 'none';
      elements.currentNotebookName.textContent = '';
      return;
    }

    const notebook = notebooks.find(nb => nb.guid === currentNotebook);
    if (notebook) {
      if (elements.divider) elements.divider.style.display = 'inline-block';
      elements.currentNotebookName.textContent = notebook.name || '';
    }
  }

  // ==================== 选中状态与按钮 ====================

  /**
   * 统计选中情况
   */
  function getSelectionStats() {
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    let totalNotes = 0;
    let selectedNotes = 0;
    let selectedNotebooks = 0;

    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data) return;
      totalNotes += data.notes.length;
      const selected = data.selectedGuids.size;
      selectedNotes += selected;
      if (selected > 0) selectedNotebooks++;
    });

    return { totalNotes, selectedNotes, selectedNotebooks };
  }

  /**
   * 更新按钮与选中摘要
   */
  function updateUI() {
    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const { selectedNotes, selectedNotebooks } = getSelectionStats();

    if (elements.selectionSummary) {
      if (selectedNotes === 0) {
        elements.selectionSummary.textContent = '未选择任何笔记';
      } else {
        elements.selectionSummary.textContent = `已选 ${selectedNotes} 条笔记 · 来自 ${selectedNotebooks} 个笔记本`;
      }
    }

    if (elements.exportBtn) {
      elements.exportBtn.disabled = isBusy || selectedNotes === 0;
      if (isBusy) {
        elements.exportBtn.textContent = '导出中…';
      } else {
        elements.exportBtn.textContent = selectedNotes > 0 ? `导出选中 (${selectedNotes})` : '导出选中';
      }
    }

    if (elements.exportNotebookBtn) {
      elements.exportNotebookBtn.disabled = isBusy || notebooks.length === 0;
    }

    if (elements.selectNotebooksBtn) {
      elements.selectNotebooksBtn.disabled = isBusy || isSyncing;
    }

    if (elements.loadNotebooksBtn) {
      elements.loadNotebooksBtn.disabled = isBusy || isSyncing;
    }
  }

  /**
   * 进入/退出导出中状态
   */
  function setBusy(busy) {
    isBusy = busy;
    [elements.notebookList, elements.noteList].forEach(list => {
      if (list) list.classList.toggle('list-disabled', busy);
    });
    if (elements.linkStyleSelect) elements.linkStyleSelect.disabled = busy;
    updateUI();
  }

  // ==================== 导出 ====================

  /**
   * 导出选中的笔记
   */
  async function handleExport() {
    if (isBusy) return;

    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    const notesByNotebook = StateManager?.getState?.('export.notesByNotebook') || {};

    const fullNotebooks = [];
    const partialNoteGuids = [];
    let totalNotes = 0;

    notebooks.forEach(nb => {
      const data = notesByNotebook[nb.guid];
      if (!data || data.notes.length === 0) return;

      const total = data.notes.length;
      const selected = data.selectedGuids.size;

      if (selected === total) {
        fullNotebooks.push(nb.guid);
        totalNotes += total;
      } else if (selected > 0) {
        partialNoteGuids.push(...Array.from(data.selectedGuids));
        totalNotes += selected;
      }
    });

    if (totalNotes === 0) {
      UIModule?.showToast('请先选择要导出的笔记', 'warning');
      return;
    }

    UIModule?.log(
      'INFO',
      `开始导出 ${totalNotes} 条笔记（${fullNotebooks.length} 个完整笔记本 + ${partialNoteGuids.length} 条单独笔记）`
    );
    await startExport({ notebookGuids: fullNotebooks, noteGuids: partialNoteGuids, totalNotes });
  }

  /**
   * 导出全部笔记本
   */
  async function handleExportNotebook() {
    if (isBusy) return;

    const notebooks = StateManager?.getState?.('export.notebooks') || [];
    if (notebooks.length === 0) {
      UIModule?.showToast('请先重新同步加载笔记本列表', 'warning');
      return;
    }

    const { totalNotes } = getSelectionStats();
    const confirmResult = await UIModule?.showDialog({
      title: '导出全部笔记本',
      content: `
        <p>将导出 <strong>${notebooks.length} 个笔记本</strong>，共 <strong>${totalNotes} 条笔记</strong>。</p>
        <p>笔记数量较多时需要较长时间，期间请保持页面打开。</p>
      `,
      buttons: [
        { label: '确认导出', action: 'confirm', class: 'btn-primary' },
        { label: '取消', action: 'cancel', class: 'btn-secondary' }
      ]
    });

    if (confirmResult !== 'confirm') return;

    UIModule?.log('INFO', `开始导出全部笔记本: ${notebooks.length} 个, ${totalNotes} 条笔记`);
    await startExport({
      notebookGuids: notebooks.map(nb => nb.guid),
      noteGuids: [],
      totalNotes
    });
  }

  /**
   * 启动导出任务并轮询进度
   */
  async function startExport({ notebookGuids, noteGuids, totalNotes }) {
    setBusy(true);
    UIModule?.log('INFO', `提交导出任务: ${totalNotes} 条笔记`);

    try {
      const result = await API.export.start(notebookGuids, noteGuids, { linkStyle: getLinkStyle() });
      if (!result?.success || !result.data?.taskId) {
        throw new Error(result?.message || '启动导出任务失败');
      }

      const taskId = result.data.taskId;
      UIModule?.createProgressToast(taskId);
      await pollExportProgress(taskId);

      // 延迟自动下载 Markdown，ENEX 可在「导出记录」中下载
      setTimeout(() => handleDownload(taskId, 'markdown'), 600);
    } catch (err) {
      UIModule?.showToast(`导出失败：${err.message}`, 'error', 8000);
      UIModule?.log('ERROR', `导出失败: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  /**
   * 轮询导出进度（递归 setTimeout，避免请求重叠）
   */
  function pollExportProgress(taskId) {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }

    return new Promise((resolve, reject) => {
      const tick = async () => {
        try {
          const result = await API.export.progress(taskId);
          const data = result?.data || {};
          const status = data.status || 'processing';
          const total = data.total || 0;
          const exportedCount = data.exportedCount || 0;
          const failedCount = data.failedCount || 0;
          const pendingCount = data.pendingCount || 0;

          UIModule?.updateProgressToast(taskId, {
            completed: exportedCount,
            failed: failedCount,
            total,
            status
          });
          UIModule?.log(
            'INFO',
            `进度更新: ${status} - 已导出 ${exportedCount}/${total}，失败 ${failedCount}，待处理 ${pendingCount}`
          );

          if (status === 'completed') {
            pollTimer = null;
            showExportResult(exportedCount, failedCount);
            resolve({ exportedCount, failedCount });
            return;
          }

          if (status === 'failed') {
            pollTimer = null;
            UIModule?.log('ERROR', '导出任务执行失败');
            reject(new Error('导出任务执行失败'));
            return;
          }

          if (status === 'paused') {
            pollTimer = null;
            UIModule?.showToast('导出任务已暂停', 'warning', 8000);
            resolve({ paused: true });
            return;
          }

          pollTimer = setTimeout(tick, 800);
        } catch (err) {
          pollTimer = null;
          reject(err);
        }
      };

      tick();
    });
  }

  /**
   * 显示导出结果
   */
  function showExportResult(successCount, errorCount) {
    if (errorCount > 0) {
      UIModule?.log('WARN', `导出完成: 成功 ${successCount}，失败 ${errorCount}`);
      UIModule?.showToast(`导出完成：成功 ${successCount} 篇，失败 ${errorCount} 篇`, 'warning', 8000);
    } else {
      // 完成态由右下角进度卡片展示，避免重复弹一条成功提示
      UIModule?.log('INFO', `导出完成: 成功 ${successCount}`);
    }
  }

  /**
   * 下载导出文件
   */
  function handleDownload(taskId, format = 'markdown') {
    if (!taskId) {
      UIModule?.showToast('无法获取任务 ID，请到「导出记录」中重新下载', 'error');
      return;
    }
    UIModule?.log('INFO', `开始下载: taskId=${taskId}, format=${format}`);
    API.export.downloadByTask(taskId, format);
  }

  /**
   * HTML 转义
   */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text ?? '';
    return div.innerHTML;
  }

  return {
    init,
    loadNotebooks
  };
})();
