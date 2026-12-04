// 전용 시크릿 헤더 비교 (friend-alerts, parking-sync 공용)

/** 길이와 내용이 다른 시각에 끝나지 않게 해시끼리 비교한다 */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
