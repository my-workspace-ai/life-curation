import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYZE_DEADLINE_MS, MIN_STEP_MS, NO_DEADLINE, createDeadline } from "../deadline.ts";

test("createDeadline: budget = min(기본값, 남은 시간 - 예약), 최소 단계 시간 미만이면 null", () => {
  const t = { ms: 1_000 };
  const d = createDeadline(() => t.ms);
  assert.equal(d.remaining(), ANALYZE_DEADLINE_MS);
  assert.equal(d.budget(5_000), 5_000);
  t.ms += ANALYZE_DEADLINE_MS - 3_000; // 남은 3초
  assert.equal(d.budget(5_000), 3_000);
  assert.equal(d.budget(5_000, 1_000), 2_000);
  assert.equal(d.budget(5_000, 3_000 - MIN_STEP_MS + 1), null);
  t.ms += 10_000; // 마감 지남
  assert.equal(d.remaining(), 0);
  assert.equal(d.budget(5_000), null);
});

test("NO_DEADLINE: 항상 기본값", () => {
  assert.equal(NO_DEADLINE.budget(7_000), 7_000);
  assert.equal(NO_DEADLINE.budget(7_000, 99_999), 7_000);
});
