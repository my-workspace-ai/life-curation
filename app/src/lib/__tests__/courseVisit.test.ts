import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRegions,
  buildWatch,
  canActivate,
  courseNotificationRouteOf,
  decideGeofenceEvent,
  describeWatchStart,
  DWELL_SECONDS,
  formatUntil,
  isActiveNow,
  isWatchExpired,
  MAX_REGIONS,
  parseRegionIdentifier,
  parseWatch,
  regionIdentifier,
  VISIT_RADIUS_M,
  visitNotificationId,
  watchEndsAt,
  withoutStop,
} from '../courseVisit.ts';

const C = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222221';
const S2 = '22222222-2222-4222-8222-222222222222';
const stop = (id: string, name: string, review: unknown = null) => ({ id, place_name: name, lat: 37.5, lng: 127, review });
const T0 = '2026-12-02T03:00:00.000Z';

test('지오펜스: 후기 없는 칸만, 반경 150m, 진입·이탈 모두, 최대 20개', () => {
  const regions = buildRegions(C, [stop(S1, '국밥'), stop(S2, '카페', { rating: 5 })]);
  assert.deepEqual(regions, [
    { identifier: `course:${C}:${S1}`, latitude: 37.5, longitude: 127, radius: VISIT_RADIUS_M, notifyOnEnter: true, notifyOnExit: true },
  ]);
  const many = Array.from({ length: 25 }, (_, i) => stop(`s${i}`, `곳${i}`));
  assert.equal(buildRegions(C, many).length, MAX_REGIONS);
  assert.deepEqual(parseRegionIdentifier(regionIdentifier(C, S1)), { courseId: C, stopId: S1 });
  assert.equal(parseRegionIdentifier('other:1'), null);
  assert.equal(parseRegionIdentifier(undefined), null);
});

test('감시 상태: 후기 없는 칸 이름, 저장·읽기, 칸 빼기', () => {
  const w = buildWatch({ id: C, title: '성수 코스', stops: [stop(S1, '국밥'), stop(S2, '카페', { rating: 3 })] }, T0);
  assert.deepEqual(w, { courseId: C, courseTitle: '성수 코스', activatedAt: T0, stops: { [S1]: '국밥' } });
  assert.deepEqual(parseWatch(JSON.stringify(w)), w);
  assert.equal(parseWatch('not json'), null);
  assert.equal(parseWatch('{"courseId":1}'), null);
  assert.equal(parseWatch(null), null);
  assert.deepEqual(withoutStop(w, S1).stops, {});
  assert.deepEqual(w.stops, { [S1]: '국밥' });
});

test('12시간 만료', () => {
  assert.equal(watchEndsAt(T0)?.toISOString(), '2026-12-02T15:00:00.000Z');
  assert.equal(isWatchExpired(T0, new Date('2026-12-02T14:59:59Z')), false);
  assert.equal(isWatchExpired(T0, new Date('2026-12-02T15:00:00Z')), true);
  assert.equal(isWatchExpired(null, new Date()), true);
  assert.equal(isWatchExpired('nope', new Date()), true);
});

test('decideGeofenceEvent: 진입 → 20분 뒤 알림 예약, 이탈 → 취소, 다른 코스·후기 쓴 칸 무시, 만료·상태 없음 → 감시 끝', () => {
  const w = buildWatch({ id: C, title: '코스', stops: [stop(S1, '성수 국밥')] }, T0);
  const now = new Date('2026-12-02T05:00:00Z');
  const enter = decideGeofenceEvent(w, { kind: 'enter', identifier: regionIdentifier(C, S1) }, now);
  assert.equal(enter.kind, 'schedule');
  if (enter.kind === 'schedule') {
    assert.equal(enter.id, visitNotificationId(S1));
    assert.equal(enter.seconds, DWELL_SECONDS);
    assert.equal(enter.content.title, '혹시 성수 국밥 이용하셨나요?');
    assert.equal(enter.content.data.url, `lifecuration://course/${C}?review=${S1}`);
  }
  assert.deepEqual(decideGeofenceEvent(w, { kind: 'exit', identifier: regionIdentifier(C, S1) }, now), { kind: 'cancel', id: visitNotificationId(S1) });
  assert.deepEqual(decideGeofenceEvent(w, { kind: 'enter', identifier: regionIdentifier('other', S1) }, now), { kind: 'ignore' });
  assert.deepEqual(decideGeofenceEvent(w, { kind: 'enter', identifier: regionIdentifier(C, S2) }, now), { kind: 'ignore' });
  assert.deepEqual(decideGeofenceEvent(w, { kind: 'enter', identifier: 'garbage' }, now), { kind: 'ignore' });
  assert.deepEqual(decideGeofenceEvent(w, { kind: 'enter', identifier: regionIdentifier(C, S1) }, new Date('2026-12-02T16:00:00Z')), { kind: 'stop' });
  assert.deepEqual(decideGeofenceEvent(null, { kind: 'enter', identifier: regionIdentifier(C, S1) }, now), { kind: 'stop' });
});

