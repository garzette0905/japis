// Play Lists — 가수와 곡을 적어 두는 화면. **한 화면 안에서 담고, 한 화면 안에서 본다.**
//
// 얼개는 위에서 아래로 한 줄기다. 가수가 150명을 넘으면 왼쪽 기둥은 길게 늘어질 뿐이고,
// 곡 목록은 가운데 좁은 띠에 갇힌다. 그래서 가수는 위쪽 칩 띠로 올리고 곡에 폭을 다 준다.
//   머리     제목 · '유튜브에서 가져오기' · '곡 담기'
//   찾기     검색 · 출처(YouTube / FLO / 직접 입력) 거르기
//   가수     칩 띠 — 두 줄까지만 보이고 '모두 보기'로 편다. '전체'가 맨 앞이다.
//   목록     넓은 화면에서는 두 칸으로 흐른다. 곡마다 출처 아이콘이 앞에 선다.
//
// 가수를 미리 만들어 두지 않아도 된다. 담는 줄에 없는 이름을 적으면 그 자리에서
// 가수가 생긴다 — 한 곡 적으려고 두 번 일하게 하지 않는다(서버의 ensureArtist).

import { el, esc, api, toast } from './util.js';
import { ico } from './icons.js';

const pl = {
  artists: [],
  tracks: [],
  artist: '',        // '' 전체 · '<id>'
  q: '',
  source: '',        // '' 전체 · 'youtube' · 'flo' · 'manual'
  sort: 'views',
  dateField: 'updated',
  from: '',
  to: '',
  editing: null,
  adding: false,     // 담는 줄을 펼쳤는가
  bulk: false,       // 링크 일괄 입력 줄을 펼쳤는가
  ask: false,        // AI 문답 줄을 펼쳤는가
  allArtists: false, // 가수 칩 띠를 다 폈는가
  total: 0,
};

let searchTimer = null;
let loadVersion = 0;

export function musicTimestamp(value) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return '기록 없음';
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date);
  return parts;
}

/** 별도 국적 정보가 없으므로 한글 이름을 한국 가수로 보고 먼저 세운다. 그 안에서는 곡이 많은 가수부터. */
const koreanFirst = (artists) => [...artists].sort((a, b) => {
  const ak = /^[가-힣]/.test(String(a.name || '').trim());
  const bk = /^[가-힣]/.test(String(b.name || '').trim());
  return Number(bk) - Number(ak) || (b.count || 0) - (a.count || 0) ||
    String(a.name).localeCompare(String(b.name), 'ko');
});

// ──────────────────────────────────────────────────────────────
// 출처 — 주소만 보고 가른다
// ──────────────────────────────────────────────────────────────

/**
 * 'youtube' · 'flo' · 'manual'. 유튜브 가져오기도, 손으로 붙인 유튜브 주소도 같은 유튜브다.
 * FLO 는 주소(music-flo.com) 또는 옮겨 적을 때 남긴 'FLO 스트리밍 횟수' 메모로 본다.
 */
export function sourceOf(t) {
  let host = '';
  try {
    host = new URL(String(t?.url || '')).hostname.toLowerCase();
  } catch {
    /* 주소가 없거나 깨졌으면 직접 입력이다 */
  }
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'youtube';
  if (/(^|\.)music-flo\.com$/.test(host) || /^FLO\b/i.test(String(t?.memo || '').trim())) return 'flo';
  return 'manual';
}

/** A captured FLO song can be searched even before its exact track URL is known. */
export function listeningLink(t) {
  if (t?.url) return { url: t.url, search: false };
  if (sourceOf(t) !== 'flo' || !String(t?.title || '').trim()) return null;
  const query = [t.artistName, t.title].filter(Boolean).join(' ');
  return { url: 'https://www.music-flo.com/search/all?keyword=' + encodeURIComponent(query), search: true };
}

const SOURCES = {
  youtube: {
    label: 'YouTube',
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="5" width="21" height="14" rx="4" fill="#ff0033"/><path d="M10 9.1v5.8l5-2.9z" fill="#fff"/></svg>',
  },
  flo: {
    label: 'FLO',
    svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="5" width="21" height="14" rx="4" fill="#3f3fff"/><text x="12" y="15.1" text-anchor="middle" font-family="Arial, sans-serif" font-size="8" font-weight="800" fill="#fff">FLO</text></svg>',
  },
  manual: { label: '직접 입력', svg: null },
};

