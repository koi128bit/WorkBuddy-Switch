import test from "node:test";
import assert from "node:assert/strict";
import { Login, officialLoginURL } from "../desktop/login.mjs";
import { parseAuth, mergeAuth } from "../desktop/auth.mjs";

const topLevelRequired = () => Response.json(
  { code: 10001, msg: "login auth route must be requested via top-level navigation" },
  { status: 400 },
);

test("a top-level navigation requirement selects the official desktop login and does not retry the route", async () => {
  let calls = 0;
  const login = new Login(async () => { calls++; return topLevelRequired(); });
  const ticket = await login.start();
  assert.equal(ticket.mode, "desktop");
  assert.equal(await login.poll(ticket.id), null);
  assert.equal(calls, 1);
  assert.equal(login.require(ticket.id).url, undefined);
  const store = { active: async () => null };
  assert.deepEqual(await login.desktopStatus(ticket.id, store), {
    done: false, mode: "desktop", account: null, expired: false,
  });
  store.active = async () => { throw new Error("invalid temporary file"); };
  assert.match((await login.desktopStatus(ticket.id, store)).readError, /读取/);
  login.cancel(ticket.id);
  await assert.rejects(login.desktopStatus(ticket.id, store), /过期/);
});

test("an unrelated HTTP error remains an error and does not authorize reading a desktop account", async () => {
  for (const [status, body] of [[400, { code: 10001, msg: "bad request" }], [403, {}]]) {
    const login = new Login(async () => Response.json(body, { status }));
    await assert.rejects(login.start(), new RegExp("HTTP " + status));
    assert.equal(login.ticket, null);
  }
});

test("a navigation requirement at either web polling step switches the active ticket and discards the web state", async () => {
  for (const atProfile of [false, true]) {
    const responses = [Response.json({ data: { state: "fixture-state" } })];
    if (atProfile) responses.push(Response.json({ data: { accessToken: "fixture-token" } }));
    responses.push(topLevelRequired());
    const login = new Login(async () => responses.shift());
    const ticket = await login.start();
    assert.equal(ticket.mode, "web");
    assert.equal(await login.poll(ticket.id), null);
    assert.equal(login.require(ticket.id).mode, "desktop");
    assert.equal(login.require(ticket.id).state, undefined);
    assert.equal(responses.length, 0);
  }
});

test("a cancelled poll cannot convert the next web login into a desktop login", async () => {
  let finish;
  const login = new Login(async (_, options) => options.method === "POST"
    ? Response.json({ data: { state: "fixture-state" } })
    : new Promise(resolve => { finish = resolve; }));
  const first = await login.start();
  const oldPoll = login.poll(first.id);
  login.cancel(first.id);
  const next = await login.start();
  finish(topLevelRequired());
  await assert.rejects(oldPoll, /过期/);
  assert.equal(login.require(next.id).state, "fixture-state");
});

test("client protected credentials are preserved and recognized without guessing decryption keys", () => {
  const wrapper = { $wbEncrypted: 1, envelope: "fixture-encrypted-field" };
  const raw = JSON.stringify({
    account: { uid: "a" },
    auth: { accessToken: wrapper },
  });
  assert.equal(parseAuth(raw).protectedToken, true);
  assert.equal(parseAuth(raw).token, "");
  assert.deepEqual(JSON.parse(mergeAuth(null, raw)).auth.accessToken, wrapper);
});
test("login URLs allow only the official https hosts", () => {
  assert.ok(officialLoginURL("https://www.codebuddy.cn/login?state=fixture"));
  for (const url of [
    "https://www.codebuddy.cn.evil.test",
    "http://www.codebuddy.cn",
    "https://user@www.codebuddy.cn",
    "javascript:alert(1)",
    "https://www.codebuddy.cn:9999",
  ])
    assert.throws(() => officialLoginURL(url));
});
test("official login obtains identity in main process and supports cancellation", async () => {
  let calls = 0;
  const login = new Login(async () => ({
    ok: true,
    json: async () => {
      calls++;
      return calls === 1
        ? {
            data: {
              state: "fixture-state",
              authUrl: "https://www.codebuddy.cn/login",
            },
          }
        : calls === 2
          ? {
              data: {
                accessToken: "fixture-token",
                domain: "www.codebuddy.cn",
              },
            }
          : { data: { uid: "fixture-id", nickname: "Name" } };
    },
  }));
  const ticket = await login.start();
  assert.ok(!JSON.stringify(ticket).includes("fixture-state"));
  const document = await login.poll(ticket.id);
  assert.equal(document.id, "fixture-id");
  login.cancel(ticket.id);
  assert.throws(() => login.require(ticket.id), /过期/);
});
test("unauthorized foreign-domain login cannot be saved", async () => {
  let count = 0;
  const login = new Login(async () => ({
    ok: true,
    json: async () =>
      ++count === 1
        ? { data: { state: "fixture", url: "https://www.codebuddy.cn/login" } }
        : { data: { accessToken: "fixture-token", domain: "attacker.test" } },
  }));
  const ticket = await login.start();
  await assert.rejects(() => login.poll(ticket.id), /域名不匹配/);
});
