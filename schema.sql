-- JAPIS — Cloudflare D1 스키마 (사용자·화면권한·접속기록)
--
-- 적용 방법:
--   로컬(개발):  npx wrangler d1 execute japis-db --local  --file=./schema.sql
--   운영(배포):  npx wrangler d1 execute japis-db --remote --file=./schema.sql
--
-- 설계 원칙
--   · 회원가입이 없다. **관리자가 사람을 만든다.** 그래서 users 에는 초대한 흔적
--     (created_by)과 관리자만 보는 메모(note)가 함께 있다.
--   · 비밀번호는 PBKDF2-HMAC-SHA256 해시로만 둔다(cloudflare/index.js 의 hashPassword).
--     password_hash 가 NULL 이면 "아직 비밀번호를 정하지 않은 계정" — 그 사람은
--     비밀번호 없이 한 번 들어와 그 자리에서 비밀번호를 만든다.
--   · 서비스(화면) 목록 자체는 DB가 아니라 코드(cloudflare/services.js)에 있다.
--     화면이 늘어나는 일은 배포와 함께 일어나므로, 표를 손대지 않고 파일 한 줄로 는다.
--     이 표에는 "누가 어떤 화면을 볼 수 있는가"만 담는다.

CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,

  email          TEXT NOT NULL UNIQUE,               -- 소문자로 정규화해 저장
  name           TEXT,

  -- NULL = 아직 비밀번호가 없다(최초 1회 비밀번호 없이 로그인 → 즉시 설정).
  -- 형식: 'pbkdf2$<반복수>$<salt>$<hash>'
  password_hash  TEXT,
  session_epoch  INTEGER NOT NULL DEFAULT 0,       -- 전체 기기 로그아웃 시 증가

  role           TEXT NOT NULL DEFAULT 'user',       -- 'admin' | 'user'
  status         TEXT NOT NULL DEFAULT 'active',     -- 'active' | 'blocked'

  -- 1이면 로그인해도 비밀번호를 바꾸기 전에는 아무 화면도 열리지 않는다.
  -- 최초 관리자와, 관리자가 비밀번호를 정해 준 새 사용자가 여기에 해당한다.
  must_change_pw INTEGER NOT NULL DEFAULT 1,

  created_at     TEXT NOT NULL,                      -- ISO8601
  last_login_at  TEXT,
  created_by     INTEGER,                            -- 이 사람을 만든 관리자 users.id
  note           TEXT,                               -- 관리자만 보는 메모

  -- 생체인증(패스키)에 심어 두는 임의의 손잡이. 휴대폰이 로그인할 때 이것을 돌려주면
  -- 누구인지 안다. users.id 를 남의 기기에 적어 두지 않으려고 따로 둔다.
  wa_handle      TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_wa_handle ON users (wa_handle);

-- 누가 어떤 화면을 볼 수 있는가. 행이 **없으면 못 본다**(기본 거부).
--   · allowed = 1 이어야 상단 메뉴에 뜨고 /go/<key> 가 열린다.
--   · reauth  = 1 이면 그 화면에 들어갈 때마다 비밀번호를 한 번 더 받는다.
--   · unlock_ttl 은 그 재인증이 유지되는 초. NULL 이면 환경변수 기본값(600초).
--
-- 관리자(role='admin')는 이 표와 무관하게 모든 화면을 본다 — 권한을 스스로에게서
-- 지워 포털에 못 들어가는 상황을 만들지 않기 위해서다. 다만 재인증은 관리자에게도
-- 걸린다(아래 reauth 기본값은 services.js 가 정한다).
CREATE TABLE IF NOT EXISTS user_services (
  user_id     INTEGER NOT NULL,
  service_key TEXT    NOT NULL,
  allowed     INTEGER NOT NULL DEFAULT 1,
  reauth      INTEGER NOT NULL DEFAULT 1,
  unlock_ttl  INTEGER,
  PRIMARY KEY (user_id, service_key)
);

-- 접속·잠금해제 기록. "누가 언제 어느 화면을 열었나"를 관리자 화면에서 본다.
-- 비밀번호나 세션값은 담지 않는다. ip 는 진단용으로만 쓰고 90일 뒤 크론이 지운다.
CREATE TABLE IF NOT EXISTS access_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER,
  email       TEXT,                                  -- 로그인 실패는 user_id 가 없어 이메일만 남는다
  action      TEXT NOT NULL,                         -- 'login' | 'login_fail' | 'logout' | 'unlock' | 'unlock_fail' | 'open'
  service_key TEXT,
  ok          INTEGER NOT NULL DEFAULT 1,
  ip          TEXT,
  ua          TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_access_log_created ON access_log (created_at);
CREATE INDEX IF NOT EXISTS idx_access_log_user ON access_log (user_id, created_at);

