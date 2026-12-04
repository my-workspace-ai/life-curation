import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cheaperLine,
  createParkingCache,
  feeSummary,
  parkingAccessibilityLabel,
  parkingKey,
  parkingLine,
  parkingTargets,
  parkingUnsupported,
  inParkingArea,
  wantsParking,
  parseParkingBody,
  PARKING_POINTS_MAX,
  type ParkingFee,
  type ParkingLot,
} from '../parking.ts';
import { createPlacesClient } from '../placesClient.ts';

const fee = (o: Partial<ParkingFee> = {}): ParkingFee => ({ free: false, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null, ...o });
const lot = (o: Partial<ParkingLot> = {}): ParkingLot => ({
  name: '서교 공영주차장', address: '서울 마포구 1', lat: 37.55, lng: 126.92, distance_m: 120, kind: 'public',
  fee: fee({ basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500 }), kakao_map_url: 'https://map.kakao.com/link/map/1', ...o,
});
const stop = (lat: number, lng: number, leg: number | null) => ({ lat, lng, leg_distance_m: leg });

test('요금 요약: 기본·추가·하루 최대', () => {
  assert.equal(feeSummary(fee({ basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500 })), '기본 30분 1,000원, 10분당 500원');
  assert.equal(feeSummary(fee({ basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500, day_won: 15000 })), '기본 30분 1,000원, 10분당 500원 · 하루 15,000원');
  assert.equal(feeSummary(fee({ free: true })), '무료');
  assert.equal(feeSummary(fee({ free: true, day_won: 5000 })), '무료');
  assert.equal(feeSummary(fee({ day_won: 20000 })), '하루 20,000원');
  assert.equal(feeSummary(fee({ basic_minutes: 60, basic_won: 0 })), '기본 60분 무료');
  assert.equal(feeSummary(fee({ extra_minutes: 10, extra_won: 300 })), '10분당 300원');
});

test('요금 요약: 모르면 "요금 정보 없음"', () => {
  assert.equal(feeSummary(null), '요금 정보 없음');
  assert.equal(feeSummary(fee()), '요금 정보 없음');
  // 시간이나 금액 한쪽만 있으면 쓰지 않는다
  assert.equal(feeSummary(fee({ basic_minutes: 30 })), '요금 정보 없음');
  assert.equal(feeSummary(fee({ basic_won: -1, basic_minutes: 30 })), '요금 정보 없음');
});

test('주차 줄: 이름 거리 · 공영 · 요금', () => {
  assert.equal(parkingLine(lot()), '주차 · 서교 공영주차장 120m · 공영 · 기본 30분 1,000원, 10분당 500원');
  assert.equal(parkingLine(lot({ kind: 'private', fee: null, distance_m: 1234 })), '주차 · 서교 공영주차장 1.2km · 요금 정보 없음');
  assert.equal(parkingLine(lot({ kind: null, distance_m: -3 })), '주차 · 서교 공영주차장 · 기본 30분 1,000원, 10분당 500원');
});

test('더 싼 곳 줄: 받침에 맞춰 이/가', () => {
  assert.equal(cheaperLine(lot({ name: '망원 공영주차장', fee: fee({ basic_minutes: 60, basic_won: 1200 }) })), '근처 망원 공영주차장이 더 싸요 (기본 60분 1,200원)');
  assert.equal(cheaperLine(lot({ name: '하나파킹', fee: fee({ free: true }) })), '근처 하나파킹이 더 싸요 (무료)');
  assert.equal(cheaperLine(lot({ name: '서교 주차타워', fee: fee({ day_won: 9000 }) })), '근처 서교 주차타워가 더 싸요 (하루 9,000원)');
  assert.equal(cheaperLine(lot({ name: 'P2', fee: fee({ free: true }) })), '근처 P2가 더 싸요 (무료)');
  assert.equal(cheaperLine(lot({ name: '제3', fee: fee({ free: true }) })), '근처 제3이 더 싸요 (무료)');
});

