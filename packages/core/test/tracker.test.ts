import { test } from "node:test";
import { strict as assert } from "node:assert";
import { RequestTracker, createEvent } from "../src/index.ts";

test("tracker: pending resolves by requestId; unknown ids are ignored", () => {
  const t = new RequestTracker();
  t.add("body", [{ id: "r1", name: "lua" }]);
  assert.equal(t.resolved(), false);

  assert.equal(
    t.handleResponse(createEvent("request.completed", "body", { result: "ok" }, { requestId: "x" })),
    undefined,
  );
  const matched = t.handleResponse(
    createEvent("request.completed", "body", { result: "ok" }, { requestId: "r1" }),
  );
  assert.equal(matched?.name, "lua");
  assert.equal(t.resolved(), true);
});

test("tracker: parkAll then ResolveLate is the only late path", () => {
  const t = new RequestTracker();
  t.add("body", [
    { id: "r1", name: "lua" },
    { id: "r2", name: "say" },
  ]);
  const parked = t.parkAll("input");
  assert.deepEqual(parked.map((p) => p.callId).sort(), ["r1", "r2"]);
  assert.equal(t.resolved(), true, "parked does not block");

  // A normal response no longer matches a parked call.
  assert.equal(
    t.handleResponse(createEvent("request.completed", "body", {}, { requestId: "r1" })),
    undefined,
  );
  const late = t.resolveLate(
    createEvent("request.completed", "body", { result: "late" }, { requestId: "r1" }),
  );
  assert.equal(late?.name, "lua");
  assert.equal(late?.parkCause, "input");
  assert.equal(
    t.resolveLate(createEvent("request.completed", "body", {}, { requestId: "r1" })),
    undefined,
  );
});

test("tracker: state round-trips pending and parked", () => {
  const t = new RequestTracker();
  t.add("body", [{ id: "r1", name: "lua" }, { id: "r2", name: "say" }]);
  t.parkAll("restart");
  const state = t.state();

  const t2 = new RequestTracker();
  t2.restore(state);
  assert.equal(t2.resolved(), true);
  assert.equal(
    t2.resolveLate(createEvent("request.completed", "body", {}, { requestId: "r2" }))?.name,
    "say",
  );
});
