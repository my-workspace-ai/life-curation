// 투표 링크에 붙은 코스를 화면에 쓸 글자로 바꾼다 (DOM 없음). tests/e2e/poll-course-web.test.ts 가 확인한다
const SLOT = { lunch: '점심', sight: '볼거리', cafe: '카페', dinner: '저녁' };
const TRANSPORT = { walk: '걸어서', transit: '대중교통으로', car: '자동차로' };
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
const meters = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** 640 → "640m", 1240 → "1.2km" */
export function distanceText(m) {
  return m < 1000 ? `${Math.round(m)}m` : `${(Math.round(m / 100) / 10).toFixed(1)}km`;
}

/** "2026-12-05" → "12월 5일 (토)". 달력에 없는 날짜면 null */
export function dateText(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  return d && d.toISOString().slice(0, 10) === iso ? `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${WEEK[d.getUTCDay()]})` : null;
}

/** 24시간제 "18:30" (앱과 같다). 모양이 다르면 null */
export function timeText(v) {
  const m = /^([01][0-9]|2[0-3]):([0-5][05])$/.exec(v ?? '');
  return m ? m[0] : null;
}

/** 오늘(한국 날짜) "2026-12-05" */
export const today = (now = Date.now()) => new Date(now + 9 * 3600e3).toISOString().slice(0, 10);

/**
 * 정한 약속의 첫 화면 값. 정하지 않았거나 정한 후보가 빠졌으면 null.
 * day: today | tomorrow | past | null. 예전 서버에는 plan_date 와 decided_title 이 없다
 */
export function planView(poll, on) {
  const place = poll.closed === true && Array.isArray(poll.options) ? poll.options.find((o) => o.position === poll.decided) : null;
  if (!place) return null;
  const iso = 'plan_date' in poll ? poll.plan_date : poll.course?.date ?? poll.date;
  const date = dateText(iso);
  const next = new Date(Date.parse(`${on}T00:00:00Z`) + 86400e3).toISOString().slice(0, 10);
  const day = !date ? null : iso < on ? 'past' : iso === on ? 'today' : iso === next ? 'tomorrow' : null;
  return {
    title: text(poll.decided_title) ?? '그럼, 같이 가요', place, day,
    date: date ? [date, timeText(poll.plan_time)].filter(Boolean).join(' ') : '날짜는 아직 정하지 않았어요',
    // 투표 없이 만든 약속은 투표 결과가 없다
    direct: poll.direct === true,
    dayText: { past: '지난 약속이에요', today: '오늘이에요', tomorrow: '내일이에요' }[day] ?? null,
    // 담기를 지원하는 서버이고 지나지 않은 약속일 때만
    canOpenApp: 'plan_date' in poll && day !== 'past',
  };
}

/**
 * 장소를 정한 투표에 코스가 있으면 화면 값, 아니면 null (코스 응답이 없는 예전 서버 포함).
 * 칸의 next 는 다음 칸까지의 직선거리 글자다. leg_distance_m 은 앞 칸에서 잰 거리라 다음 칸의 값을 사용한다
 */
export function courseView(poll) {
  const c = poll.course;
  if (poll.closed !== true || poll.decided === null || poll.decided === undefined || !c || !Array.isArray(c.stops)) return null;
  const stops = c.stops.filter((s) => s && text(s.place_name) && SLOT[s.slot]);
  if (stops.length === 0 || stops.length !== c.stops.length) return null;
  const total = meters(c.total_distance_m);
  return {
    summary: [stops.length > 1 ? `${stops.length}곳` : null, TRANSPORT[c.transport] ?? null, stops.length > 1 && total ? `직선거리로 모두 ${distanceText(total)}` : null].filter(Boolean).join(' · '),
    stops: stops.map((s, i) => {
      const leg = i + 1 < stops.length ? meters(stops[i + 1].leg_distance_m) : null;
      return {
        slot: SLOT[s.slot], place_name: s.place_name, meta: [text(s.category), text(s.address)].filter(Boolean).join(' · '),
        naver_map_url: s.naver_map_url, kakao_map_url: s.kakao_map_url,
        next: leg === null ? null : `다음 장소까지 직선거리로 ${distanceText(leg)}`,
      };
    }),
  };
}
