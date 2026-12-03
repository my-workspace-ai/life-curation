// 친구 초대 페이지. 코드는 주소의 # 뒤에서만 읽고 저장하지 않는다. 글자는 textContent·value 로만 넣는다.
// 초대한 사람이 장소를 붙였으면 그 목록을 먼저 보여 주고, 없거나 읽지 못하면 초대장만 보여 준다.
import { loadInvite } from './invite-api.js';
import { codeFromHash, grouped, inviteText } from './invite-code.js';

const $ = (id) => document.getElementById(id);
let code = null;

const PLAIN = { title: $('title').textContent, lead: $('lead').textContent, open: $('open').textContent };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function placeRow(place) {
  const row = el('li', 'place');
  const words = el('div', 'words');
  words.append(el('strong', 'name', place.name));
  if (place.meta) words.append(el('span', 'meta', place.meta));
  const links = el('div', 'maps');
  for (const [label, url] of place.links) {
    const a = el('a', '', label);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', `${place.name} ${label} 지도`);
    links.append(a);
  }
  row.append(words, links);
  return row;
}

function show(invite) {
  document.querySelector('main').classList.toggle('shared', invite !== null);
  $('loading').hidden = true;
  $('page').hidden = false;
  $('title').textContent = invite ? `${invite.nickname}님이 찜한 곳` : PLAIN.title;
  $('lead').textContent = invite ? '마음에 드는 곳을 함께 찜하고 약속을 잡아 보세요.' : PLAIN.lead;
  $('open').textContent = invite ? '나도 찜하고 같이 가기' : PLAIN.open;
  $('copy').className = invite ? 'text' : 'secondary';
  $('places').hidden = invite === null;
  $('places').replaceChildren(...(invite ? invite.places.map(placeRow) : []));
}

async function render() {
  const now = codeFromHash(location.hash);
  code = now;
  $('valid').hidden = now === null;
  $('invalid').hidden = now !== null;
  $('text').hidden = true;
  $('status').textContent = '';
  $('code').textContent = now ? grouped(now) : '';
  $('text').value = now ? inviteText(now) : '';
  if (now) $('open').href = `lifecuration://friends/join?code=${now}`;
  else $('open').removeAttribute('href');
  if (!now) return show(null);
  $('loading').hidden = false;
  $('page').hidden = true;
  const invite = await loadInvite(now);
  if (code === now) show(invite);
}

const install = window.APP_INSTALL_URL;
if (typeof install === 'string' && install.startsWith('https://')) {
  $('install').href = install;
  $('install').hidden = false;
  $('ask').textContent = '앱을 설치하고 카카오로 로그인한 뒤 초대 링크를 다시 열거나 초대 글을 붙여 넣으면 돼요.';
}

// 클립보드 API 를 막는 인앱 브라우저에서는 글을 직접 선택해 복사한다
async function copy() {
  if (!code) return;
  const area = $('text');
  let ok = false;
  try {
    await navigator.clipboard.writeText(area.value);
    ok = true;
  } catch {
    area.hidden = false;
    area.focus();
    area.setSelectionRange(0, area.value.length);
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    if (ok) area.hidden = true;
  }
  $('status').textContent = ok ? '복사했어요. 앱의 초대 코드 입력에 붙여 넣어 주세요.' : '복사하지 못했어요. 아래 글을 길게 눌러 복사해 주세요.';
}

$('copy').onclick = () => void copy();
// 앱으로 넘어가면 페이지가 가려진다. 그대로면 복사를 안내한다
$('open').onclick = () => {
  const opened = code;
  setTimeout(() => {
    if (code === opened && document.visibilityState === 'visible') $('status').textContent = '앱이 열리지 않으면 초대 글을 복사해 앱에 붙여 넣어 주세요.';
  }, 1500);
};
addEventListener('hashchange', () => void render());
void render();