const sourceBadge = (key) => {
  const s = SOURCES[key];
  return `<span class="pl-src pl-src-${key}" title="출처: ${s.label}" aria-label="출처: ${s.label}">${s.svg || ico('pen')}</span>`;
};

// ──────────────────────────────────────────────────────────────
// 화면
// ──────────────────────────────────────────────────────────────

export async function renderPlaylists(page) {
  page.innerHTML = `
    <div class="pl-head">
      <div class="pl-head-text">
        <h1 class="page-title">Play Lists</h1>
        <p class="page-lead">가수를 적어 두고 그 아래 곡을 쌓습니다. 유튜브 좋아요는 한 번에 가져올 수 있습니다.</p>
      </div>
      <div class="pl-head-acts">
        <button class="btn-utility pl-yt" type="button" id="pl-yt-import"
                title="유튜브에서 좋아요를 누른 음악을 가져와 담습니다">${SOURCES.youtube.svg} 유튜브에서 가져오기</button>
        <button class="btn-utility" type="button" id="pl-bulk-toggle" aria-expanded="false"
                aria-controls="pl-bulk"
                title="곡명·가수·주소를 한 줄에 하나씩 붙여넣어 비어 있는 링크를 한 번에 채웁니다">링크 일괄 입력</button>
        <button class="btn-utility" type="button" id="pl-ask-toggle" aria-expanded="false"
                aria-controls="pl-ask"
                title="목록에 대해 자연어로 물으면 AI가 기록을 조회해 답합니다">AI 문답</button>
        <button class="btn-primary pl-add-toggle" type="button" id="pl-add-toggle" aria-expanded="false"
                aria-controls="pl-new">${ico('plus')} 곡 담기</button>
      </div>
    </div>
    <div class="pl-yt-note" id="pl-yt-note" hidden></div>
    <div id="pl-new" hidden></div>
    <div id="pl-bulk" hidden></div>
    <div id="pl-ask" hidden></div>
    <div class="pl-bar" id="pl-bar"></div>
    <div class="pl-artists" id="pl-artists"></div>
    <div class="pl-here" id="pl-here"></div>
    <div class="pl-list" id="pl-list"><div class="pl-loading">불러오는 중…</div></div>`;

  el('pl-yt-import').addEventListener('click', importYoutube);
  el('pl-add-toggle').addEventListener('click', () => {
    pl.adding = !pl.adding;
    paintNew();
    if (pl.adding) el('pl-title')?.focus();
  });
  el('pl-bulk-toggle').addEventListener('click', () => {
    pl.bulk = !pl.bulk;
    paintBulk();
    if (pl.bulk) el('pl-bulk-in')?.focus();
  });
  el('pl-ask-toggle').addEventListener('click', () => {
    pl.ask = !pl.ask;
    paintAsk();
    if (pl.ask) el('pl-ask-in')?.focus();
  });
  paintBar();
  paintBulk();
  paintAsk();
  await load();
}

async function load() {
  const version = ++loadVersion;
  const q = new URLSearchParams();
  if (pl.q) q.set('q', pl.q);
  else if (pl.artist) q.set('artist', pl.artist);
  q.set('sort', pl.sort);
  q.set('dateField', pl.dateField);
  if (pl.from) q.set('from', pl.from);
  if (pl.to) q.set('to', pl.to);
  try {
    const r = await api(`/api/music?${q}`);
    if (version !== loadVersion || !el('pl-list')) return;
    pl.artists = koreanFirst(r.artists || []);
    pl.tracks = r.tracks || [];
    pl.total = r.total || 0;
  } catch (e) {
    if (version !== loadVersion || !el('pl-list')) return;
    toast(e.message);
    pl.tracks = [];
  }
  paintArtists();
  paintHere();
  paintNew();
  paintSources();
  paintList();
}

// ──────────────────────────────────────────────────────────────
// 유튜브에서 가져오기
// ──────────────────────────────────────────────────────────────

/**
 * 유튜브 좋아요 중 음악을 가져온다. 여러 번 눌러도 이미 담긴 곡은 건너뛴다(서버의 saveTracks).
 * 연결이 없거나 권한이 모자라면 '구글 (다시) 연결하기'를 바로 아래에 띄운다.
 */
