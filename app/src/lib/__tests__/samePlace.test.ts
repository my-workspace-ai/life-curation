// 같은 가게 판정과 이미 저장한 가게 안내 (samePlace.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { alreadySaved, metersBetween, surelySamePlace } from '../samePlace.ts';

const p = (place_name: string | null, lat: number | null, lng: number | null) => ({ place_name, lat, lng });

test('surelySamePlace: 이름이 같고 좌표가 가까울 때만', () => {
  assert.equal(surelySamePlace(p('로우키 성수', 37.5, 127), p('로우키성수', 37.5005, 127)), true);
  assert.equal(surelySamePlace(p('로우키 성수', 37.5, 127), p('로우키 성수', 37.502, 127)), false, '200m 떨어진 지점');
  assert.equal(surelySamePlace(p('로우키 성수', 37.5, 127), p('로우키 성수', null, null)), false, '좌표를 모르면 확실하지 않다');
  assert.equal(surelySamePlace(p('', 37.5, 127), p('!!', 37.5, 127)), false);
  assert.equal(surelySamePlace(p('로우키', 37.5, 127), p('로우키 성수', 37.5, 127)), false);
  assert.equal(metersBetween(p('a', Number.NaN, 127), p('a', 37, 127)), null);
});

test('alreadySaved: 다른 게시물의 같은 가게만, 장소마다 가장 최근 것 하나', () => {
  const posts = [
    { id: 'now', createdAt: '2026-12-04', places: [p('가', 37.5, 127), p('나', 37.6, 127)] },
    { id: 'b', createdAt: '2026-11-01', places: [p('가', 37.5, 127)] },
    { id: 'c', createdAt: '2026-10-01', places: [p('가', 37.5, 127), p('나', 35, 129)] },
  ];
  assert.deepEqual(alreadySaved([p('가', 37.5, 127), p('가', 37.5, 127), p('나', 37.6, 127)], posts, 'now').map((x) => [x.postId, x.place.place_name]), [['b', '가']]);
  assert.deepEqual(alreadySaved([], posts, 'now'), []);
});
