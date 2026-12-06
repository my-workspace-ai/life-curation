/**
 * 요청(또는 외부 응답) 본문을 maxBytes까지만 읽는다. 넘으면 나머지를 받지 않고 null. 읽다가 끊기면 예외.
 * 바이트를 모두 모은 뒤 한 번에 글자로 바꾼다
 */
export async function readBodyText(req: Pick<Request, "headers" | "body">, maxBytes: number): Promise<string | null> {
  // content-length는 없거나 실제와 다를 수 있어 큰 값을 미리 거절할 때만 사용한다
  if (Number(req.headers.get("content-length") ?? "0") > maxBytes) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // 취소가 끝날 때까지 응답을 미루지 않는다
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}