-- 메뉴·북마크·메모 폴더의 사용량. 클릭 때는 click_count 만 바뀌고 하루 한 번
-- sort_rank 를 확정한다. 화면 조회 때마다 순서가 바뀌지 않게 분리한 값이다.
CREATE TABLE IF NOT EXISTS usage_rankings (
  user_id            INTEGER NOT NULL,
  item_type          TEXT    NOT NULL,
  item_key           TEXT    NOT NULL,
  click_count        INTEGER NOT NULL DEFAULT 0,
  ranked_click_count INTEGER NOT NULL DEFAULT 0,
  sort_rank          INTEGER NOT NULL DEFAULT 2147483647,
  updated_at         TEXT    NOT NULL,
  ranked_at          TEXT,
  PRIMARY KEY (user_id, item_type, item_key)
);

CREATE INDEX IF NOT EXISTS idx_usage_rankings_order
  ON usage_rankings (user_id, item_type, sort_rank);

-- 생체인증(WebAuthn 패스키). 여기 있는 것은 **공개키뿐**이다 — 지문도, 개인키도
-- 휴대폰의 보안칩 밖으로 나오지 않는다. 이 표가 통째로 새어도 남의 계정으로
-- 로그인할 재료가 되지 않는다.
--
--   id       인증기가 만든 열쇠 번호(b64url). 주소마다 다른 열쇠가 만들어진다.
--   rp_id    그 열쇠가 매인 호스트. 여기서 만든 것은 여기서만 쓴다(피싱 방어).
--   alg      COSE 서명 알고리즘. -7(ES256) 또는 -257(RS256)만 받는다.
--   sign_count 복제된 인증기 탐지용. 휴대폰 대부분은 늘 0을 돌려준다.
CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id           TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL,
  public_key   TEXT    NOT NULL,                     -- SPKI DER, b64url
  alg          INTEGER NOT NULL,
  rp_id        TEXT    NOT NULL,
  sign_count   INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,                                 -- 'internal,hybrid' 같은 참고값
  label        TEXT,                                 -- 사람이 알아볼 기기 이름
  created_at   TEXT    NOT NULL,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials (user_id);

-- 협업 연동(구글·마이크로소프트)의 토큰. AES-GCM 으로 싸서 넣는다
-- (열쇠는 SESSION_SECRET 에서 뽑는다 — cloudflare/connect.js 의 seal/unseal).
-- 구글 포토·메일·캘린더는 provider='google' 하나를 나눠 쓴다.
CREATE TABLE IF NOT EXISTS connections (
  user_id       INTEGER NOT NULL,
  provider      TEXT    NOT NULL,                    -- 'google' | 'microsoft'
  refresh_token TEXT    NOT NULL,
  access_token  TEXT,
  expires_at    INTEGER,                             -- epoch ms
  account       TEXT,
  updated_at    TEXT    NOT NULL,
  PRIMARY KEY (user_id, provider)
);

-- ── Jaden wiki (포털 안 메모) ───────────────────────────────────────────
-- 자세한 설계는 migrations/004_wiki.sql 의 머리말 참고.
--   · 메모는 사람마다 따로다(user_id 를 모든 질의의 WHERE 에 늘 붙인다)
--   · html 은 화면에 그리는 본문, plain 은 검색이 훑는 민글자
--   · 지운 메모는 deleted_at 을 적어 휴지통으로 옮긴다(진짜 삭제는 거기서 한 번 더)
--   · 그림 파일 자체는 R2(WIKI_FILES)에 있고 여기에는 이름표만 둔다

CREATE TABLE IF NOT EXISTS wiki_folders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  color      TEXT    NOT NULL DEFAULT 'sky',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wiki_folders_user ON wiki_folders (user_id, sort_order);

CREATE TABLE IF NOT EXISTS wiki_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  folder_id  INTEGER,
  title      TEXT    NOT NULL DEFAULT '',
  html       TEXT    NOT NULL DEFAULT '',
  plain      TEXT    NOT NULL DEFAULT '',
  tags       TEXT    NOT NULL DEFAULT '',
  starred    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL,
  deleted_at TEXT,
  -- 공유 — 켜면 32자 hex 이름표가 붙고, /s/<이름표> 하나로 이 메모만 열린다(005).
  share_token TEXT,
  shared_at   TEXT,
  received_share_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_wiki_notes_user   ON wiki_notes (user_id, deleted_at, updated_at);
