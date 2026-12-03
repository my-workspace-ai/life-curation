// 친구 초대 페이지. 코드는 주소의 # 뒤에서만 읽고 네트워크 요청과 저장을 하지 않는다. 글자는 textContent·value 로만 넣는다.
import { codeFromHash, grouped, inviteText } from './invite-code.js';

const $ = (id) => document.getElementById(id);
let code = null;

function render() {
  code = codeFromHash(location.hash);
  $('valid').hidden = code === null;
  $('invalid').hidden = code !== null;
  $('text').hidden = true;
  $('status').textContent = '';
  $('code').textContent = code ? grouped(code) : '';
  $('text').value = code ? inviteText(code) : '';
  if (code) $('open').href = `lifecuration://friends/join?code=${code}`;
  else $('open').removeAttribute('href');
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
addEventListener('hashchange', render);
render();
