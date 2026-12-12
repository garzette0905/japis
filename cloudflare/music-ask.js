// Play Lists 문답 — 타임라인 앱과 같은 얼개다.
//
// 화면에서 자연어로 물으면 질문이 큐(music_ask_jobs)에 쌓이고, VM의 질문
// 브릿지가 에이전트 토큰으로 가져가 Codex로 답을 만들어 돌려준다.
// 브릿지가 꺼져 있으면 질문은 큐에 남아 다음에 켜졌을 때 답이 달린다.
//
// 에이전트 토큰(AGENT_TOKEN)은 **음악 데이터에만** 닿는다.
//   · 질문 큐 처리(claim/complete)
//   · 음악 조회(GET /api/agent/music) — 기존 /api/music 과 같은 응답
//   · 링크 일괄 입력(POST /api/agent/music/bulk-urls) — 비어 있는 주소만 채운다
// 다른 화면(위키·건강·재테크 등)에는 닿지 않는다. 토큰이 새어도 음악 목록까지다.
//
// 토큰이 누구의 음악을 보는지는 AGENT_USER_EMAIL 로 정한다. 없으면 관리자가
// 한 명뿐일 때 그 사람으로 정하고, 여럿이면 정하지 못해 503으로 닫는다.

import { listMusic, bulkUpdateTrackUrls } from './music.js';

const nowIso = () => new Date().toISOString();

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

const fail = (error, status = 400, extra = {}) => json({ error, ...extra }, status);

const cleanText = (v, max) =>
  String(v ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);

