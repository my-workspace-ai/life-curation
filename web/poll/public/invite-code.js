// 초대 코드 형식과 초대 글. app/src/lib/friends.ts 의 parseInviteCode·inviteMessage 와 결과가 같다 (friends.test.ts 가 비교)

/** 주소의 # 뒤 → 초대 코드 16자. 형식이 다르면 null */
export function codeFromHash(hash) {
  const raw = /^#((?:[0-9A-Za-z]{4}-){3}[0-9A-Za-z]{4}|[0-9A-Za-z]{16})$/.exec(hash)?.[1];
  const code = raw?.replace(/-/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  return code && /^[0-9A-HJKMNP-TV-Z]{16}$/.test(code) ? code : null;
}

export const grouped = (code) => code.match(/.{4}/g).join('-');

export function inviteText(code) {
  return [
    '시들기 전에, 같이 가요 🌷',
    '',
    '우리가 똑같이 찜해 둔 곳이 있을지도 몰라요.',
    '서로의 찜에서 겹치는 곳만 보여요.',
    '',
    `https://life-curation-poll.lifecuration.workers.dev/f#${grouped(code)}`,
    '',
    '링크로 열리지 않으면 Life Curation 앱의 설정 > 둘 다 찜한 곳 > 초대 코드 입력에 이 글을 붙여 넣어 주세요.',
    `초대 코드: ${grouped(code)}`,
    '48시간 안에 한 사람만 쓸 수 있어요.',
  ].join('\n');
}
