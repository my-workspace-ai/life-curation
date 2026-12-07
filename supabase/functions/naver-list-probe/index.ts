// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고 여기선 환경변수만 읽어 주입한다.
import { handleNaverListProbe } from "./handler.ts";
import { createPostgrestStore } from "../_shared/store.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);

// 자동 차단 표시 행(analyze_cache block:naver_list)은 service_role로 쓴다
const store = createPostgrestStore({
  supabaseUrl: Deno.env.get("SUPABASE_URL"),
  serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  fetch: fetchFn,
});

Deno.serve((req: Request) =>
  handleNaverListProbe(req, {
    fetch: fetchFn,
    store,
    // NAVER_LIST_PROBE_SECRET이 없으면 아무것도 하지 않는다 (404)
    secret: Deno.env.get("NAVER_LIST_PROBE_SECRET") || undefined,
    probeId: Deno.env.get("NAVER_LIST_PROBE_ID") || undefined,
    kakaoRestApiKey: Deno.env.get("KAKAO_REST_API_KEY") || undefined,
  })
);
