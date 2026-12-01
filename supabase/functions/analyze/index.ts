// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고, 여기선 환경변수만 읽어 주입한다.
import { handleAnalyze } from "./handler.ts";

Deno.serve((req: Request) =>
  handleAnalyze(req, {
    fetch: (input, init) => fetch(input, init),
    anthropicApiKey: Deno.env.get("ANTHROPIC_API_KEY"),
    youtubeApiKey: Deno.env.get("YOUTUBE_API_KEY"),
    hikerapiKey: Deno.env.get("HIKERAPI_KEY"),
    // Edge Functions에 자동 주입. 없으면 저장만 끄고 분석은 그대로
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    supabaseAnonKey: Deno.env.get("SUPABASE_ANON_KEY"),
  })
);