async function importYoutube() {
  const btn = el('pl-yt-import');
  const note = el('pl-yt-note');
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const label = btn.innerHTML;
  btn.innerHTML = `${SOURCES.youtube.svg} 가져오는 중…`;
  note.hidden = true;
  try {
    const r = await api('/api/music/youtube-import', { method: 'POST' });
    const more = r.truncated ? ' (최근 좋아요 1,000개까지 보았습니다)' : '';
    note.textContent = `좋아요 ${r.scanned}개 확인 · 음악 ${r.music}개 · 새로 저장 ${r.added}개 · 중복 ${r.skipped}개 · 음악으로 분류되지 않은 영상 ${r.excluded ?? r.scanned - r.music}개 제외.${more} 유튜브 개인 재생횟수는 제공되지 않아 가져오지 않습니다.`;
    note.setAttribute('role', 'status');
    note.hidden = false;
    toast(
      r.added
        ? `새로 ${r.added}곡을 담았습니다. 이미 있던 곡 ${r.skipped}개는 건너뛰었습니다.${more}`
        : r.music
          ? `새로 담을 곡이 없습니다. 음악 ${r.music}곡이 모두 이미 있습니다.${more}`
          : `좋아요 ${r.scanned}개 중 음악으로 분류된 동영상이 없습니다.`
    );
    await load();
  } catch (e) {
    if (e.code === 'disconnected' || e.code === 'reconnect') {
      note.innerHTML = `<span>${esc(e.message)}</span><a class="btn-utility" href="/connect/google/start">구글 ${
        e.code === 'reconnect' ? '다시 ' : ''
      }연결하기</a>`;
      note.hidden = false;
    } else {
      toast(e.message);
    }
  } finally {
    const again = el('pl-yt-import');
    if (again) {
      again.disabled = false;
      again.innerHTML = label;
    }
  }
}

// ──────────────────────────────────────────────────────────────
// 가수 칩 띠
// ──────────────────────────────────────────────────────────────

function paintArtists() {
  const box = el('pl-artists');
  if (!box) return;
  // 고른 가수는 접혀 있어도 보이도록 '전체' 바로 뒤에 세운다.
  const picked = pl.artists.find((a) => String(a.id) === pl.artist);
  const rest = pl.artists.filter((a) => a !== picked);
  const chip = (a) => `<button class="pl-chip${pl.artist === String(a.id) ? ' is-on' : ''}" type="button"
      data-artist="${a.id}" title="${esc(a.memo || a.name)}"><span class="pl-chip-name">${esc(a.name)}</span><span class="pl-count">${a.count}</span></button>`;

  box.innerHTML = `
    <div class="pl-chips${pl.allArtists ? ' is-open' : ''}" role="group" aria-label="가수">
      <button class="pl-chip${pl.artist === '' && !pl.q ? ' is-on' : ''}" type="button" data-artist="">
        <span class="pl-chip-name">전체</span><span class="pl-count">${pl.total}</span></button>
      ${picked ? chip(picked) : ''}
      ${rest.map(chip).join('')}
    </div>
    <div class="pl-chips-foot">
      <button class="pl-link" type="button" id="pl-chips-more">${
        pl.allArtists ? '가수 접기' : `가수 ${pl.artists.length}명 모두 보기`
      }</button>
      <button class="pl-link" type="button" id="pl-add-artist">${ico('plus')} 가수 추가</button>
    </div>`;

  box.querySelectorAll('[data-artist]').forEach((b) =>
    b.addEventListener('click', () => {
      pl.artist = b.dataset.artist;
      pl.q = '';
      const q = el('pl-q');
      if (q) q.value = '';
      load();
    })
  );
  el('pl-chips-more').addEventListener('click', () => {
    pl.allArtists = !pl.allArtists;
    paintArtists();
  });
  el('pl-add-artist').addEventListener('click', async () => {
    const name = prompt('가수 이름', '');
    if (!name) return;
    try {
      await api('/api/music/artists', { method: 'POST', body: { name } });
      load();
    } catch (e) {
      toast(e.message);
    }
  });
}

