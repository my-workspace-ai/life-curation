// 로컬 확인용 서버 (운영 코드 아님): 투표 웹 페이지 + polls 함수 + PostgREST(실제 마이그레이션) + 가짜 로그인·카카오·Claude.
// tests/db/dev.sh 가 DB·PostgREST와 이 서버를 실행한다. 앱은 EXPO_PUBLIC_SUPABASE_URL=http://localhost:8788 로 접속한다.
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { handlePolls } from '../../supabase/functions/polls/handler.ts';

const PORT = Number(process.env.PORT ?? 8788);
const PGRST = process.env.PGRST ?? 'http://127.0.0.1:3999';
const SECRET = 'local-dev-secret-local-dev-secret-32';
// 친구 흐름을 두 기기에서 확인할 수 있게 회원을 둘 둔다. 로그인 화면에서 고른다 (dev_seed.sql 과 같은 id)
const UIDS = { A: '11111111-1111-4111-8111-111111111111', B: '22222222-2222-4222-8222-222222222222' };
const BASE = `http://localhost:${PORT}`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (p) => { const d = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(p)}`; return `${d}.${createHmac('sha256', SECRET).update(d).digest('base64url')}`; };
const SERVICE = jwt({ role: 'service_role' });
const tokenOf = (who) => jwt({ role: 'authenticated', sub: UIDS[who], aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 });
const whoOf = (v) => (v === 'B' ? 'B' : 'A');
/** Authorization 헤더의 회원. 로컬 확인용이라 서명은 PostgREST 가 검사한다 */
const whoOfToken = (auth) => {
  try { return whoOf(Object.keys(UIDS).find((k) => UIDS[k] === JSON.parse(Buffer.from(String(auth).split('.')[1], 'base64url')).sub)); } catch { return 'A'; }
};
const userOf = (who) => ({ id: UIDS[who], aud: 'authenticated', role: 'authenticated', email: null, app_metadata: {}, user_metadata: { name: `테스트 ${who}` }, created_at: '2026-12-01T00:00:00Z', is_anonymous: false });
const sessionOf = (who) => ({ access_token: tokenOf(who), refresh_token: who, token_type: 'bearer', expires_in: 86400, user: userOf(who) });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

const shops = ['연무장 식당', '서울숲 국수', '뚝섬 화로', '성수 텃밭', '카페 나무', '벽돌 베이커리'];
async function fakeFetch(url, init) {
  if (url.startsWith('https://dapi.kakao.com')) {
    const q = new URL(url).searchParams;
    if (url.includes('address.json')) return json({ documents: [] });
    if (!q.has('x')) return json({ documents: q.get('query').startsWith('성수') ? [{ place_name: '성수역 2호선', category_group_code: 'SW8', x: '127.056', y: '37.5446' }] : [] });
    return json({ documents: shops.map((n, i) => ({ place_name: n, road_address_name: `서울 성동구 연무장길 ${10 + i}`, category_name: '음식점 > 한식', x: String(127.056 + i / 1000), y: '37.5446' })) });
  }
  if (url.startsWith('https://api.anthropic.com')) {
    const text = JSON.parse(init.body).messages[0].content;
    const out = { region: text.includes('성수') ? '성수' : null, day: text.includes('토요일') ? 'sat' : null, kind: /맛집|파스타/.test(text) ? 'meal' : null, keyword: text.includes('파스타') ? '파스타' : null };
    return json({ content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 600, output_tokens: 40 } });
  }
  if (url.startsWith(`${BASE}/rest/v1/`)) return fetch(url.replace(`${BASE}/rest/v1`, PGRST), init);
  if (url === `${BASE}/auth/v1/user`) return json(userOf(whoOfToken(new Headers(init?.headers).get('authorization'))));
  throw new Error(`막힌 요청: ${url}`);
}
const counters = new Map();
const store = {
  async consumeQuota(rs) { const i = rs.findIndex((r) => (counters.get(r.key) ?? 0) >= r.limit); if (i >= 0) return i + 1; rs.forEach((r) => counters.set(r.key, (counters.get(r.key) ?? 0) + 1)); return 0; },
};
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.png': 'image/png' };
const csp = (await readFile(new URL('../../web/poll/public/_headers', import.meta.url), 'utf8')).match(/Content-Security-Policy: (.+)/)[1].replace(/connect-src \S+;/, "connect-src 'self';");

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const path = new URL(req.url, BASE).pathname;
  const send = async (r) => { res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([k]) => !['content-encoding', 'transfer-encoding', 'content-length'].includes(k)))); res.end(Buffer.from(await r.arrayBuffer())); };
  try {
    if (path === '/functions/v1/polls') {
      return await send(await handlePolls(new Request(BASE + req.url, { method: req.method, headers: req.headers, ...(body ? { body } : {}) }), {
        fetch: fakeFetch, supabaseUrl: BASE, supabaseAnonKey: 'anon', serviceRoleKey: SERVICE, kakaoRestApiKey: 'x', anthropicApiKey: 'x', webBaseUrl: BASE, ipSalt: 'local', store,
      }));
    }
    if (path === '/auth/v1/user') return await send(json(userOf(whoOfToken(req.headers.authorization))));
    // 카카오 로그인 대신 회원을 고르는 화면
    if (path === '/auth/v1/authorize') return await send(new Response(`<meta name="viewport" content="width=device-width">${Object.keys(UIDS).map((k) => `<p style="font-size:2rem"><a href="lifecuration://auth-callback?code=${k}">회원 ${k}로 로그인</a></p>`).join('')}`, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
    if (path === '/auth/v1/token') {
      const sent = JSON.parse(body?.toString() || '{}');
      return await send(json(sessionOf(whoOf(sent.auth_code ?? sent.refresh_token))));
    }
    if (path.startsWith('/rest/v1/')) {
      const headers = { ...req.headers };
      for (const h of ['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'expect', 'keep-alive']) delete headers[h];
      if (headers.authorization === 'Bearer anon') delete headers.authorization;
      return await send(await fetch(PGRST + req.url.slice('/rest/v1'.length), { method: req.method, headers, ...(body ? { body } : {}) }));
    }
    if (path === '/dev-token') return await send(json(sessionOf(whoOf(new URL(req.url, BASE).searchParams.get('who')))));
    if (path === '/config.js') return await send(new Response("window.POLL_API = '/functions/v1/polls';", { headers: { 'content-type': 'text/javascript' } }));
    const file = extname(path) && /^\/[a-z-]+\.(js|css|png)$/.test(path) ? path : path === '/privacy' || path === '/f' ? `${path}.html` : '/index.html';
    const data = await readFile(join(new URL('../../web/poll/public', import.meta.url).pathname, file));
    return await send(new Response(data, { headers: { 'content-type': TYPES[extname(file)], 'content-security-policy': csp, 'referrer-policy': 'no-referrer' } }));
  } catch (e) {
    console.error(e.message);
    res.writeHead(500).end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`${BASE}`));
