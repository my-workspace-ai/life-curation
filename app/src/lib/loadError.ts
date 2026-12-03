/**
 * 목록을 읽지 못했을 때 보여 줄 문구 — 순수 함수 (Node 테스트용).
 * 원문은 로그에만 남긴다. 토큰을 갱신하지 못한 채 요청하면 서버가 permission denied 로 답하므로 연결 문제로 안내한다.
 */
export function loadErrorText(raw: string): string {
  return /fetch failed|network|connection|timed? ?out|abort|permission denied|JWT expired/i.test(raw)
    ? '인터넷 연결을 확인해 주세요. 연결되면 다시 불러와요.'
    : raw;
}
