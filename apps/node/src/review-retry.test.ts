import { expect, it } from "vitest";
import { ReviewRetry } from "./review-retry.js";

it("backs off failed reviews and stops after the fourth failure", () => {
  const retry = new ReviewRetry();
  const key = "task:commit:review";
  expect(retry.canAttempt(key, 0)).toBe(true);
  expect(retry.failed(key, 0)).toBe(false);
  expect(retry.canAttempt(key, 2999)).toBe(false);
  expect(retry.canAttempt(key, 3000)).toBe(true);
  expect(retry.failed(key, 3000)).toBe(false);
  expect(retry.canAttempt(key, 8999)).toBe(false);
  expect(retry.canAttempt(key, 9000)).toBe(true);
  expect(retry.failed(key, 9000)).toBe(false);
  expect(retry.canAttempt(key, 20999)).toBe(false);
  expect(retry.canAttempt(key, 21000)).toBe(true);
  expect(retry.failed(key, 21000)).toBe(true);
  expect(retry.canAttempt(key, 999999)).toBe(false);
  expect(retry.canAttempt("task:new-commit:review", 21000)).toBe(true);
  expect(retry.canAttempt("another-task:commit:review", 21000)).toBe(true);
  retry.retain(new Set());
  expect(retry.canAttempt(key, 21000)).toBe(true);
});