test('낭독 문구', () => {
  assert.equal(parkingAccessibilityLabel(lot()), '주차장 서교 공영주차장, 장소에서 120미터, 공영, 기본 30분 1,000원, 10분당 500원. 카카오맵에서 보기');
});

test('주차장을 붙일 장소: 자동차 코스의 첫 장소와 1km 넘는 구간 뒤', () => {
  const stops = [stop(37.5, 127, null), stop(37.501, 127, 300), stop(37.53, 127, 3200), stop(37.531, 127, 1000), stop(37.6, 127, 1001)];
  assert.deepEqual(parkingTargets(stops, 'car'), [0, 2, 4]);
  assert.deepEqual(parkingTargets(stops, 'walk'), []);
  assert.deepEqual(parkingTargets(stops, 'transit'), []);
  assert.deepEqual(parkingTargets([], 'car'), []);
});

test('주차장을 붙일 장소: 거리를 모르는 구간은 붙이지 않고, 좌표가 없으면 뺀다, 최대 4곳', () => {
  assert.deepEqual(parkingTargets([stop(37.5, 127, null), stop(37.6, 127, null)], 'car'), [0]);
  assert.deepEqual(parkingTargets([{ lat: Number.NaN, lng: 127, leg_distance_m: null }, stop(37.6, 127, 5000)], 'car'), [1]);
  const many = [stop(37.5, 127, null), ...[1, 2, 3, 4, 5].map((i) => stop(37.5 + i * 0.1, 127, 5000))];
  assert.equal(parkingTargets(many, 'car').length, PARKING_POINTS_MAX);
});

test('응답 읽기: spots 순서를 지키고 이상한 항목은 null', () => {
  const spots = parseParkingBody({
    ok: true,
    spots: [
      { best: { ...lot(), extra: 1 }, cheaper: null },
      { best: null, cheaper: null },
      { best: { name: '', lat: 1, lng: 2 }, cheaper: lot({ name: '싼 곳' }) },
      'x',
    ],
  });
  assert.equal(spots?.length, 4);
  assert.equal(spots?.[0].best?.name, '서교 공영주차장');
  assert.equal(spots?.[1].best, null);
  // best 가 없으면 cheaper 도 보이지 않는다
  assert.deepEqual(spots?.[2], { best: null, cheaper: null });
  assert.deepEqual(spots?.[3], { best: null, cheaper: null });
  assert.equal(parseParkingBody({ ok: true }), null);
});

test('응답 읽기: 요금 칸은 숫자만, kind 는 아는 값만, 카카오 링크가 없으면 이름 검색', () => {
  const [s] = parseParkingBody({
    spots: [{ best: { name: '역 앞 주차장', lat: 37.5, lng: 127, distance_m: 80, kind: 'weird', fee: { free: 'no', basic_minutes: '30', basic_won: 1000, day_won: 12000 } }, cheaper: null }],
  }) ?? [];
  assert.equal(s.best?.kind, null);
  assert.equal(s.best?.address, null);
  assert.deepEqual(s.best?.fee, fee({ basic_won: 1000, day_won: 12000 }));
  assert.equal(s.best?.kakao_map_url, `https://map.kakao.com/link/search/${encodeURIComponent('역 앞 주차장')}`);
});

test('화면 기억: 같은 좌표는 다시 부르지 않고, 실패한 좌표도 화면이 열려 있는 동안 다시 부르지 않는다', () => {
  const cache = createParkingCache();
  const a = { lat: 37.5, lng: 127 };
  const b = { lat: 37.6, lng: 127.1 };
  assert.equal(parkingKey(a), parkingKey({ lat: 37.500001, lng: 127.000001 }));
  assert.deepEqual(cache.missing([a, b, a]), [a, b]);
  cache.pending([a, b]);
  assert.deepEqual(cache.missing([a, b]), []);
  cache.put([a], [{ best: lot(), cheaper: null }]);
  cache.fail([b]);
  assert.equal(cache.get(a)?.best?.name, '서교 공영주차장');
  assert.equal(cache.get(b), null);
  assert.deepEqual(cache.missing([a, b]), []);
  const c = { lat: 37.7, lng: 127 };
  assert.deepEqual(cache.missing([a, c]), [c]);
});