CREATE INDEX IF NOT EXISTS idx_wiki_notes_folder ON wiki_notes (user_id, folder_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wiki_received_share ON wiki_notes(user_id, received_share_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wiki_notes_share ON wiki_notes (share_token);

CREATE TABLE IF NOT EXISTS wiki_files (
  id         TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  name       TEXT,
  mime       TEXT    NOT NULL,
  size       INTEGER NOT NULL,
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wiki_files_user ON wiki_files (user_id, created_at);

-- ── 북마크 (사내·사외 주소록) ──────────────────────────────────────────
-- 자세한 설계는 migrations/006_bookmarks.sql 의 머리말 참고.
--   · scope 로 사내('in')와 사외('out')를 먼저 가른다
--   · 폴더는 한 겹 더 들어간다(parent_id) — 두 겹부터는 '어디 넣었더라'가 시작된다
--   · 북마크도 사람마다 따로다(user_id 를 모든 질의의 WHERE 에 붙인다)

CREATE TABLE IF NOT EXISTS bookmark_folders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  scope      TEXT    NOT NULL DEFAULT 'out',
  parent_id  INTEGER,
  name       TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bm_folders_user ON bookmark_folders (user_id, scope, sort_order);

CREATE TABLE IF NOT EXISTS bookmarks (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL,
  scope          TEXT    NOT NULL DEFAULT 'out',
  folder_id      INTEGER,
  title          TEXT    NOT NULL,
  url            TEXT    NOT NULL,
  memo           TEXT    NOT NULL DEFAULT '',
  pinned         INTEGER NOT NULL DEFAULT 0,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  opens          INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL,
  last_opened_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_user   ON bookmarks (user_id, scope, folder_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_opened ON bookmarks (user_id, last_opened_at);

-- ── Play Lists (가수와 곡) ─────────────────────────────────────────────
-- 자세한 설계는 migrations/007_playlists.sql 과 009_music_play_counts.sql 참고.

CREATE TABLE IF NOT EXISTS music_artists (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  name       TEXT    NOT NULL,
  memo       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_music_artists_user ON music_artists (user_id, name);

CREATE TABLE IF NOT EXISTS music_tracks (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL,
  artist_id      INTEGER NOT NULL,
  title          TEXT    NOT NULL,
  url            TEXT    NOT NULL DEFAULT '',
  memo           TEXT    NOT NULL DEFAULT '',
  starred        INTEGER NOT NULL DEFAULT 0,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  play_count     INTEGER NOT NULL DEFAULT 0,
  last_played_at TEXT,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_music_tracks_user
  ON music_tracks (user_id, artist_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_music_tracks_plays
  ON music_tracks (user_id, starred DESC, play_count DESC);

-- Play Lists 문답 질문 큐. 화면에서 물으면 쌓이고 VM 브릿지가 답을 단다.
-- 표가 없으면 코드(music-ask.js)가 직접 만들므로 배포 전에 따로 적용하지 않아도 된다.
CREATE TABLE IF NOT EXISTS music_ask_jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  question    TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending',  -- pending | claimed | done | error
  answer      TEXT,
  error       TEXT,
  model       TEXT,
  created_at  TEXT    NOT NULL,
  claimed_at  TEXT,
  answered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_music_ask_jobs_user
  ON music_ask_jobs (user_id, status, id);

-- 에이전트 브릿지 생존 표시 같은 작은 상태값.
CREATE TABLE IF NOT EXISTS agent_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ── 헬스정보 (건강검진 · 인바디 · 혈액검사) ───────────────────────────
-- 자세한 설계는 migrations/010_health.sql 참고.
--
-- 표를 셋으로 나눈 이유 하나만 여기 적어 둔다: 결과지는 해마다 글자가 흔들리고
-- (ALT · SGPT · 혈청지피티) 단위까지 흔들린다. 값 쪽에 이름을 적어 두면 10년치를
-- 나란히 세울 수 없다 — 그래서 값에는 code 만, 이름·단위·참고범위는 이름표에.
--
-- ⚠️ health_metrics 의 **내용(검사항목 170줄)은 migrations/010 에 있다.**
--    여기 CREATE TABLE 만 돌리면 빈 이름표가 생기고, 값을 넣을 수 없다.

CREATE TABLE IF NOT EXISTS health_exams (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  exam_date  TEXT    NOT NULL,                  -- 'YYYY-MM-DD'
  kind       TEXT    NOT NULL DEFAULT 'checkup',-- 'checkup' | 'inbody' | 'blood'
  provider   TEXT    NOT NULL DEFAULT '',
  title      TEXT    NOT NULL DEFAULT '',
  memo       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_health_exams_one  ON health_exams (user_id, kind, exam_date);
CREATE INDEX IF NOT EXISTS        idx_health_exams_user ON health_exams (user_id, kind, exam_date DESC);

CREATE TABLE IF NOT EXISTS health_metrics (
  code       TEXT    PRIMARY KEY,
  name_ko    TEXT    NOT NULL,
  name_en    TEXT    NOT NULL DEFAULT '',
  unit       TEXT    NOT NULL DEFAULT '',
  category   TEXT    NOT NULL,                  -- 분류 키. 이름은 cloudflare/health.js 의 CATEGORIES
  sort_order INTEGER NOT NULL DEFAULT 0,
  ref_low    REAL,
  ref_high   REAL,
  ref_text   TEXT    NOT NULL DEFAULT '',
  direction  TEXT    NOT NULL DEFAULT 'mid',    -- 'low' | 'high' | 'mid' | 'none'
  value_type TEXT    NOT NULL DEFAULT 'num',    -- 'num' | 'text'
  lab_group  TEXT,                              -- '인바디·혈액' 화면이 권하는 묶음
  memo       TEXT    NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_health_metrics_cat ON health_metrics (category, sort_order);

CREATE TABLE IF NOT EXISTS health_results (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  exam_id    INTEGER NOT NULL,
  code       TEXT    NOT NULL,
  value_num  REAL,
  value_text TEXT    NOT NULL DEFAULT '',
  unit       TEXT    NOT NULL DEFAULT '',
  -- 그 해 결과지가 적어 준 참고범위. 비어 있으면 이름표의 것을 쓴다.
  ref_low    REAL,
  ref_high   REAL,
  ref_text   TEXT    NOT NULL DEFAULT '',
  note       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_health_results_one   ON health_results (exam_id, code);
CREATE INDEX IF NOT EXISTS        idx_health_results_trend ON health_results (user_id, code);

-- ── 헬스정보 · 삼성헬스 (하루 한 값) ──────────────────────────────────
-- 자세한 설계는 migrations/018_health_daily.sql 참고. 항목 이름표는 cloudflare/samsung.js.
CREATE TABLE IF NOT EXISTS health_daily (
  user_id    INTEGER NOT NULL,
  code       TEXT    NOT NULL,
  day        TEXT    NOT NULL,                  -- 'YYYY-MM-DD'
  value      REAL    NOT NULL,
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, code, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_health_daily_day ON health_daily (user_id, day);

CREATE TABLE IF NOT EXISTS health_daily_imports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  imported_at TEXT    NOT NULL,
  source      TEXT    NOT NULL DEFAULT '',
  rows        INTEGER NOT NULL DEFAULT 0,
  first_day   TEXT,
  last_day    TEXT
);
CREATE INDEX IF NOT EXISTS idx_health_daily_imports ON health_daily_imports (user_id, id DESC);

-- ── Jaden AI NEWS 선호 학습 ─────────────────────────────────────────
-- 자세한 설계는 migrations/020_news_preferences.sql 참고.
CREATE TABLE IF NOT EXISTS news_feedback (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  url        TEXT    NOT NULL UNIQUE,          -- 비교용으로 정리한 주소(추적 파라미터 제거)
  link       TEXT    NOT NULL,                 -- 원래 주소
  vote       INTEGER NOT NULL,                 -- 1 좋아요 · -1 싫어요
  origin     TEXT    NOT NULL DEFAULT 'card',  -- submit(주소 등록) · card(카드 평가)
  title      TEXT    NOT NULL DEFAULT '',
  summary    TEXT    NOT NULL DEFAULT '',
  domain     TEXT    NOT NULL DEFAULT '',
  vector     TEXT,                             -- Workers AI bge-m3 임베딩(int8 base64). 실패하면 NULL(제목 특징으로 비교)
  user_id    INTEGER,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_news_feedback_vote ON news_feedback (vote, id DESC);

CREATE TABLE IF NOT EXISTS news_sources (
  domain      TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  feed_url    TEXT NOT NULL,
  format      TEXT NOT NULL,                   -- rss · html(목록 화면) · bing(사이트 검색)
  kind        TEXT NOT NULL DEFAULT 'news',    -- news · official · report
  link_prefix TEXT,                            -- html: 글 주소가 시작하는 경로
  created_at  TEXT NOT NULL
);
-- Idempotent, additive storage for hourly summaries and individual export records.
CREATE TABLE IF NOT EXISTS health_hourly (
  user_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  day TEXT NOT NULL,
  hour INTEGER NOT NULL CHECK(hour BETWEEN 0 AND 23),
  value REAL NOT NULL,
  minimum REAL NOT NULL,
  maximum REAL NOT NULL,
  duration_ms REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, code, day, hour)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS health_records (
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  day TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, kind, source_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_health_records_day ON health_records(user_id, kind, day);

-- Vehicle facts are imported separately into the owner's row, never into Git.
CREATE TABLE IF NOT EXISTS car_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL,
  oil_km INTEGER,
  oil_months INTEGER,
  tire_km INTEGER,
  tire_months INTEGER
);
CREATE TABLE IF NOT EXISTS car_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('mileage','oil','tire','repair')),
  date TEXT NOT NULL,
  km INTEGER,
  title TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  cost INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS car_entries_owner ON car_entries(user_id,date,id);
