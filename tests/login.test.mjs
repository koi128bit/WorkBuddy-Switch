import test from "node:test";
import assert from "node:assert/strict";
import { Login, officialLoginURL } from "../desktop/login.mjs";
import { parseAuth, mergeAuth } from "../desktop/auth.mjs";

const topLevelRequired = () => Response.json(
  { code: 10001, msg: "login auth route must be requested via top-level navigation" },
  { status: 400 },
);

test("opening Add Account leaves the browser flow idle until the user opens the official page", async () => {
  let calls = 0;
  const login = new Login(async () => { calls++; return topLevelRequired(); });
  const ticket = login.start();
  assert.equal(ticket.mode, "web");
  assert.equal(await login.poll(ticket.id), null);
  assert.equal(calls, 0);
  await assert.rejects(login.desktopStatus(ticket.id, { active: () => assert.fail() }), /客户端登录/);
  assert.throws(() => login.chooseDesktop(ticket.id), /状态/);

  assert.deepEqual(await login.openWeb(ticket.id, () => assert.fail("no URL issued")), {
    mode: "web-blocked", stage: "state",
  });
  assert.equal(await login.poll(ticket.id), null);
  assert.equal(calls, 1);
  await assert.rejects(login.confirmDesktop(ticket.id, "fixture", {
    exclusive: (fn) => fn(), active: () => assert.fail("user has not chosen a snapshot"),
  }), /客户端登录/);
  login.chooseDesktop(ticket.id);
  const store = { active: async () => null };
  assert.deepEqual(await login.desktopStatus(ticket.id, store), {
    done: false, mode: "desktop", account: null, expired: false,
  });
  store.active = async () => { throw new Error("invalid temporary file"); };
  assert.match((await login.desktopStatus(ticket.id, store)).readError, /读取/);
  login.cancel(ticket.id);
  await assert.rejects(login.desktopStatus(ticket.id, store), /过期/);
});

test("unrelated service errors remain retryable and cannot enable access to a desktop snapshot", async () => {
  for (const [status, body] of [[400, { code: 10001, msg: "platform is empty" }], [403, {}]]) {
    const login = new Login(async () => Response.json(body, { status }));
    const ticket = login.start();
    await assert.rejects(login.openWeb(ticket.id, () => assert.fail()), new RegExp("HTTP " + status));
    assert.equal(login.require(ticket.id).mode, "web");
    assert.throws(() => login.chooseDesktop(ticket.id));
  }
});

test("token and account restrictions are distinguished; a user retry opens a newly issued authorization", async () => {
  for (const stage of ["token", "account"]) {
    const responses = [Response.json({ data: { state: "fixture-state" } })];
    if (stage === "account") responses.push(Response.json({ data: { accessToken: "fixture-token" } }));
    responses.push(topLevelRequired(), Response.json({ data: { state: "fresh" } }));
    const login = new Login(async () => responses.shift());
    const ticket = login.start();
    const pages = [];
    await login.openWeb(ticket.id, (url) => pages.push(url));
    assert.equal(await login.poll(ticket.id), null);
    assert.equal(login.require(ticket.id).mode, "web-blocked");
    assert.equal(login.require(ticket.id).stage, stage);
    assert.equal(login.require(ticket.id).state, undefined);
    await login.poll(ticket.id);
    assert.equal(responses.length, 1);
    assert.deepEqual(await login.openWeb(ticket.id, (url) => pages.push(url)), { mode: "web" });
    assert.equal(new URL(pages[1]).searchParams.get("state"), "fresh");
    assert.equal(new URL(pages[1]).searchParams.get("platform"), "workbuddy");
    assert.equal(responses.length, 0);
  }
});

