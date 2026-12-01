// 썸네일 복사: 플랫폼 CDN(만료되는 서명 URL) → Supabase Storage `thumbnails` 버킷 (계약 "저장 > 썸네일 복사").
// 허용 호스트만, 리다이렉트 불허, 5초, image/jpeg|png|webp, 2MB 이하.
import { DEFAULT_TIMEOUT_MS, errorName, redact, safeDetail } from "./types.ts";
import type { FetchLike } from "./types.ts";
import { SaveStepError, authHeaders, supabaseFetch } from "./supabase.ts";
import type { SupabaseCtx } from "./supabase.ts";
import { THUMBNAIL_BUCKET } from "./posts.ts";

/** 이 호스트이거나 하위 도메인이면 허용 */
export const THUMBNAIL_ALLOWED_HOSTS: readonly string[] = [
  "i.ytimg.com",
  "cdninstagram.com",
  "fbcdn.net",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
];

export const THUMBNAIL_TIMEOUT_MS = 5_000;
export const UPLOAD_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
/** 버킷 file_size_limit(2097152)와 같다 */
export const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;

export const THUMBNAIL_MIME_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** hostname === h || hostname.endsWith("." + h) */
export function isAllowedThumbnailHost(hostname: string, allowed: readonly string[] = THUMBNAIL_ALLOWED_HOSTS): boolean {
  const host = hostname.toLowerCase();
  return allowed.some((h) => host === h || host.endsWith("." + h));
}

/** https + 기본 포트 + 계정 정보 없음 + 허용 호스트 */
export function isAllowedThumbnailUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === "https:" && u.port === "" && !u.username && !u.password && isAllowedThumbnailHost(u.hostname);
}

/** Content-Type 헤더 → 허용 MIME (파라미터 제거, 소문자). 허용 밖이면 null */
export function thumbnailMime(contentType: string | null): string | null {
  if (!contentType) return null;
  const mime = contentType.split(";")[0].trim().toLowerCase();
  return mime in THUMBNAIL_MIME_EXT ? mime : null;
}

/** 본문을 최대 max 바이트까지만 읽는다. 넘으면 throw (나머지는 버림) */
export async function readLimited(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > max) throw new SaveStepError("thumbnail", `썸네일이 ${max}바이트를 넘음`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new SaveStepError("thumbnail", `썸네일이 ${max}바이트를 넘음`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export interface DownloadedThumbnail {
  bytes: Uint8Array;
  mime: string;
  ext: string;
}

/** CDN에서 썸네일을 받는다. 규칙을 어기면 SaveStepError("thumbnail") */
export async function downloadThumbnail(
  url: string,
  fetch: FetchLike,
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<DownloadedThumbnail> {
  if (!isAllowedThumbnailUrl(url)) {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch { /* 해석 불가 */ }
    throw new SaveStepError("thumbnail", "허용하지 않는 썸네일 호스트", redact(JSON.stringify(host)));
  }
  const max = opts.maxBytes ?? THUMBNAIL_MAX_BYTES;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      redirect: "error", // 허용 호스트 밖으로 끌려가지 않게
      headers: { Accept: "image/jpeg, image/png, image/webp" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? THUMBNAIL_TIMEOUT_MS),
    });
  } catch (e) {
    throw new SaveStepError("thumbnail", `썸네일 다운로드 실패 (${errorName(e)})`, safeDetail(e));
  }
  const discard = () => res.body?.cancel().catch(() => {});
  // redirect:"error"를 지키지 않는 런타임(또는 가짜 fetch) 대비: 3xx·redirected 도 실패
  if (res.redirected || (res.status >= 300 && res.status < 400)) {
    await discard();
    throw new SaveStepError("thumbnail", `썸네일 리다이렉트 불허 (HTTP ${res.status})`);
  }
  if (res.status !== 200) {
    await discard();
    throw new SaveStepError("thumbnail", `썸네일 HTTP ${res.status}`);
  }
  const mime = thumbnailMime(res.headers.get("content-type"));
  if (!mime) {
    await discard();
    throw new SaveStepError("thumbnail", "썸네일 MIME 불허", redact(JSON.stringify(res.headers.get("content-type"))));
  }
  const declared = res.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > max) {
    await discard();
    throw new SaveStepError("thumbnail", `썸네일이 ${max}바이트를 넘음 (content-length ${declared.trim()})`);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readLimited(res, max);
  } catch (e) {
    if (e instanceof SaveStepError) throw e;
    throw new SaveStepError("thumbnail", `썸네일 본문 읽기 실패 (${errorName(e)})`, safeDetail(e));
  }
  if (bytes.byteLength === 0) throw new SaveStepError("thumbnail", "썸네일 본문이 비어 있음");
  return { bytes, mime, ext: THUMBNAIL_MIME_EXT[mime] };
}