test('placesClient.parking: 본문과 응답, 개수가 다르면 INVALID_RESPONSE, 서버가 모르면 BAD_REQUEST', async () => {
  const sent: unknown[] = [];
  let reply: unknown = { ok: true, spots: [{ best: lot(), cheaper: null }] };
  let status = 200;
  const client = createPlacesClient({
    supabaseUrl: 'https://proj.supabase.co',
    anonKey: 'anon',
    networkRetryDelaysMs: [],
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(reply), { status });
    },
  });
  const r = await client.parking([{ lat: 37.5, lng: 127 }], 'token');
  assert.deepEqual(sent[0], { action: 'parking', points: [{ lat: 37.5, lng: 127 }] });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.spots[0].best?.name, '서교 공영주차장');

  reply = { ok: true, spots: [] };
  const short = await client.parking([{ lat: 37.5, lng: 127 }], 'token');
  assert.equal(short.ok ? null : short.error.code, 'INVALID_RESPONSE');

  reply = { ok: false, error: { code: 'BAD_REQUEST', message: 'unknown action' } };
  status = 400;
  const old = await client.parking([{ lat: 37.5, lng: 127 }], 'token');
  assert.equal(old.ok ? null : old.error.code, 'BAD_REQUEST');
});

test('parkingTargets: 한국 범위 밖 좌표는 빼고 다음 장소를 첫 대상으로 본다 (서버가 요청 전체를 400으로 거절하지 않게)', () => {
  const stops = [
    { lat: 35.68, lng: 139.76, leg_distance_m: null }, // 도쿄
    { lat: 37.55, lng: 126.92, leg_distance_m: 1_100_000 },
    { lat: 37.56, lng: 126.93, leg_distance_m: 300 },
  ];
  assert.deepEqual(parkingTargets(stops, 'car'), [1]);
});

test('inParkingArea: 서버 범위(위도 32.9~38.7, 경도 124.5~132) 경계는 포함한다', () => {
  assert.equal(inParkingArea(32.9, 124.5), true);
  assert.equal(inParkingArea(38.7, 132), true);
  assert.equal(inParkingArea(32.89, 127), false);
  assert.equal(inParkingArea(37, 132.01), false);
  assert.equal(inParkingArea(Number.NaN, 127), false);
});

test('parkingUnsupported: NOT_DEPLOYED 와 모르는 action 의 BAD_REQUEST 만 잠시 끈다', () => {
  assert.equal(parkingUnsupported({ code: 'NOT_DEPLOYED', message: '' }), true);
  assert.equal(parkingUnsupported({ code: 'BAD_REQUEST', message: 'action은 search·add·update·nearby·course 중 하나여야 합니다' }), true);
  assert.equal(parkingUnsupported({ code: 'BAD_REQUEST', message: 'points는 좌표({ lat, lng }, 한국 범위) 1~4개여야 합니다' }), false);
  assert.equal(parkingUnsupported({ code: 'BAD_REQUEST', message: '' }), false);
  assert.equal(parkingUnsupported({ code: 'RATE_LIMITED', message: 'action' }), false);
});

test('wantsParking: 날짜가 지난 예정 코스, 다녀온 코스, 취소된 약속은 부르지 않는다', () => {
  const today = '2026-12-04';
  assert.equal(wantsParking({ status: 'planned', date: '2026-12-03' }, false, today), false);
  assert.equal(wantsParking({ status: 'planned', date: today }, false, today), true);
  assert.equal(wantsParking({ status: 'planned', date: '2026-12-10' }, false, today), true);
  assert.equal(wantsParking({ status: 'planned', date: null }, false, today), true);
  assert.equal(wantsParking({ status: 'active', date: '2026-12-03' }, false, today), true);
  assert.equal(wantsParking({ status: 'done', date: today }, false, today), false);
  assert.equal(wantsParking({ status: 'planned', date: today }, true, today), false);
});
