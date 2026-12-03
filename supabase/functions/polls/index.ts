// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고 이 파일은 환경변수만 읽어 주입한다.
import { handlePolls } from "./handler.ts";
import { CachedJwks } from "../_shared/jwt.ts";
import { createPostgrestStore } from "../_shared/store.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);
const env = (name: string) => Deno.env.get(name) || undefined;

const store = createPostgrestStore({ supabaseUrl: env("SUPABASE_URL"), serviceRoleKey: env("SUPABASE_SERVICE_ROLE_KEY"), fetch: fetchFn });
const supabaseUrl = normalizeSupabaseUrl(env("SUPABASE_URL"));
const jwks = supabaseUrl ? new CachedJwks(supabaseUrl, fetchFn) : null;
const readyCache = { at: 0, ready: false };
for (const name of ["POLL_WEB_BASE_URL", "ANALYZE_IP_SALT", "KAKAO_REST_API_KEY", "ANTHROPIC_API_KEY"]) {
  if (!env(name)) console.log(`[polls] warn=${name} 없음`);
}

Deno.serve((req: Request) =>
  handlePolls(req, {
    fetch: fetchFn,
    supabaseUrl: env("SUPABASE_URL"),
    supabaseAnonKey: env("SUPABASE_ANON_KEY"),
    serviceRoleKey: env("SUPABASE_SERVICE_ROLE_KEY"),
    kakaoRestApiKey: env("KAKAO_REST_API_KEY"),
    anthropicApiKey: env("ANTHROPIC_API_KEY"),
    webBaseUrl: env("POLL_WEB_BASE_URL"),
    ipSalt: env("ANALYZE_IP_SALT"),
    expoAccessToken: env("EXPO_ACCESS_TOKEN"),
    store,
    jwks,
    readyCache,
  })
);
