// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고, 여기선 환경변수만 읽어 주입한다.
import { handleAdmin } from "./handler.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);

Deno.serve((req: Request) =>
  handleAdmin(req, {
    fetch: fetchFn,
    // SUPABASE_URL·SUPABASE_ANON_KEY는 Edge Functions에 자동 주입. HIKERAPI_KEY는 analyze와 같은 secret
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    supabaseAnonKey: Deno.env.get("SUPABASE_ANON_KEY"),
    hikerapiKey: Deno.env.get("HIKERAPI_KEY") || undefined,
  })
);
