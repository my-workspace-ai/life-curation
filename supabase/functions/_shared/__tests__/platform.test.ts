import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPlatform } from "../platform.ts";

const ID = "dQw4w9WgXcQ";

test("YouTube shorts / youtu.be / watch / m.youtube", () => {
  assert.deepEqual(detectPlatform(`https://youtube.com/shorts/${ID}?si=abc`), {
    platform: "youtube",
    url: `https://www.youtube.com/shorts/${ID}`,
    id: ID,
  });
  assert.deepEqual(detectPlatform(`https://www.youtube.com/shorts/${ID}/`)?.url, `https://www.youtube.com/shorts/${ID}`);
  assert.deepEqual(detectPlatform(`https://youtu.be/${ID}?si=xyz&t=3`), {
    platform: "youtube",
    url: `https://www.youtube.com/watch?v=${ID}`,
    id: ID,
  });
  assert.equal(detectPlatform(`https://www.youtube.com/watch?v=${ID}&feature=share`)?.url, `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(detectPlatform(`https://m.youtube.com/watch?v=${ID}`)?.id, ID);
  assert.equal(detectPlatform(`https://m.youtube.com/shorts/${ID}`)?.url, `https://www.youtube.com/shorts/${ID}`);
  assert.equal(detectPlatform(`  http://youtu.be/${ID}  `)?.id, ID);
});

test("YouTube 잘못된 형식은 null", () => {
  assert.equal(detectPlatform("https://www.youtube.com/"), null);
  assert.equal(detectPlatform("https://www.youtube.com/watch?v=short"), null);
  assert.equal(detectPlatform("https://www.youtube.com/@channel"), null);
});

test("TikTok www / m / 단축 URL", () => {
  assert.deepEqual(detectPlatform("https://www.tiktok.com/@foodie/video/7300000000000000000?is_from_webapp=1&sender_device=pc"), {
    platform: "tiktok",
    url: "https://www.tiktok.com/@foodie/video/7300000000000000000",
    id: "7300000000000000000",
  });
  assert.equal(
    detectPlatform("https://m.tiktok.com/@foodie/video/7300000000000000000")?.url,
    "https://www.tiktok.com/@foodie/video/7300000000000000000",
  );
  assert.deepEqual(detectPlatform("https://vm.tiktok.com/ZMabc123/"), {
    platform: "tiktok",
    url: "https://vm.tiktok.com/ZMabc123/",
    id: null,
  });
  assert.equal(detectPlatform("https://vt.tiktok.com/ZSxyz/?k=1")?.url, "https://vt.tiktok.com/ZSxyz/");
  assert.equal(detectPlatform("https://www.tiktok.com/t/ZT8abc/")?.url, "https://www.tiktok.com/t/ZT8abc/");
  assert.equal(detectPlatform("https://www.tiktok.com/@foodie"), null);
  assert.equal(detectPlatform("https://vm.tiktok.com/"), null);
});

test("Instagram reel / reels / p, 쿼리 제거", () => {
  assert.deepEqual(detectPlatform("https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=MWx0eHh"), {
    platform: "instagram",
    url: "https://www.instagram.com/reel/C1a2B3c4D5e/",
    id: "C1a2B3c4D5e",
  });
  assert.equal(detectPlatform("https://instagram.com/reels/C1a2B3c4D5e")?.url, "https://www.instagram.com/reel/C1a2B3c4D5e/");
  assert.equal(detectPlatform("https://www.instagram.com/p/Cxyz_-9/?utm_source=ig_web_copy_link")?.url, "https://www.instagram.com/p/Cxyz_-9/");
  assert.equal(detectPlatform("https://www.instagram.com/someuser/reel/C1a2B3c4D5e/")?.url, "https://www.instagram.com/reel/C1a2B3c4D5e/");
  assert.equal(detectPlatform("https://www.instagram.com/someuser/"), null);
});

test("Instagram /share/: 원본 경로 유지 (토큰은 shortcode가 아님)", () => {
  assert.deepEqual(detectPlatform("https://www.instagram.com/share/reel/BAgdA1Xy2Z3/?igsh=x"), {
    platform: "instagram",
    url: "https://www.instagram.com/share/reel/BAgdA1Xy2Z3/",
    id: null,
  });
  assert.equal(detectPlatform("https://instagram.com/share/p/Tok_en-1")?.url, "https://www.instagram.com/share/p/Tok_en-1/");
  assert.equal(detectPlatform("https://www.instagram.com/share/Tok3n/")?.url, "https://www.instagram.com/share/Tok3n/");
  assert.equal(detectPlatform("https://www.instagram.com/share/"), null);
  assert.equal(detectPlatform("https://www.instagram.com/share/a/b/c/"), null);
});

test("지원하지 않는 URL은 null", () => {
  assert.equal(detectPlatform("https://naver.me/abc"), null);
  assert.equal(detectPlatform("not a url"), null);
  assert.equal(detectPlatform("ftp://youtube.com/shorts/" + ID), null);
  assert.equal(detectPlatform("https://notyoutube.com/shorts/" + ID), null);
  assert.equal(detectPlatform(""), null);
});
