// Claude Messages API 호출 + 응답 JSON 파싱·정규화.
import { AnalyzeError, errorMessage } from "./types.ts";
import type { FetchLike, PlaceResult } from "./types.ts";

export const CLAUDE_MODEL = "claude-sonnet-4-6";
export const CLAUDE_MAX_TOKENS = 1024;
const CLAUDE_ENDPOINT = "https://api.anthropic.com/v1/messages";
const CLAUDE_TIMEOUT_MS = 30_000;

export const SYSTEM_PROMPT = `당신은 짧은 영상(쇼츠·릴스·틱톡) 게시글 캡션에서 맛집·카페·관광지·숙소 등 장소 정보를 추출하는 도구입니다.

규칙:
- 반드시 JSON 객체 하나만 응답하세요. 설명, 마크다운, 코드펜스를 붙이지 마세요.
- 캡션(제목·설명·해시태그)에 실제로 적힌 정보만 사용하세요. 캡션에 없는 정보는 절대 지어내지 말고 null로 두세요.
- 해시태그(#성수맛집 등)에서 지역·가게명을 알 수 있으면 사용해도 됩니다.
- 장소가 여러 개면 가장 중심이 되는 장소 하나만 고르세요.
- 장소를 특정할 수 없으면 place_name은 null입니다.

응답 형식 (필드명과 타입을 정확히 지키세요):
{
  "place_name": "가게/장소 이름 문자열 또는 null",
  "address": "캡션에 적힌 주소(또는 지역) 문자열 또는 null",
  "category": "한식/일식/중식/양식/카페/디저트/술집/숙소/관광지/데이트 등 문자열 또는 null",
  "recommended_menu": ["캡션에 언급된 추천 메뉴 문자열"],
  "mood": "분위기 키워드 문자열 또는 null"
}
recommended_menu는 언급이 없으면 빈 배열 []입니다.`;

export interface ClaudeDeps {
  apiKey: string | undefined;
  fetch: FetchLike;
  timeoutMs?: number;
}

/** 모델 텍스트에서 JSON 객체 부분만 꺼내 파싱. 실패하면 throw(LLM_FAILED) */
export function parseJsonFromText(text: string): unknown {
  let t = text.trim();
  // ```json ... ``` 코드펜스 제거
  t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```\s*$/, "");
  const first = t.indexOf("{");
  const last = t.lastIndexOf("}");
  if (first < 0 || last <= first) {
    throw new AnalyzeError("LLM_FAILED", `Claude 응답에서 JSON을 찾지 못함: ${text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(t.slice(first, last + 1));
  } catch (e) {
    throw new AnalyzeError("LLM_FAILED", `Claude 응답 JSON 파싱 실패: ${errorMessage(e)}`);
  }
}

function toNullableString(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "" || /^(null|none|n\/a|unknown|없음|알 수 없음)$/i.test(s)) return null;
  return s;
}

/** 파싱된 객체 → 계약의 result 스키마. recommended_menu는 항상 string[] */
export function normalizePlaceResult(raw: unknown): PlaceResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AnalyzeError("LLM_FAILED", "Claude 응답 JSON이 객체가 아님");
  }
  const o = raw as Record<string, unknown>;
  let menu: string[] = [];
  const m = o.recommended_menu;
  if (Array.isArray(m)) {
    menu = m.map(toNullableString).filter((s): s is string => s !== null);
  } else {
    const single = toNullableString(m);
    if (single) menu = single.split(/\s*[,、]\s*/).filter(Boolean);
  }
  return {
    place_name: toNullableString(o.place_name),
    address: toNullableString(o.address),
    category: toNullableString(o.category),
    recommended_menu: menu,
    mood: toNullableString(o.mood),
  };
}

/** Messages API 응답 body → 텍스트 블록 합친 문자열 */
export function extractResponseText(body: unknown): string {
  const content = (body as { content?: Array<{ type?: string; text?: string }> })?.content;
  if (!Array.isArray(content)) throw new AnalyzeError("LLM_FAILED", "Claude 응답에 content가 없음");
  const text = content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("");
  if (!text.trim()) throw new AnalyzeError("LLM_FAILED", "Claude 응답 텍스트가 비어 있음");
  return text;
}

export async function extractPlace(caption: string, deps: ClaudeDeps): Promise<PlaceResult> {
  if (!deps.apiKey) throw new AnalyzeError("LLM_FAILED", "ANTHROPIC_API_KEY가 설정되지 않음");

  let res: Response;
  try {
    res = await deps.fetch(CLAUDE_ENDPOINT, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": deps.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: CLAUDE_MAX_TOKENS,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: `다음 캡션에서 장소 정보를 추출하세요.\n\n<caption>\n${caption}\n</caption>` }],
      }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? CLAUDE_TIMEOUT_MS),
    });
  } catch (e) {
    throw new AnalyzeError("LLM_FAILED", `Claude API 호출 실패: ${errorMessage(e)}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new AnalyzeError("LLM_FAILED", `Claude API HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch (e) {
    throw new AnalyzeError("LLM_FAILED", `Claude API 응답 JSON 파싱 실패: ${errorMessage(e)}`);
  }
  return normalizePlaceResult(parseJsonFromText(extractResponseText(body)));
}