async function ensureAskTables(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS music_ask_jobs (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       user_id INTEGER NOT NULL,
       question TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending',
       answer TEXT,
       error TEXT,
       model TEXT,
       created_at TEXT NOT NULL,
       claimed_at TEXT,
       answered_at TEXT
     )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS agent_state (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL
     )`
  ).run();
}

const jobView = (r) => ({
  id: r.id,
  question: r.question,
  status: r.status,
  answer: r.answer || '',
  error: r.error || '',
  model: r.model || '',
  createdAt: r.created_at,
  answeredAt: r.answered_at || null,
});

// ──────────────────────────────────────────────────────────────
// 화면 쪽 — 질문 넣기와 목록 (playlists 권한 뒤에서만 부른다)
// ──────────────────────────────────────────────────────────────

export async function createMusicAsk(request, env, userId) {
  await ensureAskTables(env);
  const body = await request.json().catch(() => ({}));
  const question = cleanText(body.question, 2000);
  if (!question) return fail('질문을 적어주세요.');
  const row = await env.DB.prepare(
    `INSERT INTO music_ask_jobs (user_id, question, status, created_at)
     VALUES (?, ?, 'pending', ?) RETURNING *`
  )
    .bind(userId, question, nowIso())
    .first();
  return json({ ok: true, job: jobView(row) });
}

export async function listMusicAsk(env, userId) {
  await ensureAskTables(env);
  const { results } = await env.DB.prepare(
    'SELECT * FROM music_ask_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 30'
  )
    .bind(userId)
    .all();
  return json({
    jobs: (results || []).map(jobView),
    askEnabled: !!env.AGENT_TOKEN,
    agentOnline: await agentOnline(env),
  });
}

// ──────────────────────────────────────────────────────────────
// 에이전트 쪽 — 토큰 하나로만 연다
// ──────────────────────────────────────────────────────────────

function tokenOk(request, env) {
  const expected = String(env.AGENT_TOKEN || '');
  if (!expected) return 'disabled';
  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (given.length !== expected.length) return 'bad';
  let diff = 0;
  for (let i = 0; i < given.length; i += 1) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? 'ok' : 'bad';
}

/** 토큰이 보는 음악의 주인. 정할 수 없으면 null. */
async function agentUserId(env) {
  const email = String(env.AGENT_USER_EMAIL || '').trim().toLowerCase();
  if (email) {
    const row = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    return row ? row.id : null;
  }
  const { results } = await env.DB.prepare(
    "SELECT id FROM users WHERE role = 'admin' AND status = 'active'"
  ).all();
  return results && results.length === 1 ? results[0].id : null;
}

/** 토큰 검사를 통과하면 주인 id를, 아니면 오류 응답을 돌려준다. */
async function requireAgent(request, env) {
  const state = tokenOk(request, env);
  if (state === 'disabled')
    return { error: fail('문답 기능이 꺼져 있습니다. AGENT_TOKEN을 등록하세요.', 503) };
  if (state !== 'ok') return { error: fail('에이전트 토큰이 올바르지 않습니다.', 401) };
  const userId = await agentUserId(env);
  if (!userId)
    return {
      error: fail('에이전트 사용자를 정할 수 없습니다. AGENT_USER_EMAIL을 등록하세요.', 503),
    };
  return { userId };
}

async function touchAgent(env) {
  const row = await env.DB.prepare("SELECT value FROM agent_state WHERE key = 'music_last_seen'")
    .first()
    .catch(() => null);
  const last = row ? Date.parse(row.value) : 0;
  if (Date.now() - last < 60000) return;
  await env.DB.prepare(
    `INSERT INTO agent_state (key, value) VALUES ('music_last_seen', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
    .bind(nowIso())
    .run();
}

async function agentOnline(env) {
  const row = await env.DB.prepare("SELECT value FROM agent_state WHERE key = 'music_last_seen'")
    .first()
    .catch(() => null);
  return !!row && Date.now() - Date.parse(row.value) < 180000;
}

export async function musicAgentHeartbeat(request, env) {
  await ensureAskTables(env);
  const { error } = await requireAgent(request, env);
  if (error) return error;
  await touchAgent(env);
  return json({ ok: true });
}

export async function musicAgentClaim(request, env) {
  await ensureAskTables(env);
  const { error, userId } = await requireAgent(request, env);
  if (error) return error;
  await touchAgent(env);
  // 가져간 지 10분이 지나도 답이 없으면 다시 대기열로 돌린다(브릿지가 죽은 경우).
  const staleBefore = new Date(Date.now() - 10 * 60000).toISOString();
  await env.DB.prepare(
    `UPDATE music_ask_jobs SET status = 'pending', claimed_at = NULL
      WHERE user_id = ? AND status = 'claimed' AND claimed_at < ?`
  )
    .bind(userId, staleBefore)
    .run();
  const row = await env.DB.prepare(
    `UPDATE music_ask_jobs SET status = 'claimed', claimed_at = ?
      WHERE id = (SELECT id FROM music_ask_jobs
                   WHERE user_id = ? AND status = 'pending' ORDER BY id ASC LIMIT 1)
      RETURNING *`
  )
    .bind(nowIso(), userId)
    .first();
  return json({ job: row ? jobView(row) : null });
}

export async function musicAgentComplete(request, env) {
  await ensureAskTables(env);
  const { error, userId } = await requireAgent(request, env);
  if (error) return error;
  await touchAgent(env);
  const body = await request.json().catch(() => ({}));
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return fail('질문 번호가 올바르지 않습니다.');
  const answer = cleanText(body.answer, 20000);
  const errorText = cleanText(body.error, 2000);
  const model = cleanText(body.model, 80);
  if (!answer && !errorText) return fail('답변 또는 오류 중 하나는 있어야 합니다.');
  const row = await env.DB.prepare(
    `UPDATE music_ask_jobs
        SET status = ?, answer = ?, error = ?, model = ?, answered_at = ?
      WHERE id = ? AND user_id = ? AND status IN ('pending', 'claimed')
      RETURNING *`
  )
    .bind(answer ? 'done' : 'error', answer || null, errorText || null, model || null, nowIso(), id, userId)
    .first();
  if (!row) return fail('이미 끝났거나 없는 질문입니다.', 404);
  return json({ ok: true, job: jobView(row) });
}

/** 기존 음악 조회와 같은 응답을 토큰으로 연다. */
export async function musicAgentList(request, env, url) {
  const { error, userId } = await requireAgent(request, env);
  if (error) return error;
  return listMusic(env, userId, url);
}

/** 링크 일괄 입력도 토큰으로 연다. 비어 있는 주소만 채우는 규칙은 그대로다. */
export async function musicAgentBulkUrls(request, env) {
  const { error, userId } = await requireAgent(request, env);
  if (error) return error;
  return bulkUpdateTrackUrls(request, env, userId);
}
