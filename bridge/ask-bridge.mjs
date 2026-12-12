// Play Lists 문답 브릿지 — 타임라인 질문 브릿지와 같은 얼개다.
//
// 흐름:
//   1) 사이트에 claim 을 보내 질문을 하나 가져온다 (없으면 잠깐 쉰다)
//   2) Codex 에게 질문과 조회 API 목록을 주고, 필요한 조회 경로를 받아온다
//   3) 브릿지가 직접 API 를 조회해(토큰은 브릿지만 안다) 결과를 Codex 에게 준다
//   4) Codex 의 최종 답을 complete 로 돌려준다
//
// Codex 에게 셸이나 네트워크를 주지 않는 것이 핵심이다. 조회는 브릿지가
// 허용 목록 안의 GET 경로(음악 조회 하나)만 실행하므로, 질문 문구가
// 명령으로 새지 않고 토큰도 Codex 에게 닿지 않는다.
//
// 설정 (둘 중 하나):
//   환경 변수  JAPIS_SITE, JAPIS_AGENT_TOKEN
//   파일       .runtime/agent.json  { "site": "...", "token": "..." }  (0600 권장)
//
// 실행: sh bridge/start-ask.sh   (또는 node bridge/ask-bridge.mjs)

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME_DIR = join(ROOT, ".runtime");
const HEALTH_PORT = 1457;
const POLL_MS = 5000;
const MAX_ROUNDS = 3;
const MAX_REQUESTS_PER_ROUND = 12;
const MAX_RESPONSE_CHARS = 120000;
const MAX_DATA_CHARS = 240000;
const CODEX_TIMEOUT_MS = 5 * 60 * 1000;

// 브릿지가 대신 조회해 줄 수 있는 경로. 음악 조회 전용이다.
const ALLOWED_PATH = /^\/api\/agent\/music(\?[A-Za-z0-9_=&%+.,~-]*)?$/;

function loadConfig() {
  let site = process.env.JAPIS_SITE || "";
  let token = process.env.JAPIS_AGENT_TOKEN || "";
  if (!site || !token) {
    try {
      const file = JSON.parse(readFileSync(join(RUNTIME_DIR, "agent.json"), "utf8"));
      site = site || file.site || "";
      token = token || file.token || "";
    } catch {
      // 파일이 없으면 환경 변수만으로 간다.
    }
  }
  return {
    site: (site || "https://japis.wepiclab.workers.dev").replace(/\/+$/, ""),
    token: token.trim(),
  };
}

const config = loadConfig();
const state = { busy: false, lastClaimAt: null, lastError: "", answered: 0 };

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(`${config.site}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${config.token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const error = new Error((parsed && parsed.error) || `${response.status} ${response.statusText}`);
    error.status = response.status;
    throw error;
  }
  return parsed;
}

// ---------------------------------------------------------------- Codex 실행

function codexBin() {
  if (process.env.JADEN_CODEX_BIN) return process.env.JADEN_CODEX_BIN;
  const local = join(homedir(), ".local", "codex", "bin", "codex");
  return existsSync(local) ? local : "codex";
}

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    requests: { type: "array", items: { type: "string" } },
    answer: { type: "string" },
  },
  required: ["requests", "answer"],
  additionalProperties: false,
};

function runCodex(prompt) {
  mkdirSync(RUNTIME_DIR, { recursive: true });
  const schemaPath = join(RUNTIME_DIR, "ask-schema.json");
  const outPath = join(RUNTIME_DIR, "ask-last-message.json");
  writeFileSync(schemaPath, JSON.stringify(OUTPUT_SCHEMA));

  const args = [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "-s",
    "read-only",
    "--output-schema",
    schemaPath,
    "-o",
    outPath,
  ];
  if (process.env.ASK_MODEL) args.push("-m", process.env.ASK_MODEL);
  args.push("-");

  return new Promise((resolve, reject) => {
    const child = spawn(codexBin(), args, { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Codex 응답이 5분을 넘겨 중단했습니다."));
    }, CODEX_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Codex 실행 실패 (종료 코드 ${code}): ${stderr.trim().slice(-500)}`));
        return;
      }
      try {
        resolve(JSON.parse(readFileSync(outPath, "utf8")));
      } catch {
        const match = /\{[\s\S]*\}/.exec(stdout);
        if (match) {
          try {
            resolve(JSON.parse(match[0]));
            return;
          } catch {
            // 아래 오류로 떨어진다.
          }
        }
        reject(new Error("Codex 응답을 JSON 으로 읽지 못했습니다."));
      }
    });
    child.stdin.end(prompt);
  });
}

