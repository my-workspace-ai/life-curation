// Supabase Edge Function 진입점 (Deno). 로직은 handler.ts에 있고, 여기선 환경변수만 읽어 주입한다.
import { handleFriendAlerts } from "./handler.ts";

const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);

Deno.serve((req: Request) =>
  handleFriendAlerts(req, {
    fetch: fetchFn,
    supabaseUrl: Deno.env.get("SUPABASE_URL"),
    serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    // FRIEND_ALERT_SECRET이 없으면 아무것도 하지 않는다
    secret: Deno.env.get("FRIEND_ALERT_SECRET") || undefined,
    expoAccessToken: Deno.env.get("EXPO_ACCESS_TOKEN") || undefined,
  })
);
