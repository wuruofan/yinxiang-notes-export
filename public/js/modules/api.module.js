/**
 * API 模块
 * 封装所有 API 请求
 */

const API = (function() {
  const BASE_URL = '/api';

  /**
   * 发送请求
   * @param {string} endpoint - API 端点
   * @param {object} options - 请求选项
   * @returns {Promise} 响应数据
   */
  async function request(endpoint, options = {}) {
    let url = BASE_URL + endpoint;
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    // 获取认证信息
    const cachedToken = StateManager?.getState?.('auth.token');
    const cachedNoteStoreUrl = StateManager?.getState?.('auth.noteStoreUrl');

    // 将认证信息从 headers 移到请求体或查询参数中
    // 避免 HTTP Headers 编码问题（headers 必须只包含 ISO-8859-1 字符）
    // 注意：传入参数优先级高于缓存
    if (cachedToken) {
      if (options.method === 'POST' || options.method === 'PUT' || options.method === 'PATCH') {
        // 对于 POST/PUT/PATCH 请求，将认证信息放在请求体中
        let body = options.body;
        if (typeof body === 'string') {
          body = JSON.parse(body);
        }
        body = body || {};
        // 传入参数优先，只有没传才用缓存
        if (!body.token) {
          body.token = cachedToken;
        }
        if (!body.noteStoreUrl) {
          body.noteStoreUrl = cachedNoteStoreUrl;
        }
        options.body = JSON.stringify(body);
      } else {
        // 对于 GET 请求，将认证信息放在查询参数中
        const urlObj = new URL(url, window.location.origin);
        // 检查 URL 是否已有参数
        if (!urlObj.searchParams.has('token')) {
          urlObj.searchParams.set('token', cachedToken);
        }
        if (cachedNoteStoreUrl && !urlObj.searchParams.has('noteStoreUrl')) {
          urlObj.searchParams.set('noteStoreUrl', cachedNoteStoreUrl);
        }
        url = urlObj.pathname + urlObj.search;
      }
    }

    try {
      const response = await fetch(url, { ...options, headers });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || '请求失败');
      }

      return await response.json();
    } catch (err) {
      console.error('API request failed:', err);
      throw err;
    }
  }

  return {
    // 认证
    auth: {
      verify: (token, noteStoreUrl) =>
        request('/auth/verify', {
          method: 'POST',
          body: JSON.stringify({ token, noteStoreUrl })
        }),
      getConfig: () => request('/auth/config'),
      updateConfig: (token, noteStoreUrl) =>
        request('/auth/config', {
          method: 'POST',
          body: JSON.stringify({ token, noteStoreUrl })
        })
    },

    // 笔记本
    notebooks: {
      list: () => request('/notebooks'),
      getNotes: (guid) => request(`/notebooks/${guid}/notes`),
      get: (guid) => request(`/notebooks/${guid}`)
    },

    // 笔记
    notes: {
      get: (guid) => request(`/notes/${guid}`)
    },

    // 同步
    sync: {
      // 读取本地 SQLite 缓存的元数据（不访问印象笔记 API）
      getCached: () => request('/sync/cached'),
      getMetadata: (afterUsn = 0) =>
        request('/sync/metadata', {
          method: 'POST',
          body: JSON.stringify({ afterUsn })
        })
    },

    // 导出（适配新后端 API）
    export: {
      // 旧版 API（保留兼容）
      note: (guid, imageFormat) =>
        request(`/export/note/${guid}`, {
          method: 'POST',
          body: JSON.stringify({ imageFormat })
        }),
      notebook: (guid, imageFormat) =>
        request(`/export/notebook/${guid}`, {
          method: 'POST',
          body: JSON.stringify({ imageFormat })
        }),

      // 新版 API（Phase 1 架构）
      // 启动导出任务（options: { linkStyle: 'standard' | 'obsidian' }）
      start: (notebookGuids, noteGuids, options = {}) =>
        request('/export/start', {
          method: 'POST',
          body: JSON.stringify({ notebookGuids, noteGuids, ...options })
        }),
      // 获取任务进度
      progress: (taskId) => request(`/export/progress/${taskId}`),
      // 列出已完成任务
      listTasks: () => request('/export/tasks'),
      // 下载导出文件（指定格式）
      downloadByTask: (taskId, format = 'markdown') => {
        const params = new URLSearchParams({ format });
        const cachedToken = StateManager?.getState?.('auth.token');
        const cachedNoteStoreUrl = StateManager?.getState?.('auth.noteStoreUrl');
        if (cachedToken) params.set('token', cachedToken);
        if (cachedNoteStoreUrl) params.set('noteStoreUrl', cachedNoteStoreUrl);
        window.location.href = `${BASE_URL}/export/download/${taskId}?${params.toString()}`;
      },
      // 恢复导出任务
      resume: (taskId) =>
        request(`/export/resume/${taskId}`, {
          method: 'POST'
        }),
      // 删除任务
      deleteTask: (taskId) =>
        request(`/export/task/${taskId}`, {
          method: 'DELETE'
        }),
      // 旧版下载（兼容）
      download: (path) => {
        window.location.href = `/api/export/download?path=${encodeURIComponent(path)}`;
      }
    },

    // 标签
    tags: {
      list: () => request('/tags'),
      delete: (tagGuids) =>
        request('/tags/delete', {
          method: 'POST',
          body: JSON.stringify({ tagGuids })
        }),
      findEmpty: () => request('/tags/empty'),
      getStats: () => request('/tags/stats')
    }
  };
})();
