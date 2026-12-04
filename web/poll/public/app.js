// 투표 페이지. XSS를 막기 위해 서버에서 받은 글자는 textContent로만 넣고 링크는 정해진 지도 주소만 연다.
import { courseView, planView, today } from './course.js';

const app = document.getElementById('app');
const token = /^\/p\/([0-9a-f]{32})\/?$/.exec(location.pathname)?.[1] ?? null;
const VOTER_KEY = 'poll-voter:';

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// 투표마다 다른 무작위 값. 저장이 막힌 브라우저에서는 이 화면에 있는 동안만 사용한다
let memoryId = null;
function voterId() {
  try {
    const key = VOTER_KEY + token;
    const saved = localStorage.getItem(key);
    if (saved && /^[0-9a-f-]{36}$/.test(saved)) return saved;
    const id = newId();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return (memoryId ??= newId());
  }
}

async function api(action, extra = {}) {
  let res;
  try {
    res = await fetch(window.POLL_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, token, voterId: voterId(), ...extra }),
      credentials: 'omit',
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
  } catch {
    throw { code: 'NETWORK', message: '연결하지 못했어요. 인터넷을 확인하고 다시 시도해 주세요.' };
  }
  const body = await res.json().catch(() => null);
  if (body?.ok === true) return body;
  throw { code: body?.error?.code ?? 'UNKNOWN', message: typeof body?.error?.message === 'string' ? body.error.message : '잠시 후 다시 시도해 주세요.' };
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else if (k === 'onclick' || k === 'onchange' || k === 'onsubmit') node[k] = v;
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

