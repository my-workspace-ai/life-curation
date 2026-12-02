// 투표 링크로 공개되는 글자 검사. SQL poll_text_is_unsafe·poll_clean_text 와 같은 범위를 검사한다 (20261202200000_prompt_polls.sql).
// 제어 문자, 보이지 않는 글자, 글자 방향을 바꾸는 문자, 특이한 공백, 세 개 이상 겹친 결합 문자는 이름을 속이거나 화면을 깨뜨릴 수 있으므로 막는다.
// 이모지 표시에 필요한 U+FE0F 는 허용한다.
const HIDDEN =
  "\\u0001-\\u001F\\u007F-\\u00A0\\u00AD\\u034F\\u061C\\u115F\\u1160\\u1680\\u17B4\\u17B5\\u180B-\\u180F\\u2000-\\u200F\\u2028-\\u202F\\u205F-\\u206F" +
  "\\u2800\\u3000\\u3164\\uFE00-\\uFE0E\\uFEFF\\uFFA0\\uFFF0-\\uFFFB\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}";
const COMBINING = "\\u0300-\\u036F\\u0483-\\u0489\\u0591-\\u05BD\\u0610-\\u061A\\u064B-\\u065F\\u0E31\\u0E34-\\u0E3A\\u0E47-\\u0E4E\\u1AB0-\\u1AFF\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\uFE20-\\uFE2F";
const UNSAFE_RE = new RegExp(`[\\u0000${HIDDEN}]|[${COMBINING}]{3,}`, "u");
const HIDDEN_RE = new RegExp(`[\\u0000${HIDDEN}]+`, "gu");
const STACK_RE = new RegExp(`[${COMBINING}]{3,}`, "gu");

export const isUnsafeText = (s: string): boolean => UNSAFE_RE.test(s);

/** 위 글자를 공백으로 바꾸고(겹친 결합 문자는 지움) 앞뒤를 다듬는다. 남는 글자가 없으면 null */
export function cleanText(s: string | null): string | null {
  if (s === null) return null;
  const t = s.normalize("NFC").replace(HIDDEN_RE, " ").replace(STACK_RE, "").trim();
  return t === "" ? null : t;
}