test("login failures identify the stage, HTTP status and numeric service code without returning private reply data", async () => {
  const privateMessage = "private-fixture-detail";
  for (const [stage, response, expected] of [
    ["state", Response.json({ code: 12345, msg: privateMessage }, { status: 403 }), /申请官方登录链接.*HTTP 403.*业务码 12345/],
    ["token", Response.json({ code: "12501", msg: privateMessage }), /等待网页授权结果.*HTTP 200.*业务码 12501/],
    ["account", Response.json({ code: 12502, data: { uid: "wrong" }, msg: privateMessage }), /读取已授权账号.*HTTP 200.*业务码 12502/],
    ["state", new Response(privateMessage, { status: 502 }), /申请官方登录链接.*HTTP 502/],
    ["state", Response.json({ code: privateMessage, msg: privateMessage }), /申请官方登录链接.*HTTP 200/],
  ]) {
    const state = Response.json({ data: { state: "isolated" } });
    const token = Response.json({ data: { accessToken: "private-fixture-token" } });
    const replies = stage === "state" ? [response] : stage === "token" ? [state, response] : [state, token, response];
    const login = new Login(async () => replies.shift());
    const { id } = login.start();
    const attempt = async () => { await login.openWeb(id, () => {}); await login.poll(id); };
    await assert.rejects(attempt, error => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /private-fixture/);
      return true;
    });
  }
});

test("a cancelled poll cannot mark its replacement web authorization as blocked", async () => {
  let finish;
  const login = new Login(async (_, options) => options.method === "POST"
    ? Response.json({ data: { state: "fixture-state" } })
    : new Promise(resolve => { finish = resolve; }));
  const first = login.start();
  await login.openWeb(first.id, () => {});
  const pending = login.poll(first.id);
  login.cancel(first.id);
  const next = login.start();
  await login.openWeb(next.id, () => {});
  finish(topLevelRequired());
  await assert.rejects(pending, /过期/);
  assert.equal(login.require(next.id).mode, "web");
});

test("a pending consent result never proceeds to the account request", async () => {
  const replies = [
    Response.json({ data: { state: "fixture" } }),
    Response.json({ code: 11217, data: { accessToken: "unconfirmed-fixture" } }),
  ];
  const login = new Login(async () => { assert.ok(replies.length); return replies.shift(); });
  const { id } = login.start();
  await login.openWeb(id, () => {});
  assert.equal(await login.poll(id), null);
  assert.equal(replies.length, 0);
});

test("a cancelled state request cannot open a browser and a failed browser launch cannot start polling", async () => {
  let finish;
  const pendingState = new Promise(resolve => { finish = resolve; });
  const login = new Login(() => pendingState);
  const ticket = login.start();
  const opening = login.openWeb(ticket.id, () => assert.fail("cancelled browser launch"));
  login.cancel(ticket.id);
  finish(Response.json({ data: { state: "private-state" } }));
  await assert.rejects(opening, /过期/);

  let calls = 0;
  const retry = new Login(async () => { calls++; return Response.json({ data: { state: "private-state" } }); });
  const attempt = retry.start();
  await assert.rejects(retry.openWeb(attempt.id, (url) => { throw new Error(url); }), {
    message: "系统浏览器未能打开官方登录页，请检查默认浏览器后重试。",
  });
  assert.equal(await retry.poll(attempt.id), null);
  await retry.openWeb(attempt.id, () => {});
  assert.equal(calls, 1);
});

test("reopening the browser reuses a pending grant and a refused grant requires a fresh state", async () => {
  const replies = [
    { data: { state: "first" } }, { code: 11217 },
    { code: 401 }, { data: { state: "second" } },
  ];
  const login = new Login(async () => Response.json(replies.shift()));
  const ticket = login.start();
  const pages = [];
  const open = url => { pages.push(new URL(url).searchParams.get("state")); };
  await login.openWeb(ticket.id, open);
  await login.openWeb(ticket.id, open);
  assert.equal(await login.poll(ticket.id), null);
  await assert.rejects(login.poll(ticket.id), /等待网页授权结果失败.*业务码 401/);
  assert.equal(await login.poll(ticket.id), null);
  await login.openWeb(ticket.id, open);
  assert.deepEqual(pages, ["first", "first", "second"]);
  assert.equal(replies.length, 0);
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
  await login.openWeb(ticket.id, () => {});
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
  await login.openWeb(ticket.id, () => {});
  await assert.rejects(() => login.poll(ticket.id), /域名不匹配/);
});