// ---------------------------------------------------------------- 프롬프트

function todayKst() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).format(new Date());
}

function buildPrompt(question, fetched, { forceAnswer = false } = {}) {
  const dataBlock = fetched.length
    ? fetched.map((item) => `### GET ${item.path}\n${item.body}`).join("\n\n")
    : "(아직 조회한 데이터 없음)";

  return `당신은 개인 음악 목록(Play Lists) 질의응답 도우미입니다.
오늘은 ${todayKst()} (Asia/Seoul) 입니다. 기록의 시각은 UTC ISO 문자열이니 한국 시간으로 바꿔 말하세요.

사용자 질문:
${question}

조회할 수 있는 API (GET 경로만 requests 에 적으면 시스템이 조회해 결과를 줍니다):
- /api/agent/music — 가수 목록(artists: id, name, count=곡 수), 곡 목록(tracks), 전체 곡 수(total)
  곡 필드: title(곡명), artistName(가수), source(youtube/flo/manual), hasUrl(링크 있음), memo, starred(즐겨찾기), playCount(재생 횟수), lastPlayedAt(마지막 재생 날짜), createdAt(담은 날짜)
  매개변수:
  · q=검색어 — 곡명·메모·가수 이름 검색
  · artist=<가수 id> — 그 가수의 곡만
  · sort=views(재생 많은 순, 기본) | viewed(최근 재생 순) | newest(최근 담은 순) | oldest(오래전 담은 순) | updated(최근 고친 순)
  · dateField=created|updated 와 from=YYYY-MM-DD, to=YYYY-MM-DD — 날짜 범위 (한국 날짜 기준)
  곡 목록은 한 번에 최대 500곡까지 옵니다. total 이 받은 곡 수보다 많으면
  dateField=created 와 from/to 로 기간을 나눠 빠짐없이 조회한 뒤 세세요.
  개수를 묻는 질문은 일부만 보고 답하면 틀립니다.

이미 조회한 데이터:
${dataBlock}

규칙:
- 답은 반드시 조회한 기록을 근거로 하세요. 기록에 없으면 없다고 말하고 추측하지 마세요.
- 개수를 셀 때는 빠짐없이 조회했는지 확인하세요. 한 번에 최대 ${MAX_REQUESTS_PER_ROUND}개 경로까지 요청할 수 있습니다.
- 아직 데이터가 부족하면 requests 에 조회 경로를 적고 answer 는 빈 문자열로 두세요.
- 답할 수 있으면 answer 에 한국어 답변을 적고 requests 는 빈 배열로 두세요. 곡명·가수·날짜·횟수를 구체적으로 적고, 간결하게 보통 3~8문장.
${forceAnswer ? "- 지금 가진 데이터만으로 답하세요. requests 는 비워 두세요." : ""}`;
}

/** 곡 목록을 답에 필요한 만큼만 줄인다(주소는 출처와 유무만 남긴다). */
function shrink(body) {
  if (!body || !Array.isArray(body.tracks)) return body;
  return {
    total: body.total,
    artists: body.artists,
    tracks: body.tracks.map((t) => {
      let source = "manual";
      try {
        const host = new URL(t.url).hostname;
        if (host.includes("youtube") || host.includes("youtu.be")) source = "youtube";
        else if (host.includes("music-flo")) source = "flo";
      } catch {
        if (String(t.memo || "").startsWith("FLO")) source = "flo";
      }
      const track = {
        title: t.title,
        artistName: t.artistName,
        source,
        hasUrl: Boolean(t.url),
        starred: t.starred,
        playCount: t.playCount,
        createdAt: String(t.createdAt || "").slice(0, 10),
      };
      if (t.memo) track.memo = t.memo;
      if (t.lastPlayedAt) track.lastPlayedAt = String(t.lastPlayedAt).slice(0, 10);
      return track;
    }),
  };
}

