// 초대 코드로 초대한 사람의 이름과 장소를 읽는다. 코드는 주소가 아니라 POST 본문으로 보내고 저장하지 않는다.
const text = (v) => (typeof v === 'string' ? v : '');

/** 읽지 못했거나 쓸 수 없는 초대거나 장소가 없으면 null (구분하지 않는다) */
export async function loadInvite(code) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 4000);
  try {
    const res = await fetch(window.INVITE_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: stop.signal,
    });
    if (!res.ok) return null;
    const body = await res.json();
    const places = (Array.isArray(body.places) ? body.places : []).slice(0, 5).filter((p) => text(p?.place_name) !== '').map((p) => ({
      name: p.place_name,
      meta: [text(p.area), text(p.category)].filter((v) => v !== '').join(' · '),
      // 정해진 지도 주소만 연다
      links: [['네이버', text(p.naver_map_url), 'https://map.naver.com/'], ['카카오', text(p.kakao_map_url), 'https://map.kakao.com/']].filter(([, url, base]) => url.startsWith(base)),
    }));
    return text(body.nickname) !== '' && places.length > 0 ? { nickname: body.nickname, places } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