test('courseNotificationRouteOf: 코스 알림만 경로로, 잘못된 id는 거른다', () => {
  assert.equal(courseNotificationRouteOf({ url: `lifecuration://course/${C}?review=${S1}` }), `/course/${C}?review=${S1}`);
  assert.equal(courseNotificationRouteOf({ url: `lifecuration://course/${C}?review=x` }), `/course/${C}`);
  assert.equal(courseNotificationRouteOf({ url: `lifecuration://course/${C}` }), `/course/${C}`);
  assert.equal(courseNotificationRouteOf({ url: 'lifecuration://course/../admin' }), null);
  assert.equal(courseNotificationRouteOf({ url: 'lifecuration://post/x' }), null);
  assert.equal(courseNotificationRouteOf(null), null);
});

test('canActivate·isActiveNow·formatUntil·describeWatchStart', () => {
  assert.equal(canActivate({ status: 'planned', date: null }, '2026-12-02'), true);
  assert.equal(canActivate({ status: 'planned', date: '2026-12-02' }, '2026-12-02'), true);
  assert.equal(canActivate({ status: 'planned', date: '2026-12-03' }, '2026-12-02'), false);
  assert.equal(canActivate({ status: 'done', date: null }, '2026-12-02'), false);
  assert.equal(isActiveNow({ status: 'active', activatedAt: T0 }, new Date('2026-12-02T10:00:00Z')), true);
  assert.equal(isActiveNow({ status: 'active', activatedAt: T0 }, new Date('2026-12-03T10:00:00Z')), false);
  assert.equal(isActiveNow({ status: 'planned', activatedAt: null }, new Date()), false);
  assert.equal(formatUntil(new Date(2026, 11, 2, 21, 5)), '오후 9:05까지');
  assert.equal(formatUntil(new Date(2026, 11, 2, 0, 30)), '오전 12:30까지');
  assert.equal(describeWatchStart({ ok: true, regions: 3 }).title, '도착하면 알려 드릴게요');
  assert.equal(describeWatchStart({ ok: false, reason: 'location_denied' }).title, '도착 알림 없이 진행해요');
});

// ---- 칸별 알림 기록
import { recordGeofenceEvent } from '../courseVisit.ts';

test('parseWatch·withoutStop: 진입·알림 기록을 보존하고 칸을 빼면 함께 지운다', () => {
  const w = buildWatch({ id: C, title: '코스', stops: [stop(S1, '국밥'), stop(S2, '카페')] }, T0);
  const entered = recordGeofenceEvent(w, { kind: 'enter', identifier: regionIdentifier(C, S1) }, new Date('2026-12-02T02:00:00Z'));
  const left = recordGeofenceEvent(entered, { kind: 'exit', identifier: regionIdentifier(C, S1) }, new Date('2026-12-02T02:30:00Z'));
  assert.equal(left.notified?.[S1], '2026-12-02T02:20:00.000Z');
  assert.deepEqual(parseWatch(JSON.stringify(left)), left);
  assert.equal(withoutStop(left, S1).notified?.[S1], undefined);
  // 감시 대상이 아닌 이벤트는 같은 객체
  assert.equal(recordGeofenceEvent(w, { kind: 'enter', identifier: 'garbage' }, new Date()), w);
  // 손상된 기록은 버린다
  assert.equal(parseWatch(JSON.stringify({ ...w, notified: { [S1]: 1 } }))?.notified, undefined);
});
