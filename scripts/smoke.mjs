import { _electron as electron, expect } from "@playwright/test";
import electronPath from "electron";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { editorDataPath } from "../desktop/editor-controller.mjs";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "wb-desktop-smoke-"));
const authFile = path.join(directory, "fixture-auth.info");
const globalAuthFile = path.join(directory, "fixture-global-auth.info");
const taskFixture = {
  id: "isolated-task",
  status: "running",
  startedAt: Date.now(),
  finishedAt: null,
  accountIds: ["isolated-fixture"],
  totalAccounts: 1,
  completedAccounts: 0,
  currentAccountId: "isolated-fixture",
  currentStep: "读取成长任务",
  cancelRequested: false,
  summary: {
    claimed: 0,
    accepted: 0,
    departed: 0,
    pending: 1,
    skipped: 0,
    failed: 0,
    credit: 0,
    energy: 0,
    unknownAmounts: 0,
  },
  results: [
    {
      id: "isolated-result",
      accountId: "isolated-fixture",
      code: "client-task",
      title: "隔离任务记录",
      status: "pending",
      credit: null,
      energy: null,
      detail: "测试记录，未发送活动请求。",
      at: Date.now(),
    },
  ],
};
await fs.writeFile(
  path.join(directory, "task-run.json"),
  JSON.stringify({ version: 1, run: taskFixture }),
);
await fs.writeFile(
  globalAuthFile,
  JSON.stringify({
    account: { uid: "isolated-global", nickname: "国际版测试" },
    auth: { accessToken: "fake-global-credential", domain: "www.workbuddy.ai" },
  }),
);
await fs.writeFile(
  authFile,
  JSON.stringify({
    account: { uid: "isolated-fixture", nickname: "测试工作空间" },
    auth: { accessToken: "fake-test-credential" },
  }),
);
await fs.writeFile(
  path.join(directory, "settings.json"),
  JSON.stringify({
    authPath: authFile,
    workbuddyGlobalAuthPath: globalAuthFile,
    workbuddyGlobalDataPath: path.join(directory, "fixture-global-data"),
    dataPath: path.join(directory, "fixture-data"),
    refreshSeconds: 0,
    theme: "light",
  }),
);
const editorStorage = path.join(
  directory,
  ...(process.platform === "win32"
    ? []
    : process.platform === "linux"
      ? [".config"]
      : ["Library", "Application Support"]),
  "Trae CN",
  "User",
  "globalStorage",
  "storage.json",
);
await fs.mkdir(path.dirname(editorStorage), { recursive: true });
await fs.writeFile(
  editorStorage,
  JSON.stringify({
    "iCubeAuthInfo://icube.cloudide": "tc:fake-editor-fixture-credential",
  }),
);
const qwenDirectory = editorDataPath("qwenwork-cn", {}, { home: directory, env: { APPDATA: directory } });
await fs.mkdir(qwenDirectory, { recursive: true });
await fs.writeFile(path.join(qwenDirectory, "auth-v2.dat"), Buffer.concat([Buffer.from("v10"), Buffer.alloc(32, 1)]));
await fs.writeFile(path.join(qwenDirectory, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: "fixture-machine" } }));
let desktop;
try {
  desktop = await electron.launch({
    executablePath: electronPath,
    args: [
      ...(process.platform === "linux"
        ? ["--password-store=gnome-libsecret"]
        : []),
      ".",
    ],
    env: {
      ...process.env,
      WB_SWITCH_TEST_DIR: directory,
      WB_SWITCH_DEV_URL: "",
    },
  });
  await desktop.firstWindow({ timeout: 30000 });
  let page;
  for (let i = 0; i < 80; i++) {
    page = desktop
      .windows()
      .find((window) => window.url() === "workbuddy-switch://app/index.html");
    if (page) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(page, "main application window is loaded");
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page
    .getByRole("heading", { name: "总览", exact: true })
    .waitFor({ timeout: 20000 });
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "账号", exact: true })
    .click();
  const security = await desktop.evaluate(({ BrowserWindow }) => {
    const p =
      BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return {
      sandbox: p.sandbox,
      nodeIntegration: p.nodeIntegration,
      contextIsolation: p.contextIsolation,
    };
  });
  assert.deepEqual(security, {
    sandbox: true,
    nodeIntegration: false,
    contextIsolation: true,
  });
  const iconSizes = await desktop.evaluate(({ app, nativeImage }) => {
    const require = process
      .getBuiltinModule("node:module")
      .createRequire(process.cwd() + "/package.json");
    const { configureIcons } = require("./desktop/icons.cjs");
    const icons = configureIcons({ app, nativeImage, root: process.cwd() });
    const retina = icons.tray.toPNG({ scaleFactor: 2 });
    return {
      application: icons.application.getSize(),
      dock: icons.dock?.getSize() || null,
      tray: icons.tray.getSize(),
      scales: icons.tray.getScaleFactors(),
      retinaPixels: [retina.readUInt32BE(16), retina.readUInt32BE(20)],
      independent:
        !icons.dock ||
        !icons.dock.getNativeHandle().equals(icons.tray.getNativeHandle()),
    };
  });
  assert.deepEqual(iconSizes.application, { width: 1024, height: 1024 });
  assert.deepEqual(iconSizes.tray, { width: 20, height: 20 });
  assert.deepEqual(iconSizes.scales, [1, 2, 3]);
  assert.deepEqual(iconSizes.retinaPixels, [40, 40]);
  assert.equal(iconSizes.independent, true);
  assert.deepEqual(
    iconSizes.dock,
    process.platform === "darwin" ? { width: 1024, height: 1024 } : null,
  );
  if (process.platform === "linux")
    assert.equal(
      await desktop.evaluate(({ safeStorage }) =>
        safeStorage.getSelectedStorageBackend(),
      ),
      "gnome_libsecret",
      "native Linux smoke uses a real unlocked system keyring",
    );
  const initial = await page.evaluate(() => window.workbuddy.snapshot());
  assert.ok(["vibrancy", "acrylic", "opaque"].includes(initial.windowMaterial));
  await page.waitForFunction(
    (kind) => document.documentElement.dataset.material === kind,
    initial.windowMaterial,
  );
  const materialWindow = await desktop.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(
      (value) => value.getTitle() === "WorkBuddy Switch",
    );
    return {
      background: window.getBackgroundColor(),
      opacity: window.getOpacity(),
      shadow: window.hasShadow(),
    };
  });
  assert.equal(
    materialWindow.opacity,
    1,
    "glass never fades text with whole-window opacity",
  );
  if (initial.windowMaterial !== "opaque") {
    // Electron deliberately omits alpha from getBackgroundColor().
    assert.equal(materialWindow.background, "#000000");
    assert.equal(
      await page
        .locator("body")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );
  }
  await page.evaluate(async () => {
    const snapshot = await window.workbuddy.snapshot();
    await window.workbuddy.saveSettings({
      ...snapshot.settings,
      glassEffect: false,
    });
  });
  await page.waitForFunction(
    () => document.documentElement.dataset.material === "opaque",
  );
  await page.evaluate(async () => {
    const snapshot = await window.workbuddy.snapshot();
    await window.workbuddy.saveSettings({
      ...snapshot.settings,
      glassEffect: true,
    });
  });
  await page.waitForFunction(
    (kind) => document.documentElement.dataset.material === kind,
    initial.windowMaterial,
  );
  const apiInitial = await page.evaluate(() => window.workbuddy.apiStatus());
  assert.equal(apiInitial.running, false);
  assert.equal(apiInitial.hasKey, true);
  assert.equal(JSON.stringify(apiInitial).includes("sk-wbs-"), false);
  assert.equal(initial.current.id, "isolated-fixture");
  assert.equal(initial.accounts.length, 0);
  // The domestic login service can require top-level navigation before it issues a link.
  await desktop.evaluate(({ net }) => {
    const original = net.fetch;
    net.fetch = function (url, options) {
      if (String(url).startsWith("https://www.codebuddy.cn/v2/plugin/auth/state?")) {
        net.fetch = original;
        return Promise.resolve(Response.json({
          code: 10001, msg: "login auth route must be requested via top-level navigation",
        }, { status: 400 }));
      }
      return original.call(this, url, options);
    };
  });
  const freshLogin = await fs.readFile(authFile, "utf8");
  const expiredLogin = JSON.parse(freshLogin);
  expiredLogin.auth.expiresAt = Date.now() - 60000;
  await fs.writeFile(authFile, JSON.stringify(expiredLogin));
  await page.getByRole("button", { name: "添加账号", exact: true }).click();
  const webDialog = page.getByRole("dialog", { name: "网页登录添加账号" });
  await expect(webDialog.getByRole("button", { name: "使用客户端快照" })).toHaveCount(0);
  await webDialog.getByRole("button", { name: "打开官方登录页" }).click();
  await expect(webDialog).toContainText("申请官方登录链接");
  await expect(webDialog).toContainText("HTTP 400");
  await expect(webDialog.getByRole("button", { name: "打开官方成长中心" })).toBeVisible();
  await expect(webDialog.getByRole("button", { name: "导入授权备份" })).toBeVisible();
  await webDialog.getByRole("button", { name: "使用客户端快照" }).click();
  const clientDialog = page.getByRole("dialog", { name: "添加 WorkBuddy 账号" });
  await expect(clientDialog).toContainText("登录已过期");
  const confirmClient = clientDialog.getByRole("button", { name: "确认保存账号" });
  await expect(confirmClient).toBeDisabled();
  await fs.writeFile(authFile, freshLogin);
  await expect(confirmClient).toBeEnabled();
  assert.equal((await page.evaluate(() => window.workbuddy.snapshot())).accounts.length, 0);
  await confirmClient.click();
  await expect(clientDialog).not.toBeVisible();
  assert.equal((await page.evaluate(() => window.workbuddy.snapshot())).accounts[0].id, "isolated-fixture");
  await page.evaluate(() => window.workbuddy.removeAccount("isolated-fixture"));
  const bridgeDescriptor = await page.evaluate(() => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window.workbuddy,
      "startLogin",
    );
    return {
      writable: descriptor.writable,
      configurable: descriptor.configurable,
    };
  });
  assert.deepEqual(bridgeDescriptor, { writable: false, configurable: false });
  // Stub only the external authorization responses, keeping the real preload,
  // context isolation and renderer provider adapter in the login path.
  await desktop.evaluate(({ ipcMain }) => {
    globalThis.smokeLoginCalls = [];
    for (const action of ["start", "open", "poll", "cancel"]) {
      const channel = `wb:login-${action}`;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, ...args) => {
        globalThis.smokeLoginCalls.push({ action, args });
        const value =
          action === "start"
            ? {
                id: `isolated-login:${args[0]}`,
                expiresAt: Date.now() + 300000,
              }
            : action === "poll"
              ? { done: false }
              : undefined;
        return { ok: true, value };
      });
    }
  });
  for (const provider of [
    "workbuddy",
    "workbuddy-global",
    "trae-cn",
    "trae-global",
    "qoder-cn",
    "qoder-global",
  ]) {
    await page
      .getByRole("combobox", { name: "切换客户端" })
      .selectOption(provider);
    await page
      .getByRole("button", {
        name: provider.startsWith("workbuddy") ? "添加账号" : "网页登录",
        exact: true,
      })
      .click();
    const dialog = page.getByRole("dialog", { name: "网页登录添加账号" });
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", { name: "打开官方登录页", exact: true })
      .click();
    await expect(dialog).toContainText("官方授权页面已打开");
    await expect
      .poll(() =>
        desktop.evaluate(
          (_electron, scope) =>
            globalThis.smokeLoginCalls.some(
              (call) => call.action === "poll" && call.args[1] === scope,
            ),
          provider,
        ),
      )
      .toBe(true);
    await dialog.getByRole("button", { name: "取消登录", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect
      .poll(() =>
        desktop.evaluate(
          (_electron, scope) =>
            globalThis.smokeLoginCalls.some(
              (call) => call.action === "cancel" && call.args[1] === scope,
            ),
          provider,
        ),
      )
      .toBe(true);
    const calls = await desktop.evaluate(
      (_electron, scope) =>
        globalThis.smokeLoginCalls.filter((call) => call.args.at(-1) === scope),
      provider,
    );
    assert.deepEqual([...new Set(calls.map((call) => call.action))].sort(), [
      "cancel",
      "open",
      "poll",
      "start",
    ]);
    assert.deepEqual(
      calls.filter((call) => call.action === "start").map((call) => call.args),
      [[provider]],
    );
    assert.equal(calls.filter((call) => call.action === "open").length, 1);
    for (const call of calls.filter((call) => call.action !== "start"))
      assert.deepEqual(call.args, [`isolated-login:${provider}`, provider]);
  }
  await page
    .getByRole("combobox", { name: "切换客户端" })
    .selectOption("workbuddy");
  assert.equal(initial.taskRun.status, "interrupted");
  await page
    .getByRole("region", { name: "任务执行进度" })
    .getByText("执行中断", { exact: false })
    .waitFor();
  assert.equal(
    await page.evaluate(() => window.workbuddy.cancelTasks("isolated-task")),
    false,
  );
  assert.match(
    await page.evaluate(async () => {
      try {
        await window.workbuddy.runTasks([]);
        return "unexpected";
      } catch (error) {
        return error.message;
      }
    }),
    /选择/,
  );
  assert.equal(Object.keys(initial.editors).length, 5);
  assert.equal(Object.keys(initial.providers).length, 7);
  assert.equal(initial.providers["qwenwork-cn"].capabilities.browserLogin, false);
  await page.evaluate(() =>
    window.workbuddy.workbuddyScope("workbuddy-global", "capture", []),
  );
  const globalState = await page.evaluate(() =>
    window.workbuddy.workbuddyScope("workbuddy-global", "snapshot", []),
  );
  assert.equal(globalState.accounts[0].id, "isolated-global");
  assert.equal(
    (await page.evaluate(() => window.workbuddy.snapshot())).accounts.length,
    0,
  );
  assert.equal(
    JSON.stringify(globalState).includes("fake-global-credential"),
    false,
  );
  assert.equal(
    (
      await fs.readFile(
        path.join(directory, "workbuddy-global/vault.json"),
        "utf8",
      )
    ).includes("fake-global-credential"),
    false,
  );
  assert.ok(!JSON.stringify(initial).includes("fake-test-credential"));
  assert.equal(initial.editors["trae-cn"].accounts.length, 0);
  assert.equal(initial.editors["qoder-cn"].accounts.length, 0);
  assert.ok(!JSON.stringify(initial).includes("tc:fake-editor"));
  await page.evaluate(() =>
    window.workbuddy.captureEditor("trae-cn", "隔离客户端测试"),
  );
  const capturedEditor = await page.evaluate(() => window.workbuddy.snapshot());
  assert.equal(capturedEditor.editors["trae-cn"].accounts.length, 1);
  assert.equal(capturedEditor.editors["qoder-cn"].accounts.length, 0);
  assert.equal(capturedEditor.accounts.length, 0);
  assert.ok(
    !(
      await fs.readFile(path.join(directory, "editor-vault.json"), "utf8")
    ).includes("tc:fake-editor"),
  );
  const rejected = await page.evaluate(async () => {
    try {
      await window.workbuddy.switchEditor("qoder-cn", "missing-snapshot");
      return false;
    } catch {
      return true;
    }
  });
  assert.ok(
    rejected,
    "cross-client missing snapshots fail through isolated IPC",
  );
  const popup = desktop
    .windows()
    .find((window) => window.url().endsWith("#tray"));
  assert.ok(popup, "menu-bar panel is loaded");
  popup.setDefaultTimeout(20000);
  await popup.locator(".tray-footer").waitFor({ state: "attached" });
  await desktop.evaluate(({ BrowserWindow }) => {
    const panel = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().endsWith("#tray"),
    );
    panel.setContentSize(346, 346);
    panel.show();
  });
  await popup.waitForFunction(
    () => Math.abs(innerWidth - 346) <= 1 && Math.abs(innerHeight - 346) <= 1,
  );
  const panelLayout = await popup.evaluate(() => ({
    headerTop: document.querySelector(".tray-heading").getBoundingClientRect()
      .top,
    footerBottom: document.querySelector(".tray-footer").getBoundingClientRect()
      .bottom,
    height: innerHeight,
  }));
  assert.ok(panelLayout.headerTop >= 0, "empty popup header stays visible");
  assert.ok(
    panelLayout.footerBottom <= panelLayout.height,
    "empty popup footer stays visible",
  );
  await page.evaluate(() => window.workbuddy.capture());
  const after = await page.evaluate(() => window.workbuddy.snapshot());
  assert.equal(after.accounts.length, 1);
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const apiPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  await page.evaluate(async (port) => {
    const state = await window.workbuddy.apiStatus();
    await window.workbuddy.apiSave({
      ...state.config,
      port,
      accounts: [{ provider: "workbuddy", id: "isolated-fixture" }],
    });
  }, apiPort);
  const listening = await page.evaluate(() => window.workbuddy.apiStart());
  assert.equal(listening.running, true);
  await page.evaluate(() => window.workbuddy.captureEditor("qwenwork-cn", "千问办公测试快照"));
  assert.equal((await page.evaluate(() => window.workbuddy.snapshot())).editors["qwenwork-cn"].accounts.length, 1);
  const upstream = createHttpServer((req, res) => {
    if (req.url !== "/v1/models" || req.headers.authorization !== "Bearer smoke-upstream") {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "qwenwork-smoke" }] }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    const catalog = await page.evaluate(async (port) => {
      await window.workbuddy.apiSaveQwenWork({ mode: "compatible", port, key: "smoke-upstream" });
      return window.workbuddy.qwenworkCatalog();
    }, upstream.address().port);
    assert.deepEqual(catalog, ["qwenwork-smoke"]);
  } finally {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  }
  assert.equal((await fetch(listening.baseUrl + "/models")).status, 401);
  assert.equal(
    (
      await fs.readFile(path.join(directory, "api-gateway.json"), "utf8")
    ).includes("sk-wbs-"),
    false,
  );
  assert.equal(
    await popup.evaluate(async () => {
      try {
        await window.workbuddy.apiCopy("key");
        return false;
      } catch {
        return true;
      }
    }),
    true,
    "tray IPC cannot copy a gateway credential",
  );
  await page.evaluate(() => window.workbuddy.apiStop());
  assert.equal(
    (await page.evaluate(() => window.workbuddy.apiStatus())).running,
    false,
  );
  const taskPlan = await page.evaluate(() =>
    window.workbuddy.prepareTasks(["isolated-fixture"], {
      includeAI: false,
      maxCalls: 1,
      prompt: "隔离测试",
    }),
  );
  assert.equal(taskPlan.maxCalls, 0);
  assert.equal(taskPlan.accountIds[0], "isolated-fixture");
  assert.ok(!JSON.stringify(taskPlan).includes("fake-test-credential"));
  assert.match(
    await page.evaluate(async () => {
      try {
        await window.workbuddy.runTasks(["isolated-fixture"], "invalid-plan");
        return "unexpected";
      } catch (error) {
        return error.message;
      }
    }),
    /范围|确认/,
  );

  const persisted = await fs.readFile(
    path.join(directory, "vault.json"),
    "utf8",
  );
  assert.ok(!persisted.includes("fake-test-credential"));
  await page.evaluate(async () => {
    const state = await window.workbuddy.snapshot();
    await window.workbuddy.saveSettings({
      ...state.settings,
      theme: "dark",
      compactMode: true,
    });
  });
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === "dark",
  );
  const saved = JSON.parse(
    await fs.readFile(path.join(directory, "settings.json"), "utf8"),
  );
  assert.equal(saved.theme, "dark");
  assert.equal(saved.compactMode, true);
  assert.deepEqual(errors, []);
  const popupState = await popup.evaluate(() => window.workbuddy.snapshot());
  assert.equal(popupState.accounts.length, 1);
  assert.ok(!JSON.stringify(popupState).includes("fake-test-credential"));
  await popup.evaluate(() => {
    // Navigation hides this renderer. Observe the main window's result instead
    // of awaiting an IPC promise in a background-throttled Windows popup.
    void window.workbuddy.openPage("settings");
  });
  await page.getByRole("heading", { name: "设置", exact: true }).waitFor();
  console.log(
    "PASS: native desktop launch, all six login lifecycles through the real frozen preload bridge, isolated main/popup/editor/task IPC, interrupted-task recovery, system encryption, separate credential vaults, capture, settings and tray navigation",
  );
} finally {
  await desktop?.close();
  await fs.rm(directory, { recursive: true, force: true });
}
