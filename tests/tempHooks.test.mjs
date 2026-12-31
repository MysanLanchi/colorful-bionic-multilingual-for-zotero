import test from "node:test";
import assert from "node:assert/strict";
import { TemporaryHookRegistry } from "../src/reader/tempHooks.ts";

test("TempHooks: clean install and restore for inherited Map.get and Set.add without mutating global prototypes", () => {
  const mapGetBefore = Map.prototype.get;
  const setAddBefore = Set.prototype.add;
  const reg = new TemporaryHookRegistry("test-owner");

  const map = new Map([["display", { value: 42 }]]);
  const set = new Set();

  let getIntercepts = 0;
  let addIntercepts = 0;

  assert.equal(
    reg.install(map, "get", (orig, isActive) => function (k) {
      if (isActive()) getIntercepts++;
      return orig.apply(this, [k]);
    }),
    true,
  );
  assert.equal(
    reg.install(set, "add", (orig, isActive) => function (v) {
      if (isActive()) addIntercepts++;
      return orig.apply(this, [v]);
    }),
    true,
  );

  // Global prototypes untouched
  assert.equal(Map.prototype.get, mapGetBefore);
  assert.equal(Set.prototype.add, setAddBefore);

  // Idempotent double-hook refused
  assert.equal(
    reg.install(map, "get", (orig) => orig),
    false,
  );

  assert.deepEqual(map.get("display"), { value: 42 });
  set.add("task1");
  assert.equal(getIntercepts, 1);
  assert.equal(addIntercepts, 1);

  const summary = reg.restoreAll();
  assert.equal(summary.restored, 2);
  assert.equal(summary.preservedForeign, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(map, "get"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(set, "add"), false);
  assert.equal(map.get("display").value, 42);
  assert.equal(getIntercepts, 1);
});

test("TempHooks: foreign wrapper on _intentStates.get is preserved and our wrapper becomes passthrough", () => {
  const reg = new TemporaryHookRegistry("test-owner");
  const intentStates = new Map([["display", { renderTasks: new Set() }]]);
  let ourCalls = 0;
  let foreignCalls = 0;

  reg.install(intentStates, "get", (orig, isActive) => function (k) {
    if (isActive()) ourCalls++;
    return orig.apply(this, [k]);
  });

  // Third-party plugin wraps on top of us!
  const ourHook = intentStates.get;
  const foreignHook = function (k) {
    foreignCalls++;
    return ourHook.call(this, k);
  };
  intentStates.get = foreignHook;

  const summary = reg.restoreAll();
  assert.equal(summary.restored, 0);
  assert.equal(summary.preservedForeign, 1);
  assert.equal(reg.preservedForeignHooks, 1);
  // Outer foreign hook MUST NOT be overwritten!
  assert.equal(intentStates.get, foreignHook);

  intentStates.get("display");
  assert.equal(foreignCalls, 1);
  assert.equal(ourCalls, 0); // Our hook stayed strictly inactive (passthrough)
});

test("TempHooks: foreign wrapper on renderTasks.add is preserved and our wrapper becomes passthrough", () => {
  const reg = new TemporaryHookRegistry("test-owner");
  const renderTasks = new Set();
  let ourCalls = 0;
  let foreignCalls = 0;

  reg.install(renderTasks, "add", (orig, isActive) => function (t) {
    if (isActive()) ourCalls++;
    return orig.apply(this, [t]);
  });

  const ourHook = renderTasks.add;
  const foreignHook = function (t) {
    foreignCalls++;
    return ourHook.call(this, t);
  };
  renderTasks.add = foreignHook;

  const summary = reg.restoreAll();
  assert.equal(summary.restored, 0);
  assert.equal(summary.preservedForeign, 1);
  assert.equal(renderTasks.add, foreignHook);

  renderTasks.add({ id: "task-2" });
  assert.equal(foreignCalls, 1);
  assert.equal(ourCalls, 0);
  assert.equal(renderTasks.size, 1);
});

test("TempHooks: own-property restoration puts original function back intact", () => {
  const reg = new TemporaryHookRegistry("test-owner");
  const customGet = function (k) {
    return `custom:${k}`;
  };
  const target = { get: customGet };

  reg.install(target, "get", (orig) => function (k) {
    return orig.call(this, k);
  });
  assert.notEqual(target.get, customGet);

  const summary = reg.restoreAll();
  assert.equal(summary.restored, 1);
  assert.equal(target.get, customGet);
  assert.equal(target.get("x"), "custom:x");
});
