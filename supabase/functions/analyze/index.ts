// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고, 여기선 환경변수만 읽어 주입한다.
import { handleAnalyze } from "./handler.ts";
import { rateLimitsFromEnv } from "../_shared/guard.ts";
import { createPostgrestStore } from "../_shared/store.ts";
import { settingsFromStore } from "../_shared/settings.ts";
import { CachedJwks } from "../_shared/jwt.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);

// SUPABASE_URL·SUPABASE_SERVICE_ROLE_KEY는 Supabase가 Edge Function에 자동으로 넣어 준다 (secrets set 불필요).
// 없으면(예: env 파일 없이 로컬 실행) 캐시·호출 제한 없이 동작한다.
const store = createPostgrestStore({
  supabaseUrl: Deno.env.get("SUPABASE_URL"),
  serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  fetch: fetchFn,
});
if (!store) console.log("[analyze] store=off (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 없음) → 캐시·호출 제한 꺼짐");
const limits = rateLimitsFromEnv((name) => Deno.env.get(name));
// 관리자 화면에서 바꾼 한도 (app_settings). 60초 캐시, 못 읽으면 위 limits 그대로
const settings = settingsFromStore(store, (line) => console.log(line));
if (!Deno.env.get("KAKAO_REST_API_KEY")) console.log("[analyze] warn=KAKAO_REST_API_KEY 없음 → 좌표 보강 꺼짐");
const ipSalt = Deno.env.get("ANALYZE_IP_SALT") || undefined;
if (store && !ipSalt) {
  console.log("[analyze] warn=ANALYZE_IP_SALT 없음 → IP를 HMAC 없이 SHA-256으로 해시 (supabase secrets set ANALYZE_IP_SALT=$(openssl rand -hex 32))");
}

// 사용자 토큰 서명 키 (인스턴스 메모리에 10분 캐시)
const supabaseUrl = normalizeSupabaseUrl(Deno.env.get("SUPABASE_URL"));
const jwks = supabaseUrl ? new CachedJwks(supabaseUrl, fetchFn) : null;

Deno.serve((req: Request) =>
  handleAnalyze(req, {
    fetch: fetchFn,
    anthropicApiKey: Deno.env.get("ANTHROPIC_API_KEY"),
    youtubeApiKey: Deno.env.get("YOUTUBE_API_KEY"),
    hikerapiKey: Deno.env.get("HIKERAPI_KEY"),
    kakaoRestApiKey: Deno.env.get("KAKAO_REST_API_KEY") || undefined,
    store,
    jwks,
    limits,
    settings,
    ipSalt,
    // Edge Functions에 자동 주입. 없으면 저장만 끄고 분석은 그대로
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    supabaseAnonKey: Deno.env.get("SUPABASE_ANON_KEY"),
  })
);
