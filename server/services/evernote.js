const Evernote = require('evernote');

class EvernoteService {
  constructor(token, noteStoreUrl) {
    this.token = token;
    this.noteStoreUrl = noteStoreUrl;

    this.client = new Evernote.Client({
      token: token,
      sandbox: false,
      china: true  // 使用印象笔记中国服务
    });

    // 修正 SDK 2.0.5 的 getEndpoint：getUserStore() 传入 '/edam/user'，
    // 原实现拼出 https://app.yinxiang.com//edam/user，印象笔记网关会返回 400。
    this.client.getEndpoint = (path) => {
      const base = `https://${this.client.serviceHost}`;
      return path ? `${base}/${String(path).replace(/^\/+/, '')}` : base;
    };
  }

  /**
   * 获取用户信息
   */
  async getUser() {
    const userStore = this.client.getUserStore();
    return await userStore.getUser();
  }

  /**
   * 获取 NoteStore
   */
  getNoteStore() {
    // 使用提供的 noteStoreUrl 创建 NoteStore
    return this.client.getNoteStore(this.noteStoreUrl);
  }

  /**
   * 获取所有笔记本列表
   */
  async listNotebooks() {
    const noteStore = this.getNoteStore();
    return await noteStore.listNotebooks();
  }

  /**
   * 获取单个笔记本信息
   */
  async getNotebook(notebookGuid) {
    const noteStore = this.getNoteStore();
    return await noteStore.getNotebook(notebookGuid);
  }

  /**
   * 获取笔记本下的笔记列表
   */
  async getNotesInNotebook(notebookGuid, offset = 0, maxNotes = 100) {
    const noteStore = this.getNoteStore();

    const filter = new Evernote.NoteStore.NoteFilter();
    filter.notebookGuid = notebookGuid;

    const spec = new Evernote.NoteStore.NotesMetadataResultSpec();
    spec.includeTitle = true;
    spec.includeCreated = true;
    spec.includeUpdated = true;
    spec.includeContentLength = true;

    return await noteStore.findNotesMetadata(filter, offset, maxNotes, spec);
  }

  /**
   * 获取笔记内容
   */
  async getNoteContent(noteGuid) {
    const noteStore = this.getNoteStore();
    return await noteStore.getNoteContent(noteGuid);
  }

  /**
   * 获取笔记基本信息
   */
  async getNote(noteGuid, withContent = false) {
    const noteStore = this.getNoteStore();
    return await noteStore.getNote(noteGuid, withContent, false, false, false);
  }

  /**
   * 获取笔记完整信息（包含资源）
   */
  async getNoteWithResources(noteGuid) {
    const noteStore = this.getNoteStore();
    // getNote(guid, withContent, withResourcesData, withResourcesRecognition, withResourcesAlternateData)
    return await noteStore.getNote(noteGuid, true, true, false, false);
  }

  /**
   * 获取资源二进制数据
   */
  async getResourceData(resourceGuid) {
    const noteStore = this.getNoteStore();
    return await noteStore.getResourceData(resourceGuid);
  }

  /**
   * 获取资源信息
   */
  async getResource(resourceGuid, withData = true) {
    const noteStore = this.getNoteStore();
    return await noteStore.getResource(resourceGuid, withData, false, false, false);
  }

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
    // 每次同步都从 USN 0 全量拉取当前快照，已彻底删除（expunged）的对象不会出现在 notes/notebooks 里，
    // 无须再单独拉 expunged 列表；本地用 replaceActiveNotes / replaceActiveNotebooks 清掉旧记录
    filter.includeExpunged = false;

    return await noteStore.getFilteredSyncChunk(afterUSN, maxEntries, filter);
  }

  /**
   * 获取全部同步数据（分页循环）
   * 印象笔记实际每块最多返回 256 条对象（不是请求的 maxEntries），
   * 必须按 chunkHighUSN 翻页直到达到 updateCount，不能假设固定页数。
   * 最大循环 500 次仅作死循环保护。
   */
  async getAllSyncData() {
    let usn = 0;
    let allNotebooks = [];
    let allNotes = [];
    let totalUpdateCount = 0;
    let loopCount = 0;
    let completed = false;
    const MAX_LOOPS = 500;

    while (loopCount < MAX_LOOPS) {
      loopCount++;
      const chunk = await this.getSyncChunk(usn, 5000);

      allNotebooks.push(...(chunk.notebooks || []));
      allNotes.push(...(chunk.notes || []));
      if (typeof chunk.updateCount === 'number') {
        totalUpdateCount = chunk.updateCount;
      }

      // 检查是否获取完毕
      if (chunk.chunkHighUSN >= chunk.updateCount) {
        completed = true;
        break;
      }

      // 没有前进说明服务端数据异常，停止避免死循环
      if (!chunk.chunkHighUSN || chunk.chunkHighUSN <= usn) {
        break;
      }
      usn = chunk.chunkHighUSN;

      // 控制请求频率，避免限流
      await new Promise(resolve => setTimeout(resolve, 200));
    }

    if (!completed) {
      throw new Error(`同步数据不完整：已获取 ${allNotes.length} 条笔记 / ${allNotebooks.length} 个笔记本，USN 停留在 ${usn}（目标 ${totalUpdateCount}）`);
    }

    // 同步块会包含回收站中的笔记，用 deleted 时间戳标记；导出只关心正常笔记
    const activeNotes = allNotes.filter(n => !n.deleted);
    const deletedCount = allNotes.length - activeNotes.length;

    // 笔记按更新时间倒序排序
    activeNotes.sort((a, b) => b.updated - a.updated);

    // 提取笔记本数据（包含时间戳）
    const notebooks = allNotebooks.map(nb => ({
      guid: nb.guid,
      name: nb.name,
      stack: nb.stack || null,
      updateSequenceNum: nb.updateSequenceNum,
      serviceUpdated: nb.serviceUpdated || null
    }));

    // 提取笔记数据（包含创建和更新时间）
    const notes = activeNotes.map(n => ({
      guid: n.guid,
      title: n.title,
      notebookGuid: n.notebookGuid,
      created: n.created || null,
      updated: n.updated
    }));

    // 同步块当前的 USN（不是某个对象的 updateSequenceNum）
    const finalUsn = totalUpdateCount || 0;

    return {
      usn: finalUsn,
      notebooks,
      notes,
      deletedCount
    };
  }
}

module.exports = EvernoteService;
