/**
 * UI 模块
 * 处理 UI 交互和 Tab 切换
 */

const UIModule = (function() {
  const elements = {};

  /**
   * 初始化
   */
  function init() {
    cacheElements();
    bindEvents();
    updateActiveTab();
  }

  /**
   * 缓存 DOM 元素
   */
  function cacheElements() {
    elements.tabBtns = document.querySelectorAll('.tab-btn');
    elements.tabPanels = document.querySelectorAll('.tab-panel');
    // 日志面板元素
    elements.logPanel = document.getElementById('logPanel');
    elements.logHeader = document.getElementById('logHeader');
    elements.logToggle = document.getElementById('logToggle');
    elements.logContent = document.getElementById('logContent');
  }

  /**
   * 绑定事件
   */
  function bindEvents() {
    elements.tabBtns.forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    // 日志面板折叠/展开
    if (elements.logHeader) {
      elements.logHeader.addEventListener('click', toggleLogPanel);
    }
  }

  /**
   * 切换 Tab
   * @param {string} tabName - Tab 名称
   */
  function switchTab(tabName) {
    // 更新按钮状态
    elements.tabBtns.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    // 更新面板状态
    elements.tabPanels.forEach(panel => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });

    // 更新状态
    if (StateManager) {
      StateManager.setState('ui.activeTab', tabName);
    }

    // 通知各模块 Tab 已切换（如「转换」Tab 刷新任务列表）
    document.dispatchEvent(new CustomEvent('tab:changed', { detail: { tab: tabName } }));
  }

  /**
   * 更新当前激活的 Tab
   */
  function updateActiveTab() {
    const activeTab = StateManager?.getState?.('ui.activeTab') || 'export';
    switchTab(activeTab);
  }

  /**
   * 启用 Tab
   * @param {string} tabName - Tab 名称
   */
  function enableTab(tabName) {
    const tab = document.querySelector(`[data-tab="${tabName}"]`);
    if (tab) {
      tab.disabled = false;
    }
  }

  /**
   * 禁用 Tab
   * @param {string} tabName - Tab 名称
   */
  function disableTab(tabName) {
    const tab = document.querySelector(`[data-tab="${tabName}"]`);
    if (tab) {
      tab.disabled = true;
    }
  }

  /**
   * 显示状态消息
   * @param {string} message - 消息内容
   * @param {string} type - 消息类型
   * @param {Element} targetElement - 目标元素（可选）
   */
  function showStatus(message, type = 'info', targetElement = null) {
    const statusElement = targetElement || document.getElementById('statusMessage');

    if (statusElement) {
      statusElement.textContent = message;
      statusElement.className = `status ${type}`;
      statusElement.style.display = 'block';

      // 自动隐藏成功消息
      if (type === 'success') {
        setTimeout(() => {
          statusElement.style.display = 'none';
        }, 3000);
      }
    }
  }

  /**
   * 显示加载状态
   * @param {Element} element - 目标元素
   * @param {boolean} loading - 是否加载中
   */
  function setLoading(element, loading) {
    if (!element) return;

    if (loading) {
      element.disabled = true;
      element.dataset.originalText = element.textContent;
      element.textContent = '加载中...';
    } else {
      element.disabled = false;
      if (element.dataset.originalText) {
        element.textContent = element.dataset.originalText;
        delete element.dataset.originalText;
      }
    }
  }

  /**
   * 显示确认对话框
   * @param {string} message - 消息内容
   * @returns {boolean} 用户选择
   */
  function confirm(message) {
    return window.confirm(message);
  }

  /**
   * 显示提示
   * @param {string} message - 消息内容
   */
  function alert(message) {
    window.alert(message);
  }

  /**
   * 显示/隐藏元素
   * @param {Element} element - 元素
   * @param {boolean} visible - 是否可见
   */
  function setVisible(element, visible) {
    if (!element) return;

    if (visible) {
      element.style.display = '';
    } else {
      element.style.display = 'none';
    }
  }

  /**
   * 获取右下角统一提示容器
   */
  function getToastContainer() {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    return container;
  }

  /**
   * 创建进度 Toast（与普通提示统一在右下角堆叠）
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
      <button class="progress-toast-close" data-action="close" aria-label="关闭">&times;</button>
      <div class="progress-toast-head">
        <p class="progress-toast-title">正在导出…</p>
        <button class="progress-toast-link" data-action="open-records" hidden>导出记录</button>
      </div>
      <div class="progress-toast-bar">
        <div class="progress-toast-fill" style="width: 0%"></div>
      </div>
      <p class="progress-toast-text">准备中 · 0/0</p>
      <div class="progress-toast-hint" style="display: none;"></div>
    `;
    getToastContainer().appendChild(toast);

    // 绑定关闭按钮
    const closeBtn = toast.querySelector('.progress-toast-close');
    closeBtn?.addEventListener('click', () => closeProgressToast(taskId));

    // 绑定「导出记录」链接
    const recordsBtn = toast.querySelector('[data-action="open-records"]');
    recordsBtn?.addEventListener('click', () => {
      switchTab('convert');
      closeProgressToast(taskId);
    });

    return toast;
  }

  /**
   * 更新进度 Toast
   * @param {string} taskId - 任务 ID
   * @param {object} progress - 进度数据 { completed, failed, total, status }
   */
  function updateProgressToast(taskId, progress) {
    const toast = document.getElementById(`progress-toast-${taskId}`);
    if (!toast) return;
    if (!progress) return;

    const total = progress.total || 0;
    const completed = progress.completed || 0;
    const failed = progress.failed || 0;
    const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
    const fill = toast.querySelector('.progress-toast-fill');
    const title = toast.querySelector('.progress-toast-title');
    const text = toast.querySelector('.progress-toast-text');
    const hint = toast.querySelector('.progress-toast-hint');
    const recordsBtn = toast.querySelector('[data-action="open-records"]');

    if (fill) fill.style.width = `${percent}%`;

    if (progress.status === 'completed') {
      if (title) {
        title.textContent = '导出完成';
        title.style.color = 'var(--primary-hover)';
      }
      if (recordsBtn) recordsBtn.hidden = false;
      const bar = toast.querySelector('.progress-toast-bar');
      if (bar) bar.style.display = 'none';
      if (text) {
        text.textContent = failed > 0
          ? `成功 ${completed} 篇 · 失败 ${failed} 篇`
          : `${total}/${total} 篇笔记`;
      }

      if (hint) {
        hint.style.display = 'block';
        hint.innerHTML = `
          <button class="btn btn-primary btn-small" data-action="download-markdown">下载 Markdown</button>
          <button class="btn btn-secondary btn-small" data-action="download-enex">下载 ENEX</button>
        `;

        hint.querySelector('[data-action="download-markdown"]')?.addEventListener('click', () => {
          API.export.downloadByTask(taskId, 'markdown');
        });
        hint.querySelector('[data-action="download-enex"]')?.addEventListener('click', () => {
          API.export.downloadByTask(taskId, 'enex');
        });
      }
    } else if (progress.status === 'failed') {
      if (title) {
        title.textContent = '导出失败';
        title.style.color = 'var(--danger)';
      }
      if (recordsBtn) recordsBtn.hidden = true;
      if (fill) fill.style.background = 'var(--danger)';
      if (text) text.textContent = `已导出 ${completed}/${total} · 失败 ${failed}`;
    } else {
      if (title) title.textContent = `正在导出 ${percent}%`;
      if (recordsBtn) recordsBtn.hidden = true;
      if (text) {
        text.textContent = `已导出 ${completed}/${total}${failed > 0 ? ` · 失败 ${failed}` : ''}`;
      }
    }
  }

  /**
   * 关闭进度 Toast
   * @param {string} taskId - 任务 ID
   */
  function closeProgressToast(taskId) {
    const toast = document.getElementById(`progress-toast-${taskId}`);
    if (toast) toast.remove();
  }

  /**
   * 切换日志面板折叠状态
   */
  function toggleLogPanel() {
    const panel = elements.logPanel;
    const content = elements.logContent;
    const toggle = elements.logToggle;

    if (!panel || !content) return;

    const isCollapsed = panel.classList.contains('log-panel-collapsed');

    if (isCollapsed) {
      panel.classList.remove('log-panel-collapsed');
      panel.classList.add('log-panel-expanded');
      content.style.display = 'block';
      if (toggle) toggle.textContent = '▾';
    } else {
      panel.classList.remove('log-panel-expanded');
      panel.classList.add('log-panel-collapsed');
      content.style.display = 'none';
      if (toggle) toggle.textContent = '▴';
    }
  }

  /**
   * 添加日志条目
   * @param {string} level - 日志级别 INFO|WARN|ERROR|DEBUG
   * @param {string} message - 日志消息
   */
  function log(level, message) {
    if (!elements.logContent) return;

    const now = new Date();
    const timeStr = now.toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(now.getMilliseconds()).padStart(3, '0');

    const entry = document.createElement('div');
    entry.className = 'log-entry';
    entry.innerHTML = `<span class="time">[${timeStr}]</span> <span class="level ${level}">${level}</span> <span class="message">${escapeHtml(message)}</span>`;

    elements.logContent.appendChild(entry);

    // 自动滚动到底部
    elements.logContent.scrollTop = elements.logContent.scrollHeight;

    // 限制日志数量
    while (elements.logContent.children.length > 200) {
      elements.logContent.removeChild(elements.logContent.firstChild);
    }
  }

  /**
   * HTML 转义
   */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * 显示 Toast 提示
   * @param {string} message - 消息内容
   * @param {string} type - 类型: 'success' | 'error' | 'warning'
   * @param {number} duration - 显示时长（毫秒）
   */
  function showToast(message, type = 'success', duration = 5000) {
    // 创建或获取 Toast 容器（统一在右下角，与进度卡片堆叠）
    const container = getToastContainer();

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

  return {
    init,
    switchTab,
    enableTab,
    disableTab,
    showStatus,
    setLoading,
    confirm,
    alert,
    setVisible,
    createProgressToast,
    updateProgressToast,
    closeProgressToast,
    toggleLogPanel,
    log,
    showToast,
    showDialog
  };
})();
