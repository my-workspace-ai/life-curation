// 테스트용 ES256 토큰 발급기와 가짜 JWKS
import { generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

export function b64url(v: string | Uint8Array): string {
  return Buffer.from(v as string).toString("base64url");
}

export interface TestKey {
  kid: string;
  privateKey: KeyObject;
  jwk: Record<string, unknown>;
}

export function testKey(kid: string): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pub = publicKey.export({ format: "jwk" });
  return { kid, privateKey, jwk: { ...pub, kid, alg: "ES256", use: "sig", key_ops: ["verify"], ext: true } };
}

export function signJwt(key: TestKey, payload: Record<string, unknown>, header: Record<string, unknown> = {}): string {
  const data = `${b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid: key.kid, ...header }))}.${b64url(JSON.stringify(payload))}`;
  return `${data}.${b64url(sign("sha256", Buffer.from(data), { key: key.privateKey, dsaEncoding: "ieee-p1363" }))}`;
}

/** Supabase Auth access token 모양 */
export function claims(supabaseUrl: string, sub: string, nowMs: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(nowMs / 1000);
  return { iss: `${supabaseUrl}/auth/v1`, aud: "authenticated", role: "authenticated", sub, iat: now, exp: now + 3600, is_anonymous: false, ...over };
}
