import { test } from "node:test";
import assert from "node:assert/strict";
import { taskSchema } from "../src/core/schema.ts";
import type { Task, ToolOutcome } from "../src/core/types.ts";
import { checkWindow, describeKeySet, gradeOnWindow, keySetSchema, resolveKeySet, retrievalOnWindow, windowKeys, type KeySet, type Window } from "./window-keys.ts";

const task = (id: string, version: string): Task => taskSchema.parse({
  id,
  track: "scrape",
  family: "package-version",
  instruction: "Read this project page. Return JSON with the latest stable release as string field \"version\".",
  input: { track: "scrape", url: `https://pypi.org/project/${id}/` },
  expected: [{ kind: "version", name: "version", value: version }],
  source: { kind: "authoritative", source: "test", checkedAt: "2026-10-19T00:00:00.000Z" },
  site: "pypi.org",
});
const page = (markdown: string): ToolOutcome => ({ kind: "ok", data: { track: "scrape", markdown, finalUrl: "https://pypi.org/project/x/" }, ms: 10, billing: { usd: 0, basis: "reported", credits: 0 } });
const at = (iso: string) => () => new Date(iso);

const frozen = [task("click", "8.5.0"), task("typer", "0.29.0"), task("attrs", "25.4.0")];
const live: Record<string, string> = { click: "8.5.1", attrs: "25.4.0" };
const resolver = async (t: Task): Promise<Task> => {
  if (t.id === "typer") throw new Error("Project page does not expose latest version");
  return { ...t, expected: [{ kind: "version", name: "version", value: live[t.id]! }] };
};
const set = (phase: "open" | "close", when: string): Promise<KeySet> => resolveKeySet({ tasks: frozen, resolver, phase, campaign: "c1", keysFrozen: "2026-10-19", now: at(when) });

test("a resolved key replaces only expected; a failure keeps the frozen key with its reason", async () => {
  const open = keySetSchema.parse(await set("open", "2026-12-20T10:00:00Z"));
  assert.deepEqual(open.tasks.click, { source: "live", expected: [{ kind: "version", name: "version", value: "8.5.1" }], reason: null, moved: true });
  assert.equal(open.tasks.attrs!.moved, false);
  assert.equal(open.tasks.typer!.source, "frozen");
  assert.match(open.tasks.typer!.reason!, /^not resolved: Project page/);
  assert.deepEqual(describeKeySet(open, frozen.map((t) => t.id)), { tasks: 3, live: 2, moved: 1, frozen: [{ taskId: "typer", reason: open.tasks.typer!.reason! }] });
});

test("a resolution that changes the question keeps the frozen key", async () => {
  const reworded = async (t: Task): Promise<Task> => ({ ...t, instruction: `${t.instruction} For fiscal 2026.`, expected: [{ kind: "version", name: "version", value: "9.9.9" }] });
  const open = await resolveKeySet({ tasks: [frozen[0]!], resolver: reworded, phase: "open", campaign: "c1", keysFrozen: "2026-10-19" });
  assert.equal(open.tasks.click!.source, "frozen");
  assert.deepEqual(open.tasks.click!.expected, frozen[0]!.expected);
});

test("the window must enclose the run, for the same campaign and every task", async () => {
  const window: Window = { open: await set("open", "2026-12-20T10:00:00Z"), close: await set("close", "2026-12-20T12:00:00Z") };
  const run = { campaign: "c1", taskIds: frozen.map((t) => t.id), firstCallAt: "2026-12-20T10:05:00Z", lastCallAt: "2026-12-20T11:50:00Z" };
  assert.deepEqual(checkWindow(window, run), []);
  assert.match(checkWindow(window, { ...run, firstCallAt: "2026-12-20T09:59:00Z" }).join(), /opening set .* is not before the first call/);
  assert.match(checkWindow(window, { ...run, lastCallAt: "2026-12-20T12:01:00Z" }).join(), /closing set .* is not after the last call/);
  assert.match(checkWindow(window, { ...run, campaign: "c2" }).join(), /is for c1, not c2/);
  assert.match(checkWindow(window, { ...run, taskIds: [...run.taskIds, "extra"] }).join(), /lacks 1 tasks, first extra/);
  assert.match(checkWindow({ open: window.close, close: window.open }, run).join(), /not an opening and a closing set/);
});

test("a set that failed to resolve a task never lets the frozen key back in", async () => {
  const failing = async (): Promise<Task> => { throw new Error("fetch failed"); };
  const live = await set("open", "2026-12-20T10:00:00Z");
  const dead = await resolveKeySet({ tasks: frozen, resolver: failing, phase: "close", campaign: "c1", keysFrozen: "2026-10-19" });
  const click = frozen[0]!;
  for (const window of [{ open: live, close: dead }, { open: dead, close: live }]) {
    assert.equal(gradeOnWindow(click, { version: "8.5.1" }, true, window).success, true);
    assert.equal(gradeOnWindow(click, { version: "8.5.0" }, true, window).success, false);
  }
  assert.equal(gradeOnWindow(click, { version: "8.5.0" }, true, { open: dead, close: dead }).success, true, "with no live key the frozen one decides");
});

test("an answer passes on the opening or the closing key, and the frozen grade stays available", async () => {
  const open = await set("open", "2026-12-20T10:00:00Z");
  live.click = "8.5.2"; // a release lands mid-run
  const close = await set("close", "2026-12-20T12:00:00Z");
  live.click = "8.5.1";
  const window: Window = { open, close };
  const click = frozen[0]!;
  assert.equal(windowKeys(click, window).length, 2);
  assert.deepEqual(gradeOnWindow(click, { version: "8.5.1" }, true, window), { success: true, fields: [{ name: "version", pass: true, got: "8.5.1", note: "normalized comparison" }], passedOn: "open", keyMoved: true });
  assert.equal(gradeOnWindow(click, { version: "8.5.2" }, true, window).passedOn, "close");
  assert.equal(gradeOnWindow(click, { version: "8.5.0" }, true, window).success, false, "the frozen key is not part of the window once it moved");
  assert.equal(gradeOnWindow(click, { version: "8.5.1" }, false, window).success, false, "an unparsed answer never passes");
  const attrs = frozen[2]!;
  assert.equal(windowKeys(attrs, window).length, 1);
  assert.equal(gradeOnWindow(attrs, { version: "25.4.0" }, true, window).keyMoved, false);
  assert.equal(retrievalOnWindow(click, [page("Release 8.5.2 is out")], window), true);
  assert.equal(retrievalOnWindow(click, [page("Release 8.5.0 only")], window), false);
});