/** 가수를 골랐을 때만 목록 위에 그 가수의 이름과 고치기·지우기가 선다. */
function paintHere() {
  const box = el('pl-here');
  if (!box) return;
  const a = pl.artists.find((x) => String(x.id) === pl.artist);
  if (!a || pl.q) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `
    <h2 class="pl-here-name">${esc(a.name)}</h2>
    <span class="pl-count">${a.count}곡</span>
    <button class="pl-mini" type="button" id="pl-rename" title="이름 바꾸기" aria-label="${esc(a.name)} 이름 바꾸기">${ico('pen')}</button>
    <button class="pl-mini" type="button" id="pl-delartist" title="가수 지우기" aria-label="${esc(a.name)} 지우기">${ico('trash')}</button>`;

  el('pl-rename').addEventListener('click', async () => {
    const name = prompt('가수 이름', a.name);
    if (name === null) return;
    try {
      await api(`/api/music/artists/${a.id}`, { method: 'PATCH', body: { name } });
      load();
    } catch (e) {
      toast(e.message);
    }
  });
  el('pl-delartist').addEventListener('click', async () => {
    if (!confirm(`'${a.name}' 을(를) 지울까요?\n그 가수의 곡 ${a.count || 0}개도 함께 사라집니다.`)) return;
    try {
      await api(`/api/music/artists/${a.id}`, { method: 'DELETE' });
      pl.artist = '';
      load();
    } catch (e) {
      toast(e.message);
    }
  });
}

// ──────────────────────────────────────────────────────────────
// 담는 줄 — '곡 담기'를 눌러야 펼쳐진다
// ──────────────────────────────────────────────────────────────

const artistOptions = (sel) =>
  pl.artists
    .map((a) => `<option value="${a.id}"${String(sel) === String(a.id) ? ' selected' : ''}>${esc(a.name)}</option>`)
    .join('');

function paintNew() {
  const box = el('pl-new');
  const toggle = el('pl-add-toggle');
  if (!box) return;
  box.hidden = !pl.adding;
  toggle?.setAttribute('aria-expanded', String(pl.adding));
  if (!pl.adding) {
    box.innerHTML = '';
    return;
  }
  const here = /^\d+$/.test(pl.artist) ? pl.artist : '';
  box.innerHTML = `
    <form class="pl-new" id="pl-new-form" autocomplete="off">
      <select class="pl-select" id="pl-artist-sel" aria-label="가수 고르기">
        <option value="">가수 — 새로 적기</option>
        ${artistOptions(here)}
      </select>
      <input class="pl-artist-in" id="pl-artist-new" type="text" maxlength="80"
             placeholder="새 가수 이름" aria-label="새 가수 이름"${here ? ' hidden' : ''}>
      <input class="pl-title" id="pl-title" type="text" maxlength="150" required
             placeholder="곡 이름" aria-label="곡 이름">
      <input class="pl-url" id="pl-url" type="text" inputmode="url" maxlength="600"
             placeholder="들을 주소 (선택 — 유튜브·FLO 무엇이든)" aria-label="들을 주소">
      <input class="pl-memo" id="pl-memo" type="text" maxlength="200" placeholder="메모 (선택)" aria-label="메모">
      <span class="pl-new-acts">
        <button class="btn-primary" type="submit">담기</button>
        <button class="btn-secondary" type="button" id="pl-new-close">닫기</button>
      </span>
    </form>`;

  const sel = el('pl-artist-sel');
  const fresh = el('pl-artist-new');
  // 가수를 고르면 '새 이름' 칸은 숨는다 — 둘 다 보이면 어느 쪽이 쓰이는지 알 수 없다.
  sel.addEventListener('change', () => {
    fresh.hidden = !!sel.value;
    if (!sel.value) fresh.focus();
  });
  el('pl-new-close').addEventListener('click', () => {
    pl.adding = false;
    paintNew();
  });

  el('pl-new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('pl-title').value.trim();
    if (!title) return;
    const body = {
      title,
      artistId: sel.value || null,
      artistName: sel.value ? '' : fresh.value.trim(),
      url: el('pl-url').value.trim(),
      memo: el('pl-memo').value.trim(),
    };
    if (!body.artistId && !body.artistName) return toast('가수를 고르거나 이름을 적어주세요.');
    try {
      await api('/api/music/tracks', { method: 'POST', body });
      toast('담았습니다.');
      await load();
      el('pl-title')?.focus();
    } catch (err) {
      toast(err.message);
    }
  });
}

// ──────────────────────────────────────────────────────────────
// 링크 일괄 입력 — 비어 있는 주소만 한 번에 채운다
// ──────────────────────────────────────────────────────────────

const BULK_SKIP_REASONS = {
  'has-url': '이미 링크가 있음',
  'not-found': '곡을 찾지 못함',
  ambiguous: '같은 곡명·가수가 여럿이라 어느 곡인지 모름',
  'bad-url': '주소가 올바르지 않음',
  duplicate: '같은 곡이 두 번 입력됨',
  'bad-entry': '형식이 맞지 않음',
};

