import { test } from "node:test";
import assert from "node:assert/strict";
import { CLAUDE_MAX_TOKENS, CLAUDE_MODEL, extractPlace, normalizePlaceResult, parseJsonFromText } from "../claude.ts";
import { AnalyzeError } from "../types.ts";
import { claudeResponse, fakeFetch, jsonResponse } from "./fake-fetch.ts";

const isLlmFail = (e: unknown) => e instanceof AnalyzeError && e.code === "LLM_FAILED";

test("parseJsonFromText: 순수 JSON / 코드펜스 / 앞뒤 잡담", () => {
  assert.deepEqual(parseJsonFromText('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonFromText('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonFromText('결과입니다:\n{"a":{"b":2}}\n이상입니다.'), { a: { b: 2 } });
});

test("parseJsonFromText: JSON 없음 / 깨짐 → LLM_FAILED", () => {
  assert.throws(() => parseJsonFromText("죄송합니다, 찾을 수 없습니다"), isLlmFail);
  assert.throws(() => parseJsonFromText('{"a":}'), isLlmFail);
});

test("normalizePlaceResult: 스키마 정규화", () => {
  assert.deepEqual(
    normalizePlaceResult({ place_name: " 파스타집 ", address: "", category: "null", recommended_menu: "트러플 파스타, 리조또", mood: null, extra: 1 }),
    { place_name: "파스타집", address: null, category: null, recommended_menu: ["트러플 파스타", "리조또"], mood: null },
  );
  assert.deepEqual(normalizePlaceResult({}), {
    place_name: null,
    address: null,
    category: null,
    recommended_menu: [],
    mood: null,
  });
  assert.deepEqual(normalizePlaceResult({ recommended_menu: ["a", null, " ", 3] }).recommended_menu, ["a", "3"]);
  assert.throws(() => normalizePlaceResult([1]), isLlmFail);
  assert.throws(() => normalizePlaceResult(null), isLlmFail);
});

test("extractPlace: 요청 형식과 결과", async () => {
  const { fetch, calls } = fakeFetch([
    [
      /api\.anthropic\.com\/v1\/messages/,
      () =>
        claudeResponse(
          '```json\n{"place_name":"성수 파스타집","address":"서울 성동구 연무장길 12","category":"양식","recommended_menu":["트러플 크림 파스타"],"mood":"데이트"}\n```',
        ),
    ],
  ]);
  const result = await extractPlace("성수 숨은 파스타집 🍝 #성수맛집", { apiKey: "sk-ant-test", fetch });
  assert.deepEqual(result, {
    place_name: "성수 파스타집",
    address: "서울 성동구 연무장길 12",
    category: "양식",
    recommended_menu: ["트러플 크림 파스타"],
    mood: "데이트",
  });
  const init = calls[0].init!;
  assert.equal(init.method, "POST");
  const headers = init.headers as Record<string, string>;
  assert.equal(headers["x-api-key"], "sk-ant-test");
  assert.equal(headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(init.body as string);
  assert.equal(body.model, CLAUDE_MODEL);
  assert.equal(body.model, "claude-sonnet-4-6");
  assert.equal(body.max_tokens, CLAUDE_MAX_TOKENS);
  assert.match(body.system, /JSON/);
  assert.match(body.messages[0].content, /성수 숨은 파스타집/);
});

test("extractPlace: 키 없음 / HTTP 에러 / 빈 content → LLM_FAILED", async () => {
  const err = fakeFetch([[/anthropic/, () => jsonResponse({ type: "error", error: { type: "overloaded_error" } }, 529)]]);
  await assert.rejects(extractPlace("c", { apiKey: undefined, fetch: err.fetch }), isLlmFail);
  await assert.rejects(extractPlace("c", { apiKey: "k", fetch: err.fetch }), (e) => isLlmFail(e) && /529/.test((e as Error).message));
  const empty = fakeFetch([[/anthropic/, () => jsonResponse({ content: [] })]]);
  await assert.rejects(extractPlace("c", { apiKey: "k", fetch: empty.fetch }), isLlmFail);
  const notJson = fakeFetch([[/anthropic/, () => claudeResponse("장소를 찾을 수 없습니다.")]]);
  await assert.rejects(extractPlace("c", { apiKey: "k", fetch: notJson.fetch }), isLlmFail);
});
