import assert from "node:assert/strict";
import test from "node:test";
import { fixture, stream } from "./helpers/api-fixture.mjs";

// The official service answers business code 11140 when it has restricted the
// account itself. Treating that like a transient 500 keeps round-robin landing
// on the dead account, which is exactly the "one banned account poisons every
// request" failure this suite locks down.
const restricted = () =>
  Response.json({ code: 11140, message: "account restricted" }, { status: 403 });

test("a restricted account is parked and the turn replays on a healthy one", async (t) => {
  // The fixture spreads round-robin over accounts a and b; a is the one the
  // official service has restricted, so the first turn must still succeed.
  const f = await fixture(t, async (url, options) => {
    const token = options?.headers?.Authorization ?? "";
    if (token.endsWith("private-token-a")) return restricted();
    return stream();
  });

  const response = await f.send();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.match(JSON.stringify(body), /private-reply/);

  const accounts = f.gateway.snapshot().accounts;
  const parked = accounts.find((row) => row.id === "a");
  assert.ok(parked.restrictedUntil > Date.now(), "受限账号应被标记为官方限制");
  assert.ok(parked.cooldownUntil > Date.now(), "受限账号应进入冷却");
  const healthy = accounts.find((row) => row.id === "b");
  assert.equal(healthy.cooldownUntil, 0, "正常账号不应被牵连");

  // Every later turn must skip a entirely: one restricted account may not keep
  // costing a failed upstream call per request.
  const before = f.calls.length;
  const next = await f.send();
  assert.equal(next.status, 200);
  const usedA = f.calls
    .slice(before)
    .some((call) => String(call.options?.headers?.Authorization).endsWith("private-token-a"));
  assert.equal(usedA, false, "冷却中的账号不应再被选中");
});

test("a restricted account with no alternative fails once and then stops being offered", async (t) => {
  const f = await fixture(t, async () => restricted());
  // Narrow the pool to a single account so no replay is possible.
  await f.gateway.stop();
  await f.gateway.saveConfig({
    ...f.gateway.snapshot().config,
    accounts: [{ provider: "workbuddy", id: "a" }],
  });
  await f.gateway.start();

  const first = await f.send();
  assert.equal(first.status, 403);
  const firstBody = await first.json();
  assert.match(JSON.stringify(firstBody), /upstream_account_restricted|官方限制/);

  const parked = f.gateway.snapshot().accounts.find((row) => row.id === "a");
  assert.ok(parked.cooldownUntil > Date.now(), "单账号受限后也应被摘除");

  const second = await f.send();
  assert.equal(second.status, 503);
  const secondBody = await second.json();
  assert.match(JSON.stringify(secondBody), /no_available_accounts/);
});

test("the parked state survives a restart so a banned account stays out of rotation", async (t) => {
  const f = await fixture(t, async (url, options) => {
    const token = options?.headers?.Authorization ?? "";
    if (token.endsWith("private-token-a")) return restricted();
    return stream();
  });
  await f.send();

  const parkedAt = f.gateway.snapshot().accounts.find((row) => row.id === "a")
    .cooldownUntil;
  assert.ok(parkedAt > Date.now());

  await f.gateway.stop();
  await f.gateway.init();
  const restored = f.gateway.snapshot().accounts.find((row) => row.id === "a");
  assert.ok(
    restored.cooldownUntil > Date.now(),
    "重启后受限账号仍应保持冷却",
  );
  assert.ok(restored.cooldownUntil <= Date.now() + 120 * 60000);
});
