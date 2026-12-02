/**
 * 리마인드 문구 — "과거의 나에게서 온 메모" 톤. 규칙 기반 템플릿 (LLM 호출 없음), 순수 함수 (Node 테스트용).
 * 규칙: docs/product/forgotten-revive.md 3절.
 */
import { deviceOffsetMinutes, localParts, parseIso } from './localDay.ts';
import type { ReminderPick } from './forgotten.ts';
import { ENDS_REASON_LABEL, monthDayLabel } from './placeDeadline.ts';

type JosaPair = readonly [withBatchim: string, withoutBatchim: string];
export const JOSA = {
  topic: ['은', '는'],
  subject: ['이', '가'],
  with: ['과', '와'],
} as const satisfies Record<string, JosaPair>;

/** 마지막 글자 받침에 맞춘 조사. 한글이 아니면 '은(는)'처럼 둘 다 적는다 */
export function withJosa(word: string, pair: JosaPair): string {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    return `${word}${(code - 0xac00) % 28 === 0 ? pair[1] : pair[0]}`;
  }
  return `${word}${pair[0]}(${pair[1]})`;
}

/** 지난 일수 → '5일 전' · '3주 전' · '2달 전' · '1년 전' (0일이면 '오늘') */
export function agoLabel(days: number): string {
  if (days <= 0) return '오늘';
  if (days < 7) return `${days}일 전`;
  if (days < 30) return `${Math.floor(days / 7)}주 전`;
  if (days < 365) return `${Math.floor(days / 30)}달 전`;
  return `${Math.floor(days / 365)}년 전`;
}

export type TimeOfDay = '새벽' | '아침' | '낮' | '저녁' | '밤';

/** 0~5시 새벽, 6~10시 아침, 11~16시 낮, 17~20시 저녁, 21~23시 밤 */
export function timeOfDay(hour: number): TimeOfDay {
  if (hour < 6) return '새벽';
  if (hour < 11) return '아침';
  if (hour < 17) return '낮';
  if (hour < 21) return '저녁';
  return '밤';
}

/** 13 → '낮 1시', 1 → '새벽 1시', 0 → '자정', 12 → '낮 12시' */
export function hourLabel(hour: number): string {
  if (hour === 0) return '자정';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${timeOfDay(hour)} ${h12}시`;
}

export type Season = '봄' | '여름' | '가을' | '겨울';

export function seasonOf(month: number): Season {
  if (month >= 3 && month <= 5) return '봄';
  if (month >= 6 && month <= 8) return '여름';
  if (month >= 9 && month <= 11) return '가을';
  return '겨울';
}

/** '서울 성동구' → '성동구' (장소 이름에 이미 들어 있으면 빈 문자열) */
function regionTail(region: string | null, placeName: string): string {
  if (!region) return '';
  const parts = region.split(' ');
  const tail = parts[parts.length - 1] ?? '';
  return tail && !placeName.includes(tail) ? tail : '';
}

/** 문자열 → 0 이상 정수 (같은 장소면 늘 같은 템플릿을 고르기 위함) */
export function stableHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export interface ReminderCopy {
  /** 첫 줄: '참, 3주 전에 저장한 성동구 ○○집은 아직 안 가셨네요' */
  headline: string;
  /** 둘째 줄 (저장 맥락): '11월 어느 새벽 1시의 당신이 저장한 곳이에요' */
  memo: string;
  /** 완료 알림 본문에 덧붙일 한 줄 (= headline) */
  notificationLine: string;
  /** 스크린 리더용 (두 줄을 이어 읽음) */
  a11yLabel: string;
}

function headlineFor(pick: ReminderPick): string {
  const c = pick.candidate;
  if (pick.reason === 'deadline' && pick.daysLeft !== null) {
    const when = pick.daysLeft === 0 ? '오늘' : pick.daysLeft === 1 ? '내일' : monthDayLabel(c.endsOn) ?? '곧';
    const label = c.endsReason ? ENDS_REASON_LABEL[c.endsReason] : '';
    // '성수 팝업 팝업'처럼 이름에 이미 있으면 붙이지 않는다
    const kind = label && !c.placeName.replace(/\s+/g, '').includes(label.replace(/\s+/g, '')) ? ` ${label}` : '';
    return `참, ${when} 끝나는 ${c.placeName}${kind}, 아직 안 가셨죠?`;
  }
  const ago = agoLabel(pick.daysSinceSaved);
  const where = pick.reason === 'region' ? regionTail(pick.sharedRegion, c.placeName) : '';
  const name = where ? `${where} ${c.placeName}` : c.placeName;
  return `참, ${ago}에 저장한 ${withJosa(name, JOSA.topic)} 아직 안 가셨네요`;
}

/** 저장 맥락 메모 후보: 시각 / 계절 / 같이 저장한 곳 (있을 때) */
export function memoOptions(pick: ReminderPick, offsetMinutes: number): string[] {
  const c = pick.candidate;
  const at = parseIso(c.savedAt);
  const out: string[] = [];
  if (at !== null) {
    const { month, hour } = localParts(at, offsetMinutes);
    out.push(`${month}월 어느 ${hourLabel(hour)}의 당신이 저장한 곳이에요`);
    out.push(`${seasonOf(month)}의 어느 ${timeOfDay(hour)}, 당신이 골라 둔 곳이에요`);
  }
  if (c.siblingNames.length > 0) {
    const first = c.siblingNames[0];
    const rest = c.siblingNames.length - 1;
    const who = rest > 0 ? `${first} 외 ${rest}곳` : first;
    out.push(`${withJosa(who, JOSA.with)} 같이 저장해 둔 곳이에요`);
  }
  if (out.length === 0) out.push('예전의 당신이 가 보고 싶다고 저장한 곳이에요');
  return out;
}

export function buildReminderCopy(pick: ReminderPick, now: Date, offsetMinutes: number = deviceOffsetMinutes(now)): ReminderCopy {
  const headline = headlineFor(pick);
  const options = memoOptions(pick, offsetMinutes);
  const memo = options[stableHash(pick.candidate.placeId) % options.length];
  return { headline, memo, notificationLine: headline, a11yLabel: `${headline}. ${memo}` };
}