async function fetchRequests(paths, fetched) {
  const seen = new Set(fetched.map((item) => item.path));
  let totalChars = fetched.reduce((sum, item) => sum + item.body.length, 0);
  for (const rawPath of paths.slice(0, MAX_REQUESTS_PER_ROUND)) {
    const path = String(rawPath || "").trim();
    if (!ALLOWED_PATH.test(path) || seen.has(path)) continue;
    seen.add(path);
    try {
      const body = shrink(await api(path));
      let text = JSON.stringify(body);
      if (text.length > MAX_RESPONSE_CHARS) text = `${text.slice(0, MAX_RESPONSE_CHARS)}…(잘림)`;
      if (totalChars + text.length > MAX_DATA_CHARS) {
        fetched.push({ path, body: "(데이터가 너무 많아 생략)" });
        continue;
      }
      totalChars += text.length;
      fetched.push({ path, body: text });
    } catch (error) {
      fetched.push({ path, body: `조회 실패: ${error.message}` });
    }
  }
}

async function answerQuestion(question) {
  const fetched = [];
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const forceAnswer = round === MAX_ROUNDS - 1;
    const result = await runCodex(buildPrompt(question, fetched, { forceAnswer }));
    const answer = String(result.answer || "").trim();
    if (answer) return answer;
    const requests = Array.isArray(result.requests) ? result.requests : [];
    if (!requests.length) {
      if (forceAnswer) throw new Error("답을 만들지 못했습니다.");
      continue;
    }
    await fetchRequests(requests, fetched);
  }
  throw new Error("답을 만들지 못했습니다.");
}

// ---------------------------------------------------------------- 메인 루프

async function processOne() {
  const { job } = await api("/api/agent/music/claim", { method: "POST", body: {} });
  state.lastClaimAt = new Date().toISOString();
  if (!job) return false;

  state.busy = true;
  log(`질문 처리 시작: ${job.question}`);
  try {
    const answer = await answerQuestion(job.question);
    await api("/api/agent/music/complete", {
      method: "POST",
      body: { id: job.id, answer, model: process.env.ASK_MODEL || "codex" },
    });
    state.answered += 1;
    log(`답변 완료 (${answer.length}자)`);
  } catch (error) {
    log(`답변 실패: ${error.message}`);
    try {
      await api("/api/agent/music/complete", {
        method: "POST",
        body: { id: job.id, error: error.message },
      });
    } catch (completeError) {
      log(`실패 기록도 못 했습니다: ${completeError.message}`);
    }
  } finally {
    state.busy = false;
  }
  return true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (!config.token) {
    console.error(
      "에이전트 토큰이 없습니다. JAPIS_AGENT_TOKEN 환경 변수나 .runtime/agent.json 을 설정해주세요."
    );
    process.exit(1);
  }
  log(`Play Lists 문답 브릿지 시작 — 사이트 ${config.site}`);

  createServer((request, response) => {
    if (request.url === "/health") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          service: "japis-music-ask-bridge",
          configured: Boolean(config.token),
          busy: state.busy,
          answered: state.answered,
          lastClaimAt: state.lastClaimAt,
          lastError: state.lastError,
        })
      );
      return;
    }
    response.writeHead(404).end();
  }).listen(HEALTH_PORT, "127.0.0.1");

  for (;;) {
    try {
      const didWork = await processOne();
      state.lastError = "";
      if (!didWork) await sleep(POLL_MS);
    } catch (error) {
      state.lastError = error.message;
      const wait = error.status === 401 || error.status === 503 ? 60000 : 15000;
      log(`claim 실패: ${error.message} (${wait / 1000}초 뒤 재시도)`);
      await sleep(wait);
    }
  }
}

main();
