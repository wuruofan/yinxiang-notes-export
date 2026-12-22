/**
 * 从请求中获取认证信息
 * 优先级：请求头 > 请求体 > runtime.json > 环境变量
 */
const configService = require('../config/config-service');

async function getCredentialsAsync(req) {
  // 从请求头获取
  const headerToken = req.headers['x-evernote-token'];
  const headerNoteStoreUrl = req.headers['x-evernote-notestore-url'];

  // 从请求体获取
  const bodyToken = req.body?.token;
  const bodyNoteStoreUrl = req.body?.noteStoreUrl;

  // 从查询参数获取（GET 请求，前端 api.module.js 会把凭证放在 query 中）
  const queryToken = req.query?.token;
  const queryNoteStoreUrl = req.query?.noteStoreUrl;

  // 从 config.json 获取（优先于环境变量）
  const configData = await configService.get();

  // 从环境变量获取（最后备用）
  const envToken = process.env.EVERNOTE_TOKEN;
  const envNoteStoreUrl = process.env.EVERNOTE_NOTESTORE_URL;

  const token = headerToken || bodyToken || queryToken || configData.token || envToken;
  const noteStoreUrl = headerNoteStoreUrl || bodyNoteStoreUrl || queryNoteStoreUrl || configData.noteStoreUrl || envNoteStoreUrl;

  if (!token || !noteStoreUrl) {
    const error = new Error('未提供有效的 Token 或 NoteStore URL');
    error.status = 401;
    throw error;
  }

  return { token, noteStoreUrl };
}

/**
 * 同步获取认证信息（用于中间件，不等待异步加载）
 */
function getCredentials(req) {
  // 从请求头获取
  const headerToken = req.headers['x-evernote-token'];
  const headerNoteStoreUrl = req.headers['x-evernote-notestore-url'];

  // 从请求体获取
  const bodyToken = req.body?.token;
  const bodyNoteStoreUrl = req.body?.noteStoreUrl;

  // 从查询参数获取（GET 请求）
  const queryToken = req.query?.token;
  const queryNoteStoreUrl = req.query?.noteStoreUrl;

  // 从 config.json 同步获取
  const configData = configService.getSync();

  // 从环境变量获取
  const envToken = process.env.EVERNOTE_TOKEN;
  const envNoteStoreUrl = process.env.EVERNOTE_NOTESTORE_URL;

  const token = headerToken || bodyToken || queryToken || configData.token || envToken;
  const noteStoreUrl = headerNoteStoreUrl || bodyNoteStoreUrl || queryNoteStoreUrl || configData.noteStoreUrl || envNoteStoreUrl;

  if (!token || !noteStoreUrl) {
    const error = new Error('未提供有效的 Token 或 NoteStore URL');
    error.status = 401;
    throw error;
  }

  return { token, noteStoreUrl };
}

module.exports = { getCredentials, getCredentialsAsync };
