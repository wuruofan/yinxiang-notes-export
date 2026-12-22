/**
 * 转换 / 下载模块
 * 列出已完成的导出任务，支持重新下载 Markdown 或 ENEX
 */

const ConvertModule = (function() {
  const elements = {};

  function init() {
    cacheElements();
    bindEvents();
  }

  function cacheElements() {
    elements.list = document.getElementById('convertTaskList');
    elements.refreshBtn = document.getElementById('refreshTasksBtn');
  }

  function bindEvents() {
    if (elements.refreshBtn) {
      elements.refreshBtn.addEventListener('click', () => loadTasks());
    }

    document.addEventListener('tab:changed', (e) => {
      if (e.detail?.tab === 'convert') {
        loadTasks();
      }
    });
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text ?? '';
    return div.innerHTML;
  }

  /**
   * 将任务 ID（YYYYMMDD-HHMMSS / 旧格式 YYYYMMDDTHHMMSS）转成可读时间
   */
  function formatTaskName(taskId) {
    const match = /^(\d{4})(\d{2})(\d{2})[T-](\d{2})(\d{2})(\d{2})$/.exec(String(taskId || ''));
    if (!match) return taskId;
    const [, y, mo, d, h, mi, s] = match;
    return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
  }

  async function loadTasks() {
    if (!elements.list) return;

    elements.list.innerHTML = '<p class="placeholder">加载中...</p>';

    try {
      const result = await API.export.listTasks();
      const tasks = result?.data || [];

      if (tasks.length === 0) {
        elements.list.innerHTML = '<p class="placeholder">暂无导出记录，先在「导出」页导出笔记。</p>';
        return;
      }

      elements.list.innerHTML = tasks.map(task => {
        const linkStyleLabel = task.linkStyle === 'obsidian' ? 'Obsidian 双链' : '标准 Markdown';
        return `
          <div class="convert-task-item" data-task-id="${escapeHtml(task.taskId)}">
            <div class="convert-task-info">
              <div class="convert-task-id">${escapeHtml(formatTaskName(task.taskId))}</div>
              <div class="convert-task-meta">
                ${Number(task.exportedCount || 0).toLocaleString()}/${Number(task.total || 0).toLocaleString()} 条笔记${task.failedCount > 0 ? `，失败 ${task.failedCount}` : ''}
                · ${escapeHtml(linkStyleLabel)}
              </div>
            </div>
            <div class="convert-task-actions">
              ${task.hasMarkdown
                ? `<button class="btn btn-primary btn-small" data-action="markdown" data-task-id="${escapeHtml(task.taskId)}">下载 Markdown</button>`
                : ''}
              ${task.hasEnex
                ? `<button class="btn btn-secondary btn-small" data-action="enex" data-task-id="${escapeHtml(task.taskId)}">下载 ENEX</button>`
                : ''}
            </div>
          </div>
        `;
      }).join('');

      elements.list.querySelectorAll('button[data-action]').forEach(btn => {
        btn.addEventListener('click', () => {
          const taskId = btn.dataset.taskId;
          const format = btn.dataset.action === 'enex' ? 'enex' : 'markdown';
          API.export.downloadByTask(taskId, format);
        });
      });
    } catch (err) {
      console.error('加载导出任务失败:', err);
      elements.list.innerHTML = `<p class="placeholder">加载失败：${escapeHtml(err.message)}</p>`;
    }
  }

  return { init, loadTasks };
})();
