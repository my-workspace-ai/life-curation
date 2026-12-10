import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseParking, otherParkingLabel, otherParkingLine, twoHourWon, CHEAPER_WALK_M, type ParkingFee, type ParkingLot } from '../parking.ts';

const fee = (o: Partial<ParkingFee> = {}): ParkingFee => ({ free: false, basic_minutes: null, basic_won: null, extra_minutes: null, extra_won: null, day_won: null, ...o });
const lot = (o: Partial<ParkingLot> = {}): ParkingLot => ({
  name: '서교 공영주차장', address: null, lat: 37.55, lng: 126.92, distance_m: 120, kind: 'public',
  fee: fee({ basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500 }), kakao_map_url: 'https://map.kakao.com/link/map/1', ...o,
});
// 2시간: 1,000 + 9 × 500 = 5,500원
const near = lot({ name: '가까운 주차장', distance_m: 100 });
const cheap = (distance_m: number | null, basic_won = 1000, extra_won = 200) =>
  lot({ name: '싼 주차장', distance_m, fee: fee({ basic_minutes: 30, basic_won, extra_minutes: 10, extra_won }) }); // 2시간 2,800원

test('2시간 요금: 기본·추가·하루 최대·무료·모름', () => {
  assert.equal(twoHourWon(fee({ basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500 })), 5500);
  assert.equal(twoHourWon(fee({ basic_minutes: 30, basic_won: 1000, extra_minutes: 10, extra_won: 500, day_won: 4000 })), 4000);
  assert.equal(twoHourWon(fee({ basic_minutes: 120, basic_won: 3000 })), 3000);
  assert.equal(twoHourWon(fee({ free: true })), 0);
  assert.equal(twoHourWon(fee({ basic_minutes: 30, basic_won: 1000 })), null);
  assert.equal(twoHourWon(null), null);
});

test('한 곳 고르기: 답이 없으면 null, 더 싼 곳이 없으면 가까운 곳만', () => {
  assert.equal(chooseParking(undefined), null);
  assert.equal(chooseParking({ best: null, cheaper: null }), null);
  assert.deepEqual(chooseParking({ best: near, cheaper: null }), { main: near, other: null, otherIs: null });
});

test('한 곳 고르기: 걸어서 5분(400m) 안이고 1,000원 이상 싸면 더 싼 곳을 먼저', () => {
  const c = cheap(CHEAPER_WALK_M);
  assert.deepEqual(chooseParking({ best: near, cheaper: c }), { main: c, other: near, otherIs: 'closer' });
});

test('한 곳 고르기: 400m를 넘으면 가까운 곳을 먼저', () => {
  const c = cheap(CHEAPER_WALK_M + 1);
  assert.deepEqual(chooseParking({ best: near, cheaper: c }), { main: near, other: c, otherIs: 'cheaper' });
});

test('한 곳 고르기: 가깝더라도 차이가 1,000원보다 적으면 가까운 곳을 먼저', () => {
  // 2시간 1,000 + 9 × 450 = 5,050원, 차이 450원
  const c = cheap(300, 1000, 450);
  assert.equal(chooseParking({ best: near, cheaper: c })?.main, near);
});

test('한 곳 고르기: 더 싼 곳이 더 멀지 않으면 차이가 적어도 그곳을 먼저', () => {
  const c = cheap(90, 1000, 450);
  assert.equal(chooseParking({ best: near, cheaper: c })?.main, c);
  const same = cheap(100, 1000, 450);
  assert.equal(chooseParking({ best: near, cheaper: same })?.main, same);
});

test('한 곳 고르기: 더 싼 곳의 거리나 요금을 모르면 가까운 곳을 먼저', () => {
  assert.equal(chooseParking({ best: near, cheaper: cheap(null) })?.main, near);
  const unknownFee = lot({ name: '싼 주차장', distance_m: 200, fee: null });
  assert.equal(chooseParking({ best: near, cheaper: unknownFee })?.main, near);
});

test('다른 주차장 링크와 펼친 줄', () => {
  assert.equal(otherParkingLabel('cheaper', false), '더 싼 주차장 보기');
  assert.equal(otherParkingLabel('closer', false), '더 가까운 주차장 보기');
  assert.equal(otherParkingLabel('closer', true), '다른 주차장 접기');
  assert.equal(otherParkingLine(cheap(600), 'cheaper'), '근처 싼 주차장이 더 싸요 (기본 30분 1,000원, 10분당 200원)');
  assert.equal(otherParkingLine(near, 'closer'), '더 가까운 곳 · 가까운 주차장 100m · 공영 · 기본 30분 1,000원, 10분당 500원');
});
