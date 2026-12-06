/**
 * 从 macOS 钥匙串里的旧 OpenUsage 条目恢复账号（不需要备份口令）。
 *
 * 旧版本把每个账号的完整授权文档存在
 *   服务 com.koi128bit.openusage.workbuddy-account.v1，账户名 = 账号 uid
 * 这里把它们读出来，按当前 Store 的格式写进 vault.json。
 *
 * 用法：npm run restore:keychain
 */
import electron from "electron";
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { createSystemVault } from "../desktop/platform.mjs";
import { Store } from "../desktop/store.mjs";
import { parseAuth } from "../desktop/auth.mjs";

const { app, safeStorage } = electron || {};

if (!app) {
  console.error("必须在 Electron 里运行：请用 `npm run restore:keychain`。");
  process.exit(1);
}

app.setName("WorkBuddy Switch");
if (process.env.WB_RESTORE_DIR) app.setPath("userData", process.env.WB_RESTORE_DIR);

const SERVICE = "com.koi128bit.openusage.workbuddy-account.v1";

class Fatal extends Error {}
const fail = (message) => {
  throw new Fatal(message);
};

const run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      resolve({ error, stdout: stdout || "" }),
    );
  });

async function listAccounts() {
  const { stdout } = await run("security", ["dump-keychain"]);
  const items = [];
  let current = null;
  for (const line of stdout.split("\n")) {
    if (/^\s*class:/.test(line)) {
      if (current) items.push(current);
      current = {};
      continue;
    }
    if (!current) continue;
    const match = line.match(/"(acct|svce)"<[^>]*>="?([^"]*)"?/);
    if (match) current[match[1]] = match[2];
  }
  if (current) items.push(current);
  return items
    .filter((item) => item.svce === SERVICE && item.acct)
    .map((item) => item.acct);
}

async function readSecret(acct) {
  const { error, stdout } = await run("security", [
    "find-generic-password",
    "-s",
    SERVICE,
    "-a",
    acct,
    "-w",
  ]);
  if (error) fail(`读取钥匙串条目 ${acct.slice(0, 8)}… 失败：${error.message}`);
  let text = stdout.trim();
  if (/^[0-9a-f]+$/i.test(text) && text.length % 2 === 0)
    text = Buffer.from(text, "hex").toString("utf8");
  return text;
}

function isRunning() {
  return run("pgrep", [
    "-f",
    "/Applications/WorkBuddy Switch.app/Contents/MacOS/WorkBuddy Switch",
  ]).then(({ error, stdout }) => !error && stdout.trim().length > 0);
}

const quitApp = () =>
  new Promise((resolve) => {
    execFile("osascript", ["-e", 'quit app "WorkBuddy Switch"'], () =>
      setTimeout(resolve, 1500),
    );
  });

async function main() {
  const accounts = await listAccounts();
  if (!accounts.length) fail("钥匙串里没有找到旧版账号条目。");
  console.log(`钥匙串里找到 ${accounts.length} 个账号条目。`);

  const records = [];
  for (const acct of accounts) {
    const raw = await readSecret(acct);
    let document;
    try {
      document = parseAuth(raw);
    } catch (error) {
      console.log(`  跳过 ${acct.slice(0, 8)}…：${error.message}`);
      continue;
    }
    const expiry = document.tokenExpiresAt
      ? new Date(document.tokenExpiresAt).toLocaleString("zh-CN")
      : "未知";
    console.log(
      `  ${document.nickname || "(无昵称)"}  ${acct.slice(0, 8)}…  凭据到期 ${expiry}`,
    );
    records.push({ raw: document.raw, nickname: document.nickname });
  }
  if (!records.length) fail("没有可导入的账号。");

  if (await isRunning()) {
    console.log("应用正在运行，先退出它…");
    await quitApp();
    if (await isRunning()) fail("应用没有退出，请手动退出后重试。");
  }

  const directory = app.getPath("userData");
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const vault = createSystemVault(safeStorage, process.platform, { directory });
  if (!vault.available()) fail("系统钥匙串不可用，无法写入 vault.json。");

  const store = new Store({ directory, vault, controller: {} });
  await store.init();
  const before = store.records.length;
  const added = await store.importLegacy(records);
  console.log(
    `数据目录：${directory}\n导入前 ${before} 个，新增 ${added} 个，当前 ${store.records.length} 个。`,
  );
}

app
  .whenReady()
  .then(main)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(`恢复失败：${error?.message || String(error)}`);
    app.exit(1);
  });
