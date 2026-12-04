// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고, 여기선 환경변수만 읽어 주입한다.
import { handlePlaces } from "./handler.ts";
import { createPostgrestStore } from "../_shared/store.ts";
import { createParkingSource } from "../_shared/parking.ts";
import { settingsFromStore } from "../_shared/settings.ts";
import { CachedJwks } from "../_shared/jwt.ts";
import { normalizeSupabaseUrl } from "../_shared/supabase.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);

// 검색 호출 한도 카운터만 service_role로 쓴다 (analyze와 같은 저장소, 키 접두사 places-search:). 장소 추가·수정 RPC는 사용자 토큰.
const store = createPostgrestStore({
  supabaseUrl: Deno.env.get("SUPABASE_URL"),
  serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  fetch: fetchFn,
});
if (!store) console.log("[places] store=off (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 없음) → 검색 호출 한도 꺼짐");
const settings = settingsFromStore(store, (line) => console.log(line));
const kakaoRestApiKey = Deno.env.get("KAKAO_REST_API_KEY") || undefined;
if (!kakaoRestApiKey) console.log("[places] warn=KAKAO_REST_API_KEY 없음 → search는 CONFIG_MISSING, nearby는 추천 없이 응답");

// 사용자 토큰 서명 키 (인스턴스 메모리에 10분 캐시)
const supabaseUrl = normalizeSupabaseUrl(Deno.env.get("SUPABASE_URL"));
const jwks = supabaseUrl ? new CachedJwks(supabaseUrl, fetchFn) : null;

// 주차장 요금 표(parking_lots)는 API 역할 권한이 없어 service_role로 읽는다. 없으면 parking은 카카오 위치만 준다
const parkingSource = createParkingSource({ supabaseUrl, serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), fetch: fetchFn });

Deno.serve((req: Request) =>
  handlePlaces(req, {
    fetch: fetchFn,
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    supabaseAnonKey: Deno.env.get("SUPABASE_ANON_KEY"),
    kakaoRestApiKey,
    anthropicApiKey: Deno.env.get("ANTHROPIC_API_KEY") || undefined,
    store,
    jwks,
    parkingSource,
    // 관리자 화면에서 바꾼 한도 (app_settings). 60초 캐시, 못 읽으면 코드 기본값
    settings,
  })
);
