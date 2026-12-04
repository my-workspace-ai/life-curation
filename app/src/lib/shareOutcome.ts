/**
 * 공유 창의 결과 (Node 테스트용). 닫았거나 열지 못했으면 false.
 * Android 는 닫은 것을 구분할 수 없어 항상 true 다.
 */
export async function wasShared(open: () => Promise<{ action: string }>): Promise<boolean> {
  try {
    return (await open()).action !== 'dismissedAction';
  } catch {
    console.log('[share] failed');
    return false;
  }
}
