/** 링크·장소·좌표처럼 사용자의 내용이 들어가는 로그. 배포한 앱에서는 남기지 않는다 */
export function devLog(...args: unknown[]): void {
  if (__DEV__) console.log(...args);
}
