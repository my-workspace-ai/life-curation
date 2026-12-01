// 테스트용 가짜 fetch. 호출 기록을 남기고, URL 패턴별 응답을 돌려준다.
import type { FetchLike } from "../types.ts";

export interface FakeCall {
  url: string;
  init?: RequestInit;
}

export type Route = [RegExp, (url: string, init?: RequestInit) => Response | Promise<Response>];

export function fakeFetch(routes: Route[]): { fetch: FetchLike; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    for (const [re, handler] of routes) {
      if (re.test(url)) return await handler(url, init);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  return { fetch, calls };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function claudeResponse(text: string): Response {
  return jsonResponse({
    id: "msg_test",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1000, output_tokens: 200 },
  });
}