/** 한 줄에 한 곡, `곡명 | 가수 | 주소`. 탭으로 나눈 표를 붙여넣어도 된다. */
function parseBulkLines(text) {
  const updates = [];
  const bad = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\t|\|/).map((s) => s.trim()).filter(Boolean);
    if (parts.length < 3) {
      bad.push(line);
      continue;
    }
    updates.push({
      title: parts.slice(0, -2).join(' | '),
      artist: parts[parts.length - 2],
      url: parts[parts.length - 1],
    });
  }
  return { updates, bad };
}

function paintBulk() {
  const box = el('pl-bulk');
  const toggle = el('pl-bulk-toggle');
  if (!box) return;
  box.hidden = !pl.bulk;
  toggle?.setAttribute('aria-expanded', String(pl.bulk));
  if (!pl.bulk) {
    box.innerHTML = '';
    return;
  }
  // 붙여넣은 글은 목록을 다시 불러와도 사라지지 않게, 펼칠 때 한 번만 그린다.
  if (el('pl-bulk-form')) return;
  box.innerHTML = `
    <form class="pl-bulk" id="pl-bulk-form" autocomplete="off">
      <p class="pl-bulk-help">한 줄에 한 곡씩 <code>곡명 | 가수 | 주소</code> 로 붙여넣으세요.
        주소가 비어 있는 곡에만 채우고, 이미 링크가 있는 곡은 건드리지 않습니다.
        곡명·가수가 정확히 맞는 곡이 하나일 때만 입력하고, 나머지는 이유와 함께 알려드립니다.</p>
      <textarea class="pl-bulk-in" id="pl-bulk-in" rows="8" spellcheck="false"
        placeholder="예) 봄날 | 방탄소년단 | https://www.music-flo.com/detail/track/…/details"
        aria-label="링크 일괄 입력"></textarea>
      <div class="pl-bulk-acts">
        <button class="btn-primary" type="submit" id="pl-bulk-apply">링크 채우기</button>
        <button class="btn-secondary" type="button" id="pl-bulk-close">닫기</button>
        <input class="pl-bulk-file" type="file" id="pl-bulk-file" accept=".txt,text/plain"
               aria-label="링크 목록 파일에서 불러오기" title="곡명 | 가수 | 주소 줄이 든 텍스트 파일을 불러옵니다">
      </div>
      <div class="pl-bulk-result" id="pl-bulk-result" role="status" hidden></div>
    </form>`;

  el('pl-bulk-close').addEventListener('click', () => {
    pl.bulk = false;
    paintBulk();
  });
  // 파일로 만든 목록은 붙여넣기 대신 파일째 불러온다 — 긴 목록이 중간에 잘리지 않는다.
  el('pl-bulk-file').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    el('pl-bulk-in').value = await f.text();
    toast('파일을 불러왔습니다. 링크 채우기를 누르세요.');
  });
  el('pl-bulk-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = el('pl-bulk-apply');
    const result = el('pl-bulk-result');
    const { updates, bad } = parseBulkLines(el('pl-bulk-in').value);
    if (!updates.length) return toast('곡명 | 가수 | 주소 형식으로 한 줄에 한 곡씩 적어주세요.');
    btn.disabled = true;
    try {
      const r = await api('/api/music/tracks/bulk-urls', { method: 'POST', body: { updates } });
      const skipped = [
        ...bad.map((line) => ({ title: line, artist: '', reason: 'bad-entry' })),
        ...(r.skipped || []),
      ];
      result.innerHTML =
        `<strong>${r.updated}곡의 링크를 채웠습니다.</strong>` +
        (skipped.length
          ? ` 건너뛴 ${skipped.length}건:<ul>${skipped
              .map(
                (s) =>
                  `<li>${esc(s.title)}${s.artist ? ` — ${esc(s.artist)}` : ''} · ${esc(
                    BULK_SKIP_REASONS[s.reason] || s.reason
                  )}</li>`
              )
              .join('')}</ul>`
          : '');
      result.hidden = false;
      toast(r.updated ? `${r.updated}곡의 링크를 채웠습니다.` : '채운 링크가 없습니다.');
      await load();
    } catch (err) {
      toast(err.message);
    } finally {
      const again = el('pl-bulk-apply');
      if (again) again.disabled = false;
    }
  });
}

// ──────────────────────────────────────────────────────────────
// AI 문답 — 자연어로 물으면 VM 브릿지가 기록을 조회해 답을 단다
// ──────────────────────────────────────────────────────────────

let askTimer = null;

