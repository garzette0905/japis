import test from 'node:test';
import assert from 'node:assert/strict';

import { datasetOf, readCsv, slimCsv, parseSamsungHealth } from '../web/public/shealth-parse.js';
import { parseSamsungHealthExport } from '../web/public/shealth-extra.js';

// ── 삼성헬스 내보내기: 옛 폴더(com.samsung.….csv)와 새 zip(Sleep/Sleep.csv) ──
// 같은 기록이 두 생김새로 와도 하루 값이 같아야 한다. 아니면 어느 쪽으로 넣었느냐에 따라
// 같은 날의 수면시간이 달라진다. 아래 두 표는 실제 내보내기 한 줄씩을 줄여 옮긴 것이다.

const OLD_SLEEP = [
  'com.samsung.shealth.sleep,6315012,1',
  'create_time,datauuid,com.samsung.health.sleep.start_time,com.samsung.health.sleep.end_time,com.samsung.health.sleep.time_offset,sleep_score,efficiency,update_time,',
  '2026-11-28 21:07:59.392,a1,2026-11-28 16:09:00.000,2026-11-28 21:01:00.000,UTC+0900,64,96.0,2026-11-28 21:08:06.736,',
].join('\n');
const NEW_SLEEP = [
  '﻿create_time,datauuid,start_time,end_time,time_offset,sleep_score,efficiency,update_time',
  '2026-11-29 06:07,a1,2026-11-29 01:09,2026-11-29 06:01,32400000,64,96.0,2026-11-29 06:08',
].join('\n');

test('새 내보내기의 표 이름과 옛 이름이 같은 표로 읽힌다', () => {
  assert.deepEqual(datasetOf('com.samsung.shealth.sleep.20261129065967.csv'), { dataset: 'com.samsung.shealth.sleep', stamp: '20261129065967' });
  const d = datasetOf('Sleep.csv', Date.UTC(2026, 11, 4, 23, 12, 0));
  assert.deepEqual(d, { dataset: 'com.samsung.shealth.sleep', stamp: '20261204231200' });
  assert.equal(datasetOf('Heart Rate.csv', 0).dataset, 'com.samsung.shealth.tracker.heart_rate');
  assert.equal(datasetOf('Samsung_Health_User.csv', 0), null);      // 계정 정보는 읽지 않는다
  assert.equal(datasetOf('constructor.csv', 0), null);
});

test('새 내보내기의 그곳 시각·밀리초 시차를 옛 생김새(UTC·UTC+0900)로 맞춘다', () => {
  const t = readCsv(NEW_SLEEP);
  const r = t.rows[0];
  assert.equal(r[t.col('start_time')], '2026-11-28 16:09:00.000');
  assert.equal(r[t.col('end_time')], '2026-11-28 21:01:00.000');
  assert.equal(r[t.col('time_offset')], 'UTC+0900');
});

test('같은 잠은 옛 표로 읽어도 새 표로 읽어도 같은 날·같은 값이다', () => {
  const a = parseSamsungHealth({ 'com.samsung.shealth.sleep': OLD_SLEEP });
  const b = parseSamsungHealth({ 'com.samsung.shealth.sleep': NEW_SLEEP });
  assert.deepEqual(b, a);
  assert.deepEqual(a.find((x) => x[1] === 'sleep_h'), ['2026-11-29', 'sleep_h', 4.87]);
});

test('긴 칸은 흘려 읽으며 버리고, 세부 측정을 품은 표만 그대로 둔다', async () => {
  const long = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ start_time: i, count: i })));
  const csv = `a,b,c\n1,"${long.replace(/"/g, '""')}",3\n`;
  const chunks = async function* () { yield csv.slice(0, 50); yield csv.slice(50); };
  const slim = readCsv(await slimCsv(chunks()));
  assert.deepEqual(slim.rows, [['1', '', '3']]);
  const kept = readCsv(await slimCsv(chunks(), true));
  assert.equal(kept.rows[0][1], long);
});

test('칸 안에 담긴 세부 심박 JSON 을 첨부 파일 없이 시간별 값으로 접는다', async () => {
  const bins = JSON.stringify([
    { heart_rate: 60, heart_rate_min: 55, heart_rate_max: 65, start_time: Date.UTC(2026, 10, 28, 21, 0), end_time: Date.UTC(2026, 10, 28, 21, 1) },
    { heart_rate: 70, heart_rate_min: 66, heart_rate_max: 75, start_time: Date.UTC(2026, 10, 28, 21, 1), end_time: Date.UTC(2026, 10, 28, 21, 2) },
  ]);
  const hr = `datauuid,start_time,end_time,time_offset,heart_rate,binning_data,update_time\nh1,2026-11-29 06:00,2026-11-29 06:59,32400000,65.0,"${bins.replace(/"/g, '""')}",2026-11-29 09:35\n`;
  const out = await parseSamsungHealthExport({ 'com.samsung.shealth.tracker.heart_rate': hr }, async () => { throw new Error('첨부를 찾으면 안 된다'); });
  assert.deepEqual(out.warnings, []);
  assert.deepEqual(out.hourly, [['2026-11-29', 'hr_detail', 6, 65, 55, 75, 120000]]);
});

test('총 소모 칼로리 · 휴식 대사 · 낮잠을 하루 값으로 만든다', async () => {
  const cal = 'datauuid,day_time,rest_calorie,active_calorie,tef_calorie,update_time\nc1,2026-12-04 00:00,1500.4,300.2,150.1,2026-12-05 01:15\n';
  const nap = 'datauuid,start_time,end_time,time_offset,update_time\nn1,2026-11-19 06:24,2026-11-19 06:58,32400000,2026-11-19 06:58\n';
  const { rows } = await parseSamsungHealthExport({
    'com.samsung.shealth.calories_burned.details': cal,
    'com.samsung.shealth.vitality.nap_data': nap,
  });
  const get = (code) => rows.find((r) => r[1] === code);
  assert.deepEqual(get('rest_kcal'), ['2026-12-04', 'rest_kcal', 1500.4]);
  assert.deepEqual(get('burn_kcal'), ['2026-12-04', 'burn_kcal', 1950.7]);
  assert.deepEqual(get('nap_min'), ['2026-11-19', 'nap_min', 34]);
});
