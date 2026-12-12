import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  createMusicAsk,
  listMusicAsk,
  musicAgentClaim,
  musicAgentComplete,
  musicAgentList,
  musicAgentBulkUrls,
} from './music-ask.js';

function fixture(envExtra = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec(
    `INSERT INTO users(id,email,role,status,must_change_pw,created_at) VALUES
       (1,'garzette@paran.com','admin','active',0,'2026-01-01'),
       (2,'other@example.com','user','active',0,'2026-01-01')`
  );
  db.exec("INSERT INTO music_artists(id,user_id,name,created_at) VALUES(1,1,'Singer','2026-01-01')");
  db.exec(
    `INSERT INTO music_tracks(id,user_id,artist_id,title,url,play_count,created_at,updated_at)
     VALUES(1,1,1,'Song A','',3,'2026-01-01','2026-01-01')`
  );
  const env = {
    AGENT_TOKEN: 'test-token',
    DB: {
      prepare(sql) {
        return {
          _sql: sql,
          args: [],
          bind(...args) { this.args = args; return this; },
          async first() { return db.prepare(sql).get(...this.args) || null; },
          async all() { return { results: db.prepare(sql).all(...this.args) }; },
          async run() { return db.prepare(sql).run(...this.args); },
        };
      },
      async batch(stmts) { return stmts.map((s) => db.prepare(s._sql).run(...s.args)); },
    },
    ...envExtra,
  };
  const req = (body, token = 'test-token') =>
    new Request('https://japis.test/api/agent/music/claim', {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { db, env, req };
}

test('question round trip: create, claim, complete, list', async () => {
  const { db, env, req } = fixture();
  try {
    const created = await (await createMusicAsk(req({ question: '가장 많이 들은 곡은?' }), env, 1)).json();
    assert.equal(created.job.status, 'pending');

    const claimed = await (await musicAgentClaim(req({}), env)).json();
    assert.equal(claimed.job.id, created.job.id);
    assert.equal(claimed.job.status, 'claimed');

    const done = await (
      await musicAgentComplete(req({ id: created.job.id, answer: 'Song A입니다.', model: 'test' }), env)
    ).json();
    assert.equal(done.job.status, 'done');

    const listed = await (await listMusicAsk(env, 1)).json();
    assert.equal(listed.jobs[0].answer, 'Song A입니다.');
    assert.equal(listed.askEnabled, true);
    assert.equal(listed.agentOnline, true);

    // 이미 끝난 질문은 다시 완료할 수 없다.
    assert.equal((await musicAgentComplete(req({ id: created.job.id, answer: 'x' }), env)).status, 404);
    // 다른 사용자의 목록에는 보이지 않는다.
    assert.deepEqual((await (await listMusicAsk(env, 2)).json()).jobs, []);
  } finally { db.close(); }
});

test('agent token is required and scoped to music data', async () => {
  const { db, env, req } = fixture();
  try {
    assert.equal((await musicAgentClaim(req({}, 'wrong'), env)).status, 401);
    assert.equal((await musicAgentClaim(req({}, ''), env)).status, 401);

    const noToken = fixture({ AGENT_TOKEN: '' });
    assert.equal((await musicAgentClaim(noToken.req({}), noToken.env)).status, 503);
    noToken.db.close();

    const listed = await (
      await musicAgentList(req(undefined), env, new URL('https://japis.test/api/agent/music'))
    ).json();
    assert.equal(listed.total, 1);
    assert.equal(listed.tracks[0].title, 'Song A');
  } finally { db.close(); }
});

test('agent bulk-urls fills only empty links', async () => {
  const { db, env, req } = fixture();
  try {
    const body = { updates: [{ title: 'Song A', artist: 'Singer', url: 'https://example.com/a' }] };
    const first = await (await musicAgentBulkUrls(req(body), env)).json();
    assert.equal(first.updated, 1);
    const second = await (
      await musicAgentBulkUrls(req({ updates: [{ title: 'Song A', artist: 'Singer', url: 'https://example.com/b' }] }), env)
    ).json();
    assert.equal(second.updated, 0);
    assert.equal(db.prepare('SELECT url FROM music_tracks WHERE id=1').get().url, 'https://example.com/a');
  } finally { db.close(); }
});

test('stale claimed jobs return to the queue', async () => {
  const { db, env, req } = fixture();
  try {
    const created = await (await createMusicAsk(req({ question: '질문' }), env, 1)).json();
    await musicAgentClaim(req({}), env);
    db.prepare("UPDATE music_ask_jobs SET claimed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(created.job.id);
    const reclaimed = await (await musicAgentClaim(req({}), env)).json();
    assert.equal(reclaimed.job.id, created.job.id);
    assert.equal(reclaimed.job.status, 'claimed');
  } finally { db.close(); }
});