const ASK_STATUS = {
  pending: '답 대기 중',
  claimed: '답하는 중',
  done: '완료',
  error: '실패',
};

function paintAsk() {
  const box = el('pl-ask');
  const toggle = el('pl-ask-toggle');
  if (!box) return;
  box.hidden = !pl.ask;
  toggle?.setAttribute('aria-expanded', String(pl.ask));
  if (!pl.ask) {
    box.innerHTML = '';
    if (askTimer) clearTimeout(askTimer);
    askTimer = null;
    return;
  }
  if (!el('pl-ask-form')) {
    box.innerHTML = `
    <form class="pl-bulk" id="pl-ask-form" autocomplete="off">
      <p class="pl-bulk-help">목록에 대해 자연어로 물어보세요. 예) 올해 가장 많이 들은 가수는?
        답은 VM 브릿지가 켜져 있을 때 달리고, 꺼져 있으면 질문이 남아 다음에 켜졌을 때 답합니다.</p>
      <p class="pl-bulk-help" id="pl-ask-state" role="status"></p>
      <textarea class="pl-bulk-in" id="pl-ask-in" rows="3" maxlength="2000"
        placeholder="예) 링크가 비어 있는 곡이 몇 곡이야?"
        aria-label="AI 문답 질문"></textarea>
      <div class="pl-bulk-acts">
        <button class="btn-primary" type="submit" id="pl-ask-send">질문하기</button>
        <button class="btn-secondary" type="button" id="pl-ask-close">닫기</button>
      </div>
      <div class="pl-ask-jobs" id="pl-ask-jobs"></div>
    </form>`;
    el('pl-ask-close').addEventListener('click', () => {
      pl.ask = false;
      paintAsk();
    });
    el('pl-ask-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = el('pl-ask-in');
      const question = input.value.trim();
      if (!question) return toast('질문을 적어주세요.');
      const btn = el('pl-ask-send');
      btn.disabled = true;
      try {
        await api('/api/music/ask', { method: 'POST', body: { question } });
        input.value = '';
        await loadAsk();
      } catch (err) {
        toast(err.message);
      } finally {
        const again = el('pl-ask-send');
        if (again) again.disabled = false;
      }
    });
  }
  loadAsk();
}

async function loadAsk() {
  if (!pl.ask || !el('pl-ask-jobs')) return;
  let r;
  try {
    r = await api('/api/music/ask');
  } catch (err) {
    const state = el('pl-ask-state');
    if (state) state.textContent = err.message;
    return;
  }
  if (!pl.ask || !el('pl-ask-jobs')) return;
  const state = el('pl-ask-state');
  if (state) {
    state.textContent = !r.askEnabled
      ? '문답 기능이 꺼져 있습니다. AGENT_TOKEN 등록이 필요합니다.'
      : r.agentOnline
        ? '브릿지 연결됨 — 질문하면 곧 답이 달립니다.'
        : '브릿지 오프라인 — 질문은 남아 있고, 브릿지가 켜지면 답합니다.';
  }
  el('pl-ask-jobs').innerHTML = (r.jobs || [])
    .map(
      (j) => `
      <article class="pl-ask-job">
        <p class="pl-ask-q"><strong>${esc(j.question)}</strong>
          <span class="pl-ask-pill">${esc(ASK_STATUS[j.status] || j.status)}</span></p>
        ${j.answer ? `<p class="pl-ask-a">${esc(j.answer)}</p>` : ''}
        ${j.error ? `<p class="pl-ask-a pl-ask-err">${esc(j.error)}</p>` : ''}
      </article>`
    )
    .join('');
  const waiting = (r.jobs || []).some((j) => j.status === 'pending' || j.status === 'claimed');
  if (askTimer) clearTimeout(askTimer);
  askTimer = waiting ? setTimeout(loadAsk, 3000) : null;
}

// ──────────────────────────────────────────────────────────────
// 찾기 · 출처 거르기
// ──────────────────────────────────────────────────────────────