const MAPS = [['naver_map_url', 'https://map.naver.com/', '네이버 지도'], ['kakao_map_url', 'https://map.kakao.com/', '카카오맵']];
function mapLinks(o) {
  const links = MAPS.filter(([k, prefix]) => typeof o[k] === 'string' && o[k].startsWith(prefix))
    .map(([k, , label]) => el('a', { href: o[k], target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${o.place_name} ${label}에서 보기`, text: label }));
  return el('div', { class: 'links' }, ...links);
}

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
function deadline(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + 9 * 3600e3); // 한국 시각
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${WEEK[d.getUTCDay()]}) ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

let editing = false;
/** 늦게 도착한 조회 결과가 고르는 중인 화면을 덮어쓰지 않게 하는 요청 번호 */
let seq = 0;
/** 결과를 보고 있어 다시 불러와도 잃을 입력이 없는 상태인지 */
let watching = false;
/** 마지막으로 그린 투표. 같으면 다시 그리지 않아 안내와 키보드 초점을 지킨다 */
let drawn = '';
/** 자정이 지나면 내일·오늘 표시가 바뀌므로 날짜도 비교한다 */
const drawKey = (poll) => today() + JSON.stringify(poll);

/** 코스: 순서대로 칸, 다음 칸까지 거리, 지도 링크 */
function courseCard(course) {
  return el('section', { class: 'course', 'aria-label': '코스' },
    course.summary ? el('p', { class: 'muted', text: course.summary }) : null,
    el('ol', {}, ...course.stops.map((s) => el('li', {},
      el('div', { class: 'option' },
        el('span', { class: 'badge', text: s.slot }),
        el('div', { class: 'static' }, el('span', { class: 'name', text: s.place_name }), s.meta ? el('span', { class: 'meta', text: s.meta }) : null),
        mapLinks(s)),
      s.next ? el('p', { class: 'leg', text: s.next }) : null))));
}

/** 정한 약속: 장소와 날짜. 앱에서 열기만 크게 보여 준다 */
function planHead(plan) {
  const hint = el('p', { class: 'small', role: 'status' });
  const open = plan.canOpenApp ? el('a', { class: 'primary open', href: `lifecuration://poll/received?token=${token}`, text: '앱에서 열기' }) : null;
  // 앱으로 넘어가면 페이지가 가려진다. 그대로면 여는 방법을 안내한다
  if (open) {
    open.onclick = () => setTimeout(() => {
      if (document.visibilityState === 'visible') hint.textContent = '앱이 열리지 않으면 이 페이지를 Safari나 Chrome에서 열고 다시 눌러 주세요. 앱이 없어도 약속은 여기에서 볼 수 있어요.';
    }, 1500);
  }
  return el('section', { class: 'plan', 'aria-label': '약속' },
    el('p', { class: 'where', text: plan.place.place_name }),
    el('p', { class: 'when' }, document.createTextNode(plan.date), plan.dayText ? el('span', { class: `day ${plan.day}`, text: plan.dayText }) : null),
    open, hint);
}

function placeCard(o) {
  return el('div', { class: 'option' },
    el('div', { class: 'static' }, el('span', { class: 'name', text: o.place_name }), el('span', { class: 'meta', text: [o.category, o.address].filter(Boolean).join(' · ') })),
    mapLinks(o));
}

function render(poll, notice, focus = false) {
  // 취소한 약속은 장소와 날짜가 응답에 없다
  if (poll.cancelled === true) return problem('취소된 약속이에요', '만든 사람이 약속을 취소했어요.', false);
  // 다시 불러와도 펼친 결과를 접지 않는다
  const opened = app.querySelector('details')?.open === true;
  drawn = drawKey(poll);
  const course = courseView(poll);
  const plan = planView(poll, today());
  const decided = plan?.place ?? null;
  const heading = plan ? plan.title : poll.title;
  document.title = `${heading} · Life Curation`;
  const voted = poll.my_votes.length > 0;
  const canVote = !poll.closed && (!voted || editing);
  const picked = new Set(poll.my_votes);
  const top = Math.max(0, ...poll.options.map((o) => o.votes ?? 0));
  const submit = el('button', { class: 'primary', type: 'submit', text: voted ? '고친 대로 투표하기' : '투표하기' });
  let sending = false;
  const sync = () => { submit.disabled = sending || picked.size === 0; };

  // 정한 곳을 찾아 내려가지 않게 맨 위에 둔다
  const ordered = decided ? [decided, ...poll.options.filter((o) => o !== decided)] : poll.options;
  const options = ordered.map((o) => {
    const info = el('span', {}, el('span', { class: 'name', text: o.place_name }), el('span', { class: 'meta', text: [o.category, o.address].filter(Boolean).join(' · ') }));
    const card = el('div', { class: 'option' });
    card.classList.toggle('picked', canVote ? picked.has(o.position) : poll.closed ? poll.decided === o.position : picked.has(o.position));
    if (poll.decided === o.position) card.append(el('span', { class: 'badge', text: '여기로 정했어요' }));
    if (canVote) {
      const box = el('input', { type: 'checkbox', value: o.position });
      box.checked = picked.has(o.position);
      box.onchange = () => {
        if (box.checked) picked.add(o.position); else picked.delete(o.position);
        card.classList.toggle('picked', box.checked);
        sync();
      };
      card.append(el('label', {}, box, info));
    } else {
      card.append(el('div', { class: 'static' }, info));
    }
    card.append(mapLinks(o));
    if (!canVote && typeof o.votes === 'number') {
      const bar = el('i');
      bar.style.width = `${poll.voters > 0 ? Math.round((o.votes / poll.voters) * 100) : 0}%`;
      const line = el('div', {}, el(o.votes > 0 && o.votes === top ? 'strong' : 'span', { text: `${o.votes}표` }), el('span', { class: 'muted', text: picked.has(o.position) ? ' · 내가 고름' : '' }));
      card.append(el('div', { class: 'result' }, line, el('div', { class: 'bar', 'aria-hidden': 'true' }, bar)));
    }
    return card;
  });

  const status = decided ? '같이 갈 곳을 정했어요.' : poll.closed ? '투표가 끝났어요. 장소가 정해지면 이 링크에서 볼 수 있어요.' : `${deadline(poll.closes_at)}에 마감해요.`;
  const people = typeof poll.voters === 'number' ? (poll.closed ? ` 모두 ${poll.voters}명이 투표했어요.` : ` 지금까지 ${poll.voters}명이 투표했어요.`) : '';
  const fields = el('fieldset', {}, el('legend', { text: canVote ? '가고 싶은 곳을 모두 골라 주세요' : '투표 결과' }), ...options);
  const form = el('form', {}, fields);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (sending || picked.size === 0) return;
    sending = true;
    fields.disabled = true;
    sync();
    submit.textContent = '보내는 중';
    try {
      const r = await api('vote', { positions: [...picked].sort() });
      editing = false;
      render(r.poll, '투표했어요. 장소가 정해지면 이 링크에서 볼 수 있어요.');
    } catch (err) {
      if (err.code === 'CLOSED' || err.code === 'NOT_FOUND') return load(err.message);
      sending = false;
      fields.disabled = false;
      submit.textContent = '다시 투표하기';
      sync();
      fail(form, err.message);
    }
  };
  if (canVote) form.append(submit);
  sync();

  const title = el('h1', { text: heading, tabindex: '-1' });
  const statusLine = el('p', { class: 'muted', text: status + people });
  const removed = poll.removed > 0 ? el('p', { class: 'muted', text: `만든 사람이 장소를 지우거나 고쳐서 후보 ${poll.removed}곳이 빠졌어요.` }) : null;
  const message = notice ? el('p', { role: 'status', text: notice }) : null;
  const body = plan
    ? [message, planHead(plan), course ? courseCard(course) : placeCard(plan.place), plan.direct ? null : el('details', { open: opened }, el('summary', { text: '투표 결과 보기' }), el('p', { class: 'name', text: poll.title }), statusLine, removed, form)]
    : [statusLine, removed, message, form];
  app.replaceChildren(...[
    title,
    ...body,
    !poll.closed && voted && !editing ? el('button', { class: 'text', type: 'button', text: '다시 고르기', onclick: () => { editing = true; seq += 1; render(poll, undefined, true); } }) : null,
    !poll.closed && voted && !editing ? el('button', { class: 'text', type: 'button', text: '결과 새로 보기', onclick: () => load(undefined, true) }) : null,
    footer(plan?.direct === true),
  ].filter(Boolean));
  watching = !canVote;
  if (notice || focus) title.focus();
}

function fail(parent, message) {
  parent.querySelector('.error')?.remove();
  parent.append(el('p', { class: 'error', role: 'alert', text: message }));
}

const REASONS = [['privacy', '개인 정보가 보여요'], ['spam', '광고나 이상한 내용이에요'], ['other', '그 밖의 문제예요']];
function footer(direct) {
  const box = el('div');
  const open = el('button', { class: 'text', type: 'button', text: direct ? '이 약속 신고하기' : '이 투표 신고하기', 'aria-expanded': 'false' });
  open.onclick = () => {
    if (box.firstChild) { box.replaceChildren(); open.setAttribute('aria-expanded', 'false'); return; }
    open.setAttribute('aria-expanded', 'true');
    let reason = REASONS[0][0];
    const send = el('button', { class: 'primary', type: 'button', text: '신고 보내기' });
    send.onclick = async () => {
      send.disabled = true;
      try {
        const r = await api('report', { reason });
        box.replaceChildren(el('p', { role: 'status', text: r.counted ? '신고를 받았어요. 알려 주셔서 고마워요.' : '신고를 받았어요. 장난 신고를 막으려고 투표한 사람의 신고를 세어 링크를 닫아요. 급하면 아래 안내의 이메일로 알려 주세요.' }));
      } catch (err) {
        send.disabled = false;
        fail(box, err.message);
      }
    };
    box.replaceChildren(el('fieldset', {}, el('legend', { text: '신고 사유' }), ...REASONS.map(([v, label], i) => {
      const r = el('input', { type: 'radio', name: 'reason', value: v });
      r.checked = i === 0;
      r.onchange = () => { reason = v; };
      return el('label', {}, r, document.createTextNode(label));
    })), send);
  };
  return el('footer', {},
    el('p', { class: 'small', text: direct ? '로그인 없이 볼 수 있어요. 도배를 막으려고 IP 주소의 해시를 저장해요. 만든 지 14일까지 열리고, 날짜를 정한 약속은 날짜 3일 뒤까지(만든 날부터 최대 104일) 열려요. 그 뒤 순서대로 지워요.' : '이름이나 로그인 없이 투표해요. 중복 투표와 도배를 막으려고 IP 주소와 브라우저 값의 해시를 저장해요. 만든 지 14일까지 열리고, 날짜를 정한 약속은 날짜 3일 뒤까지(만든 날부터 최대 104일) 열려요. 그 뒤 순서대로 지워요.' }),
    open, box,
    el('p', {},
      el('a', { class: 'small', href: '/privacy', target: '_blank', rel: 'noopener noreferrer', text: '개인정보 처리 안내' }), ' ',
      el('a', { class: 'small', href: 'https://github.com/my-workspace-ai/life-curation/blob/redesign/expo-supabase/docs/privacy.md', target: '_blank', rel: 'noopener noreferrer', text: '전체 개인정보 처리방침' })));
}

// 다른 앱이나 탭에 다녀오면 결과를 다시 불러온다. 고르거나 신고하는 중이면 그대로 둔다
async function refresh() {
  if (!token || !watching || document.visibilityState !== 'visible' || app.querySelector('footer fieldset')) return;
  const mine = ++seq;
  try {
    const r = await api('view');
    // 기다리는 동안 다시 고르기나 신고를 눌렀으면 그리지 않는다
    if (mine === seq && watching && !app.querySelector('footer fieldset') && drawKey(r.poll) !== drawn) render(r.poll, undefined, app.contains(document.activeElement));
  } catch (err) {
    // 지웠거나 신고로 닫힌 투표는 남기지 않는다. 그 밖에는 보고 있던 결과를 그대로 둔다
    if (mine === seq && watching && err.code === 'NOT_FOUND') problem('볼 수 없는 투표예요', '기간이 지났거나 만든 사람이 지운 투표예요.', false);
  }
}

function problem(title, message, retry) {
  watching = false;
  document.title = 'Life Curation';
  app.replaceChildren(el('h1', { text: title, tabindex: '-1' }), el('p', { class: 'muted', role: 'alert', text: message }));
  if (retry) app.append(el('button', { class: 'primary', type: 'button', text: '다시 불러오기', onclick: () => load(undefined, true) }));
}

async function load(notice, focus = false) {
  const mine = ++seq;
  if (!token) return problem('투표를 찾을 수 없어요', '링크가 잘렸을 수 있어요. 받은 링크를 다시 눌러 주세요.', false);
  try {
    const r = await api('view');
    if (mine !== seq) return;
    editing = false;
    render(r.poll, notice, focus);
  } catch (err) {
    if (mine !== seq) return;
    if (err.code === 'NOT_FOUND') problem('볼 수 없는 투표예요', '기간이 지났거나 만든 사람이 지운 투표예요.', false);
    else problem('투표를 불러오지 못했어요', err.message, true);
  }
}

document.addEventListener('visibilitychange', () => void refresh());
void load();
