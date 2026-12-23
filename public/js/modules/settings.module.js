/**
 * 设置模块
 * 处理设置面板，包括认证配置和服务器配置
 */

const SettingsModule = (function() {
  const elements = {};
  let config = null;
  let showToken = false;

  /**
   * 初始化
   */
  function init() {
    cacheElements();
    bindEvents();
    loadConfig();
  }

  /**
   * 缓存 DOM 元素
   */
  function cacheElements() {
    // 只缓存静态容器，动态表单元素在 renderSettings() 后绑定
    elements.settingsConfigContent = document.getElementById('settingsConfigContent');
  }

  /**
   * 绑定事件
   */
  function bindEvents() {
    // 监听配置变化事件
    document.addEventListener('config:updated', loadConfig);
    // 注意：Token 输入框、验证按钮等动态元素的事件
    // 在 renderSettings() 渲染后由 bindAuthConfigEvents() 绑定
  }

  /**
   * 加载配置
   */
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

  /**
   * 渲染设置面板
   */
  function renderSettings() {
    if (!elements.settingsConfigContent) return;

    const hasConfig = config?.hasConfig || false;
    const tokenConfigured = !!(config?.hasToken || config?.token);
    const noteStoreUrlConfigured = !!(config?.noteStoreUrl);
    const tokenPlaceholder = tokenConfigured ? '已保存（留空则不修改）' : '粘贴您的 Developer Token';

    let html = '';

    // 配置区域（移除标题）
    html += `
      <div class="settings-section">
        ${renderGuideSection()}

        <div class="settings-auth-config">
          <div class="form-group">
            <label for="settingsToken">Developer Token</label>
            <div class="input-with-toggle">
              <input
                type="${showToken ? 'text' : 'password'}"
                id="settingsToken"
                placeholder="${tokenPlaceholder}"
                class="form-control"
                autocomplete="off"
                value=""
              >
              <button type="button" id="settingsToggleToken" class="toggle-btn" title="显示/隐藏">
                ${showToken ? '🙈' : '👁'}
              </button>
            </div>
          </div>

          <div class="form-group">
            <label for="settingsNoteStoreUrl">NoteStore URL</label>
            <input
              type="text"
              id="settingsNoteStoreUrl"
              placeholder="https://app.yinxiang.com/shard/s1/notestore"
              class="form-control"
              value="${hasConfig ? escapeAttr(config.noteStoreUrl || '') : ''}"
            >
            ${tokenConfigured ? '<p class="form-hint">Token 已保存在本机 config.json，页面不会回显；只有更换 Token 时才需要重新填写。</p>' : ''}
          </div>

          <div class="form-actions" style="justify-content: flex-start; gap: 8px; align-items: center;">
            <button id="settingsSaveBtn" class="btn btn-secondary">保存配置</button>
            <button id="settingsVerifyBtn" class="btn btn-primary">验证连接</button>
            <span id="settingsAuthStatus" class="status-inline"></span>
          </div>
        </div>
      </div>
    `;

    elements.settingsConfigContent.innerHTML = html;

    // 绑定认证配置相关事件
    bindAuthConfigEvents();

    // 如果已配置，自动启用导出和整理Tab
    if (hasConfig && tokenConfigured && noteStoreUrlConfigured) {
      autoEnableTabs();
    }
  }

  /**
   * 渲染引导区域
   */
  function renderGuideSection() {
    return `
      <div class="settings-guide">
        <h4>如何获取 Developer Token？</h4>
        <ol class="settings-guide-steps">
          <li>登录印象笔记网页版</li>
          <li>访问 <a href="https://app.yinxiang.com/api/DeveloperToken.action" target="_blank" rel="noopener">Developer Token 页面</a></li>
          <li>点击 "Create a developer token" 按钮</li>
          <li>复制生成的 <strong>Developer Token</strong> 和 <strong>NoteStore URL</strong></li>
        </ol>
        <div class="settings-guide-warning">
          <strong>注意：</strong>请妥善保管您的 Token，不要泄露给他人。
        </div>
      </div>
    `;
  }

  /**
   * 绑定认证配置相关事件
   */
  function bindAuthConfigEvents() {
    const toggleBtn = document.getElementById('settingsToggleToken');
    const saveBtn = document.getElementById('settingsSaveBtn');
    const verifyBtn = document.getElementById('settingsVerifyBtn');

    if (toggleBtn) {
      toggleBtn.addEventListener('click', toggleTokenVisibility);
    }

    if (saveBtn) {
      saveBtn.addEventListener('click', handleSave);
    }

    if (verifyBtn) {
      verifyBtn.addEventListener('click', handleVerify);
    }
  }

  /**
   * 保存配置到 config.json
   */
  async function handleSave() {
    const tokenInput = document.getElementById('settingsToken');
    const noteStoreUrlInput = document.getElementById('settingsNoteStoreUrl');
    const statusEl = document.getElementById('settingsAuthStatus');
    const saveBtn = document.getElementById('settingsSaveBtn');

    const token = tokenInput?.value?.trim() || '';
    const noteStoreUrl = noteStoreUrlInput?.value?.trim() || '';
    const hasSavedConfig = !!(config?.hasConfig || config?.hasToken);

    if ((!token && !hasSavedConfig) || !noteStoreUrl) {
      showAuthStatus('请填写 Token 和 NoteStore URL', 'error');
      return;
    }

    showAuthStatus('保存中...', 'loading');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中...';
    }

    try {
      await API.auth.updateConfig(token, noteStoreUrl);
      showAuthStatus('✅ 配置已保存', 'success');

      // 更新本地状态（不保存 Token 明文）
      config = { ...(config || {}), token: '', hasToken: true, noteStoreUrl, hasConfig: true };
      if (tokenInput) {
        tokenInput.value = '';
        tokenInput.placeholder = '已保存（留空则不修改）';
      }

      // 更新 StateManager（供界面展示，Token 由服务端使用）
      if (StateManager) {
        StateManager.setState('auth.token', '');
        StateManager.setState('auth.noteStoreUrl', noteStoreUrl);
        StateManager.setState('auth.authenticated', true);
        StateManager.saveState();
      }
    } catch (err) {
      showAuthStatus('❌ 保存失败: ' + err.message, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '保存配置';
      }
    }
  }

  /**
   * 切换 Token 显示/隐藏
   */
  function toggleTokenVisibility() {
    showToken = !showToken;
    const tokenInput = document.getElementById('settingsToken');
    const toggleBtn = document.getElementById('settingsToggleToken');

    if (tokenInput) {
      tokenInput.type = showToken ? 'text' : 'password';
    }

    if (toggleBtn) {
      toggleBtn.textContent = showToken ? '🙈' : '👁';
    }
  }

  /**
   * 处理 Token 验证
   */
  async function handleVerify() {
    const tokenInput = document.getElementById('settingsToken');
    const noteStoreUrlInput = document.getElementById('settingsNoteStoreUrl');
    const statusEl = document.getElementById('settingsAuthStatus');
    const verifyBtn = document.getElementById('settingsVerifyBtn');

    const token = tokenInput?.value?.trim() || '';
    const noteStoreUrl = noteStoreUrlInput?.value?.trim() || '';
    const hasSavedConfig = !!(config?.hasConfig || config?.hasToken);

    if ((!token && !hasSavedConfig) || !noteStoreUrl) {
      showAuthStatus('请填写 Token 和 NoteStore URL', 'error');
      return;
    }

    showAuthStatus('验证中...', 'loading');
    if (verifyBtn) {
      verifyBtn.disabled = true;
      verifyBtn.textContent = '验证中...';
    }

    try {
      const data = await API.auth.verify(token, noteStoreUrl);

      // 更新状态（Token 由服务端保存，前端不留存明文）
      if (StateManager) {
        StateManager.setState('auth.token', '');
        StateManager.setState('auth.noteStoreUrl', noteStoreUrl);
        StateManager.setState('auth.authenticated', true);
        StateManager.setState('auth.user', data.data.user);
        StateManager.saveState();
      }
      config = { ...(config || {}), token: '', hasToken: true, noteStoreUrl, hasConfig: true };
      if (tokenInput) {
        tokenInput.value = '';
        tokenInput.placeholder = '已保存（留空则不修改）';
      }

      showAuthStatus(`✅ 验证成功，欢迎 ${data.data.user.name || data.data.user.username}`, 'success');

      // 启用其他 Tab
      if (UIModule) {
        UIModule.enableTab('export');
        UIModule.enableTab('convert');
      }

      // 触发验证成功事件
      document.dispatchEvent(new CustomEvent('auth:success', { detail: data.data.user }));

    } catch (err) {
      showAuthStatus('❌ ' + err.message, 'error');

      // 触发验证失败事件
      document.dispatchEvent(new CustomEvent('auth:error', { detail: { error: err.message } }));

    } finally {
      if (verifyBtn) {
        verifyBtn.disabled = false;
        verifyBtn.textContent = '验证连接';
      }
    }
  }

  /**
   * 显示认证状态消息
   */
  function showAuthStatus(message, type) {
    const statusEl = document.getElementById('settingsAuthStatus');
    if (statusEl) {
      statusEl.textContent = message;
      statusEl.className = `status-inline ${type}`;
    }
  }

  /**
   * 自动启用导出和整理Tab
   */
  function autoEnableTabs() {
    if (typeof UIModule !== 'undefined') {
      UIModule.enableTab('export');
      UIModule.enableTab('convert');

      // 自动设置认证状态
      if (typeof StateManager !== 'undefined' && config) {
        StateManager.setState('auth.token', '');
        StateManager.setState('auth.noteStoreUrl', config.noteStoreUrl);
        StateManager.setState('auth.authenticated', true);

        // 触发认证成功事件
        document.dispatchEvent(new CustomEvent('auth:autoconfigured', {
          detail: { fromEnv: true }
        }));
      }
    }
  }

  /**
   * 转义 HTML
   */
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * 转义 HTML 属性值
   */
  function escapeAttr(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /**
   * 刷新配置
   */
  function refresh() {
    loadConfig();
  }

  return {
    init,
    refresh
  };
})();