function paintBar() {
  const bar = el('pl-bar');
  if (!bar) return;
  bar.innerHTML = `
    <label class="pl-search">
      <span class="pl-search-ico" aria-hidden="true">${ico('search')}</span>
      <input id="pl-q" type="search" placeholder="곡 · 가수 · 메모에서 찾기" aria-label="곡 검색" value="${esc(pl.q)}">
    </label>
    <label class="pl-filter">정렬
      <select id="pl-sort" class="pl-select" aria-label="정렬" title="고정한 곡을 먼저 표시합니다">
        <option value="views">조회수순 (듣기 횟수)</option>
        <option value="viewed">최근 조회순</option>
        <option value="newest">등록순 (최신 먼저)</option>
        <option value="oldest">등록순 (오래된 먼저)</option>
        <option value="updated">최근 수정순</option>
      </select>
    </label>
    <div class="pl-date-filters" role="group" aria-label="날짜로 검색">
      <label class="pl-filter">날짜 기준
        <select id="pl-date-field" class="pl-select" aria-label="날짜 기준"><option value="updated">수정일</option><option value="created">등록일</option></select>
      </label>
      <label class="pl-filter">시작일<input id="pl-from" type="date" value="${esc(pl.from)}"></label>
      <label class="pl-filter">종료일<input id="pl-to" type="date" value="${esc(pl.to)}"></label>
      <button class="pl-link" type="button" id="pl-date-reset">날짜 초기화</button>
      <span class="pl-filter-note">한국 시간 · 고정곡 우선</span>
    </div>
    <div class="pl-sources" id="pl-sources" role="group" aria-label="출처로 거르기"></div>`;
  el('pl-sort').value = pl.sort;
  el('pl-date-field').value = pl.dateField;
  for (const [id, key] of [['pl-sort', 'sort'], ['pl-date-field', 'dateField'], ['pl-from', 'from'], ['pl-to', 'to']]) {
    el(id).addEventListener('change', event => {
      pl[key] = event.target.value;
      clearTimeout(searchTimer);
      if (pl.from && pl.to && pl.from > pl.to) {
        ++loadVersion;
        return toast('시작일은 종료일보다 늦을 수 없습니다.');
      }
      load();
    });
  }
  el('pl-date-reset').addEventListener('click', () => {
    pl.from = pl.to = '';
    el('pl-from').value = el('pl-to').value = '';
    clearTimeout(searchTimer);
    load();
  });
  el('pl-q').addEventListener('input', (e) => {
    pl.q = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(load, 220);
  });
}

/** 출처 칩의 숫자는 지금 보이는 목록(가수·검색으로 거른 뒤)을 센다. */
function paintSources() {
  const box = el('pl-sources');
  if (!box) return;
  const n = { youtube: 0, flo: 0, manual: 0 };
  for (const t of pl.tracks) n[sourceOf(t)]++;
  const chip = (key, label, icon, count) => `<button class="pl-chip pl-chip-src${pl.source === key ? ' is-on' : ''}"
      type="button" data-source="${key}" aria-pressed="${pl.source === key}">${icon}<span class="pl-chip-name">${label}</span><span class="pl-count">${count}</span></button>`;
  box.innerHTML =
    chip('', '모든 출처', '', pl.tracks.length) +
    Object.entries(SOURCES).map(([k, s]) => chip(k, s.label, sourceBadge(k), n[k])).join('');
  box.querySelectorAll('[data-source]').forEach((b) =>
    b.addEventListener('click', () => {
      pl.source = pl.source === b.dataset.source ? '' : b.dataset.source;
      paintSources();
      paintList();
    })
  );
}

// ──────────────────────────────────────────────────────────────
// 목록
// ──────────────────────────────────────────────────────────────