/** Storage 업로드 → 버킷 안 경로 {user_id}/{uuid}.{ext}. 실패하면 SaveStepError("upload") */
export async function uploadThumbnail(
  ctx: SupabaseCtx,
  userId: string,
  thumb: DownloadedThumbnail,
  uuid: string = crypto.randomUUID(),
  timeoutMs = UPLOAD_TIMEOUT_MS,
): Promise<string> {
  const path = `${userId}/${uuid}.${thumb.ext}`;
  await supabaseFetch("upload", "Storage 업로드", ctx, `${ctx.url}/storage/v1/object/${THUMBNAIL_BUCKET}/${path}`, {
    method: "POST",
    headers: authHeaders(ctx, { "Content-Type": thumb.mime, "Cache-Control": "max-age=31536000" }),
    // ArrayBuffer 로 넘긴다 (Uint8Array<ArrayBufferLike> 는 최신 TS lib 에서 BodyInit 타입 오류)
    body: thumb.bytes.buffer.slice(thumb.bytes.byteOffset, thumb.bytes.byteOffset + thumb.bytes.byteLength) as ArrayBuffer,
    signal: AbortSignal.timeout(timeoutMs),
  }).then((res) => res.body?.cancel());
  return path;
}

/**
 * 다운로드 + 업로드. budget(maxMs)가 각 단계 타임아웃을 정한다 (전체 마감 deadline.ts).
 * 업로드 차례에 시간이 모자라면(budget → null) 업로드하지 않고 SaveStepError("upload").
 */
export async function copyThumbnail(
  ctx: SupabaseCtx,
  userId: string,
  url: string,
  budget: (maxMs: number) => number | null = (ms) => ms,
): Promise<string> {
  const downloadMs = budget(THUMBNAIL_TIMEOUT_MS);
  if (downloadMs === null) throw new SaveStepError("thumbnail", "시간 부족으로 썸네일 복사 건너뜀");
  const thumb = await downloadThumbnail(url, ctx.fetch, { timeoutMs: downloadMs });
  const uploadMs = budget(UPLOAD_TIMEOUT_MS);
  if (uploadMs === null) throw new SaveStepError("upload", "시간 부족으로 썸네일 업로드 건너뜀");
  return await uploadThumbnail(ctx, userId, thumb, crypto.randomUUID(), uploadMs);
}

/** 저장에 쓰이지 않은 업로드 파일 정리 (best-effort, 실패하면 SaveStepError("cleanup")) */
export async function deleteThumbnail(ctx: SupabaseCtx, path: string, timeoutMs = UPLOAD_TIMEOUT_MS): Promise<void> {
  const res = await supabaseFetch("cleanup", "Storage 삭제", ctx, `${ctx.url}/storage/v1/object/${THUMBNAIL_BUCKET}/${path}`, {
    method: "DELETE",
    headers: authHeaders(ctx),
    signal: AbortSignal.timeout(timeoutMs),
  });
  await res.body?.cancel();
}
