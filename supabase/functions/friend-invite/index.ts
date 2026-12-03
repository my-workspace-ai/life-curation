// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고 이 파일은 환경변수만 읽어 주입한다.
import { handleFriendInvite } from "./handler.ts";
import { createPostgrestStore } from "../_shared/store.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);
const env = (name: string) => Deno.env.get(name) || undefined;
const store = createPostgrestStore({ supabaseUrl: env("SUPABASE_URL"), serviceRoleKey: env("SUPABASE_SERVICE_ROLE_KEY"), fetch: fetchFn });

Deno.serve((req: Request) =>
  handleFriendInvite(req, {
    fetch: fetchFn,
    supabaseUrl: env("SUPABASE_URL"),
    serviceRoleKey: env("SUPABASE_SERVICE_ROLE_KEY"),
    webBaseUrl: env("POLL_WEB_BASE_URL"),
    ipSalt: env("ANALYZE_IP_SALT"),
    store,
  })
);
