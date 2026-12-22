/**
 * E2E 验证用的假数据（子进程 mock 与测试主进程共用）
 */

const crypto = require('crypto');

const TS = Date.UTC(2026, 11, 21, 8, 0, 0); // 2026-12-21T08:00:00Z
const PNG_BODY = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const PDF_BODY = Buffer.from('%PDF-1.4 fake pdf content for enex test');
const PNG_MD5 = crypto.createHash('md5').update(PNG_BODY).digest('hex');
const PDF_MD5 = crypto.createHash('md5').update(PDF_BODY).digest('hex');

const notebooks = [
  { guid: 'nb-work', name: '工作笔记', stack: null, isDefault: false, updateSequenceNum: 1, serviceUpdated: TS },
  { guid: 'nb-life', name: '生活笔记', stack: null, isDefault: false, updateSequenceNum: 1, serviceUpdated: TS }
];

// 未同步的笔记本（不在 sync 数据中），用于验证按笔记本导出时的 API 回退
const extraNotebook = { guid: 'nb-extra', name: '未同步笔记本', stack: null, isDefault: false, updateSequenceNum: 1, serviceUpdated: TS };

const fullNotes = {
  'note-a': {
    guid: 'note-a',
    title: '会议纪要',
    notebookGuid: 'nb-work',
    created: TS,
    updated: TS,
    content: `<en-note><div>正文 A</div><div><en-todo checked="true" />待办已完成</div><div><en-todo checked="false" />待办未完成</div><div><a href="evernote:///view/1/s65/note-b/note-b/">去看特殊笔记</a></div><en-media type="image/png" hash="${PNG_MD5}"/></en-note>`,
    resources: [
      {
        guid: 'res-a-1',
        mime: 'image/png',
        width: 320,
        height: 240,
        attributes: { fileName: 'diagram.png' },
        data: { body: PNG_BODY, size: PNG_BODY.length, bodyHash: Buffer.from(PNG_MD5, 'hex') }
      }
    ]
  },
  'note-b': {
    guid: 'note-b',
    title: '特殊字符 & <标签> "引号"',
    notebookGuid: 'nb-work',
    created: TS,
    updated: TS,
    content: '<en-note><div>特殊字符测试 ]]> 结束</div></en-note>',
    resources: []
  },
  'note-c': {
    guid: 'note-c',
    title: '合同附件',
    notebookGuid: 'nb-life',
    created: TS,
    updated: TS,
    content: `<en-note><div>正文 C</div><en-media type="application/pdf" hash="${PDF_MD5}"/></en-note>`,
    resources: [
      {
        guid: 'res-c-1',
        mime: 'application/pdf',
        width: 0,
        height: 0,
        attributes: { fileName: 'contract.pdf' },
        data: { body: PDF_BODY, size: PDF_BODY.length, bodyHash: Buffer.from(PDF_MD5, 'hex') }
      }
    ]
  },
  // 不在同步数据中，用于验证 missingGuids 回退路径
  'note-unsynced': {
    guid: 'note-unsynced',
    title: '未同步笔记',
    notebookGuid: 'nb-work',
    created: TS,
    updated: TS,
    content: '<en-note><div>未同步正文</div></en-note>',
    resources: []
  },
  // 位于未同步笔记本中
  'note-extra': {
    guid: 'note-extra',
    title: '未同步笔记本里的笔记',
    notebookGuid: 'nb-extra',
    created: TS,
    updated: TS,
    content: '<en-note><div>正文 D</div></en-note>',
    resources: []
  }
};

// 同步数据只包含 a/b/c（不含 note-unsynced）
const syncNotes = ['note-a', 'note-b', 'note-c'].map(guid => ({
  guid,
  title: fullNotes[guid].title,
  notebookGuid: fullNotes[guid].notebookGuid,
  created: fullNotes[guid].created,
  updated: fullNotes[guid].updated
}));

module.exports = {
  TS,
  PNG_BODY,
  PDF_BODY,
  PNG_MD5,
  PDF_MD5,
  notebooks,
  extraNotebook,
  fullNotes,
  syncNotes,
  usn: 100
};