function paintList() {
  const list = el('pl-list');
  if (!list) return;
  const shown = pl.source ? pl.tracks.filter((t) => sourceOf(t) === pl.source) : pl.tracks;
  if (!shown.length) {
    const filtered = pl.q || pl.from || pl.to;
    const why = filtered ? '검색 조건에 맞는 곡이 없습니다.' : pl.source ? `${SOURCES[pl.source].label}에서 온 곡이 없습니다.` : '아직 담아 둔 곡이 없습니다.';
    const hint = filtered || pl.source ? '검색어·날짜·출처를 바꿔보세요.' : '위의 곡 담기나 유튜브에서 가져오기로 시작하세요.';
    list.innerHTML = `<div class="empty"><div class="empty-icon">${ico('playlists')}</div>
      <strong>${why}</strong><p>${hint}</p></div>`;
    return;
  }

  list.innerHTML = `<ol class="pl-tracks">${shown
    .map((t, i) => {
      const link = listeningLink(t);
      return pl.editing === t.id
        ? `<li class="pl-track is-editing"><form class="pl-edit" data-edit="${t.id}">
            <select class="pl-select" name="artistId" aria-label="가수">${artistOptions(t.artistId)}</select>
            <input class="pl-title" name="title" type="text" maxlength="150" value="${esc(t.title)}" required aria-label="곡 이름">
            <input class="pl-url" name="url" type="text" maxlength="600" value="${esc(t.url)}" placeholder="들을 주소" aria-label="들을 주소">
            <input class="pl-memo" name="memo" type="text" maxlength="200" value="${esc(t.memo)}" placeholder="메모" aria-label="메모">
            <span class="pl-edit-acts">
              <button class="btn-primary" type="submit">저장</button>
              <button class="btn-secondary" type="button" data-cancel="${t.id}">취소</button>
            </span>
          </form></li>`
        : `<li class="pl-track${t.starred ? ' is-star' : ''}">
            <span class="pl-no">${i + 1}</span>
            ${sourceBadge(sourceOf(t))}
            <span class="pl-track-body">
              <span class="pl-track-title">${esc(t.title)}</span>
              <span class="pl-track-sub">${esc(t.artistName || '')}${t.memo ? ` · ${esc(t.memo)}` : ''}</span>
              <span class="pl-track-dates">등록 <time datetime="${esc(t.createdAt || '')}">${esc(musicTimestamp(t.createdAt))}</time>
                · 수정 <time datetime="${esc(t.updatedAt || '')}">${esc(musicTimestamp(t.updatedAt))}</time></span>
            </span>
            <span class="pl-play-count" title="이 목록에서 듣기를 누른 횟수">${Number(t.playCount) || 0}회</span>
            ${link
              ? `<a class="pl-play"${link.search ? '' : ` data-play="${t.id}"`} href="${esc(link.url)}" target="_blank" rel="noopener noreferrer" title="${link.search ? 'FLO에서 가수와 곡명으로 검색' : '들으러 가기'}">${ico('pop')} ${link.search ? '찾기' : '듣기'}</a>`
              : '<span class="pl-play is-none" aria-hidden="true"></span>'}
            <span class="pl-track-acts">
              <button class="pl-mini${t.starred ? ' is-on' : ''}" type="button" data-star="${t.id}"
                      title="${t.starred ? '위 고정 풀기' : '위에 고정'}" aria-label="위에 고정">${ico('star')}</button>
              <button class="pl-mini" type="button" data-edit-open="${t.id}" title="고치기" aria-label="고치기">${ico('pen')}</button>
              <button class="pl-mini" type="button" data-del="${t.id}" title="지우기" aria-label="지우기">${ico('trash')}</button>
            </span>
          </li>`;
    })
    .join('')}</ol>`;

  list.querySelectorAll('[data-play]').forEach((a) =>
    a.addEventListener('click', async () => {
      const t = pl.tracks.find((x) => x.id === Number(a.dataset.play));
      if (!t) return;
      try {
        await api(`/api/music/tracks/${t.id}/play`, { method: 'POST' });
        // Keep the selected ordering and filters after recording a view.
        await load();
      } catch (e) {
        toast(`재생 횟수를 기록하지 못했습니다: ${e.message}`);
      }
    })
  );

  list.querySelectorAll('[data-star]').forEach((b) =>
    b.addEventListener('click', async () => {
      const t = pl.tracks.find((x) => x.id === Number(b.dataset.star));
      try {
        await api(`/api/music/tracks/${t.id}`, { method: 'PATCH', body: { starred: !t.starred } });
        load();
      } catch (e) {
        toast(e.message);
      }
    })
  );
  list.querySelectorAll('[data-edit-open]').forEach((b) =>
    b.addEventListener('click', () => {
      pl.editing = Number(b.dataset.editOpen);
      paintList();
    })
  );
  list.querySelectorAll('[data-cancel]').forEach((b) =>
    b.addEventListener('click', () => {
      pl.editing = null;
      paintList();
    })
  );
  list.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      const t = pl.tracks.find((x) => x.id === Number(b.dataset.del));
      if (!confirm(`'${t.title}' 을(를) 지울까요?`)) return;
      try {
        await api(`/api/music/tracks/${t.id}`, { method: 'DELETE' });
        load();
      } catch (e) {
        toast(e.message);
      }
    })
  );
  list.querySelectorAll('[data-edit]').forEach((form) =>
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      try {
        await api(`/api/music/tracks/${form.dataset.edit}`, {
          method: 'PATCH',
          body: {
            artistId: f.get('artistId'),
            title: f.get('title'),
            url: f.get('url'),
            memo: f.get('memo'),
          },
        });
        pl.editing = null;
        load();
      } catch (err) {
        toast(err.message);
      }
    })
  );
}
