import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { listNotes } from './wiki.js';

test('메모 검색은 일치하지 않는 브리핑을 제외하고 긴 본문의 일치 부분을 돌려준다', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE wiki_notes (
        id INTEGER PRIMARY KEY, user_id INTEGER, folder_id INTEGER,
        title TEXT, plain TEXT, tags TEXT, starred INTEGER, share_token TEXT,
        created_at TEXT, updated_at TEXT, deleted_at TEXT
      )
    `);
    const insert = db.prepare('INSERT INTO wiki_notes (user_id, title, plain) VALUES (1, ?, ?)');
    insert.run('데일리 브리핑', '오늘의 일정과 뉴스를 확인합니다.');
    insert.run('데일리 브리핑', '반복되는 긴 본문 '.repeat(100) + '달성률 100%_완료');
    insert.run('다른 메모', '달성률 100AA완료');

    const DB = {
      prepare(sql) {
        return { bind: (...args) => ({ all: async () => ({ results: db.prepare(sql).all(...args) }) }) };
      },
    };
    const search = (q) => listNotes({ DB }, 1, new URL('https://japis.example/?' + new URLSearchParams({ q })));
    assert.equal((await search('')).length, 3);
    assert.deepEqual(await search('일치하지 않는 검색어'), []);
    const matches = await search('100%_완료');
    assert.deepEqual(matches.map((note) => note.id), [2]);
    assert.ok(matches[0].matchExcerpt.includes('100%_완료'));
  } finally {
    db.close();
  }
});
