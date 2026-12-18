import assert from "node:assert/strict";
import { test } from "node:test";
import { providers } from "@/lib/campaigns";
import { rateLimits } from "@/lib/rate-limits";

const { perMinute, atOnce, unpublished } = rateLimits;

test("every provider has its rate limit listed once, or is named as not publishing one", () => {
  const listed = [...perMinute, ...atOnce, ...unpublished].map((r) => r.provider).sort();
  assert.deepEqual(listed, providers.map((p) => p.id).sort());
});

test("each per-minute figure is the printed one, times 60 when the page prints it per second", () => {
  for (const r of perMinute)
    for (const limit of [r.first, r.top]) {
      const printed = Number(/[\d,]+/.exec(limit.printed)?.[0].replaceAll(",", ""));
      const perSecond = /QPS|RPS|second|\/ sec/.test(limit.printed);
      assert.ok(perSecond || /minute|RPM|\/ min/.test(limit.printed), `${r.provider} names a unit`);
      assert.equal(limit.perMinute, printed * (perSecond ? 60 : 1), `${r.provider}, ${limit.plan}`);
    }
});

test("rows run from the highest plan down, and no plan is below the first one", () => {
  for (const [i, r] of perMinute.entries()) {
    assert.ok(r.top.perMinute >= r.first.perMinute, r.provider);
    assert.ok(i === 0 || (perMinute[i - 1]?.top.perMinute ?? 0) >= r.top.perMinute, r.provider);
  }
});
