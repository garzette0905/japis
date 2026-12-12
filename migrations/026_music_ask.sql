-- Play Lists 문답 질문 큐와 에이전트 상태 표.
-- 코드(music-ask.js)가 표가 없으면 직접 만들므로, 이 파일은 기록용이다.
-- 운영 D1에 미리 적용해도 되고, 적용하지 않아도 배포 후 첫 호출에서 생긴다.

CREATE TABLE IF NOT EXISTS music_ask_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  question    TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending',
  answer      TEXT,
  error       TEXT,
  model       TEXT,
  created_at  TEXT    NOT NULL,
  claimed_at  TEXT,
  answered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_music_ask_jobs_user
  ON music_ask_jobs (user_id, status, id);

CREATE TABLE IF NOT EXISTS agent_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
