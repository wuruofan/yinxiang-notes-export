/**
 * 预加载脚本：用假 EvernoteService 替换真实 SDK（仅用于 E2E 验证）
 * 用法：node --require scripts/fixtures/mock-evernote.js server/index.js
 */

const fixtures = require('./evernote-fixtures');

const evernotePath = require.resolve('../../server/services/evernote');

class FakeEvernoteService {
  constructor(token, noteStoreUrl) {
    this.token = token;
    this.noteStoreUrl = noteStoreUrl;
  }

  async getUser() {
    return { username: 'mock-user', name: 'Mock User', email: 'mock@example.invalid', created: fixtures.TS };
  }

  async listNotebooks() {
    return fixtures.notebooks;
  }

  async getNotebook(guid) {
    if (fixtures.extraNotebook.guid === guid) return fixtures.extraNotebook;
    const nb = fixtures.notebooks.find(n => n.guid === guid);
    if (!nb) throw new Error(`Notebook not found: ${guid}`);
    return nb;
  }

  async getNote(guid, withContent = false) {
    const note = fixtures.fullNotes[guid];
    if (!note) throw new Error(`Note not found: ${guid}`);
    return {
      guid: note.guid,
      title: note.title,
      notebookGuid: note.notebookGuid,
      created: note.created,
      updated: note.updated,
      content: withContent ? note.content : undefined,
      resources: withContent ? note.resources : undefined
    };
  }

  async getNoteWithResources(guid) {
    const note = fixtures.fullNotes[guid];
    if (!note) throw new Error(`Note not found: ${guid}`);
    return { ...note, contentHash: 'mock-content-hash' };
  }

  async getNotesInNotebook(notebookGuid) {
    const notes = Object.values(fixtures.fullNotes)
      .filter(n => n.notebookGuid === notebookGuid)
      .map(n => ({ guid: n.guid, title: n.title, notebookGuid: n.notebookGuid, created: n.created, updated: n.updated }));
    return { notes, totalNotes: notes.length };
  }

  async getAllSyncData() {
    return {
      usn: fixtures.usn,
      notebooks: fixtures.notebooks,
      notes: fixtures.syncNotes
    };
  }
}

require.cache[evernotePath] = {
  id: evernotePath,
  filename: evernotePath,
  loaded: true,
  exports: FakeEvernoteService
};
