/**
 * 从 .wbsbackup 加密备份恢复账号库（命令行，不经界面）。
 *
 * 用法：
 *   npm run restore -- /path/to/xxx.wbsbackup
 *   npm run restore -- /path/to/xxx.wbsbackup 口令
 *   WB_BACKUP_PASSWORD=口令 npm run restore -- /path/to/xxx.wbsbackup
 *
 * 必须在 Electron 主进程里跑，因为 vault.json 用 safeStorage（系统钥匙串）加密。
 */
import electron from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { decodeBackup } from "../desktop/backup.mjs";
import { createSystemVault } from "../desktop/platform.mjs";
import { Store } from "../desktop/store.mjs";

const { app, safeStorage } = electron || {};

if (!app) {
  console.error(
    "WorkBuddy Switch 恢复工具必须在 Electron 里运行。请用 `npm run restore -- <备份文件>`，不要用 node 直接跑。",
  );
  process.exit(1);
}

app.setName("WorkBuddy Switch");
// 仅用于自测：把数据目录指向临时路径，避免碰到真实 userData。
if (process.env.WB_RESTORE_DIR) app.setPath("userData", process.env.WB_RESTORE_DIR);

const args = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const target = args[0];
const argPassword = args[1];

class Fatal extends Error {}

function fail(message) {
  throw new Fatal(message);
}

async function readPassword() {
  if (process.env.WB_BACKUP_PASSWORD) return process.env.WB_BACKUP_PASSWORD;
  if (argPassword) return argPassword;
  console.log("请输入备份口令后回车（输入会显示在屏幕上）：");
  process.stdout.write("> ");
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(
      () => reject(new Fatal("等待口令超时（180 秒）。")),
      180000,
    );
    const onData = (chunk) => {
      buffer += chunk;
      const index = buffer.indexOf("\n");
      if (index < 0) return;
      clearTimeout(timer);
      process.stdin.pause();
      process.stdin.removeListener("data", onData);
      resolve(buffer.slice(0, index).replace(/\r$/, ""));
    };
    process.stdin.on("data", onData);
  });
}

function running() {
  return new Promise((resolve) => {
    execFile(
      "pgrep",
      ["-f", "/Applications/WorkBuddy Switch.app/Contents/MacOS/WorkBuddy Switch"],
      (error, stdout) => resolve(!error && stdout.trim().length > 0),
    );
  });
}

function quitApp() {
  return new Promise((resolve) => {
    execFile("osascript", ["-e", 'quit app "WorkBuddy Switch"'], () =>
      setTimeout(resolve, 1500),
    );
  });
}

async function main() {
  if (!target) fail("请指定 .wbsbackup 文件路径。");
  const raw = await fs.readFile(path.resolve(target), "utf8");
  const password = await readPassword();
  if (typeof password !== "string" || password.length < 8)
    fail("备份口令至少 8 个字符。");

  // 先用纯解密验证口令，避免口令错了还去动正在运行的应用。
  const records = decodeBackup(raw, password);
  console.log(`口令正确，备份里有 ${records.length} 个账号。`);

  if (await running()) {
    console.log("应用正在运行，先退出它（否则它保存时会覆盖刚写入的账号库）…");
    await quitApp();
    if (await running()) fail("应用没有退出，请手动退出后重试。");
  }

  const directory = app.getPath("userData");
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const vault = createSystemVault(safeStorage, process.platform, { directory });
  if (!vault.available()) fail("系统钥匙串不可用，无法写入 vault.json。");

  const store = new Store({ directory, vault, controller: {} });
  await store.init();
  const before = store.records.length;
  const added = await store.importAccounts(raw, password);

  const rows = store.records.map((r, i) => {
    const expiry = r.profile?.tokenExpiresAt
      ? new Date(r.profile.tokenExpiresAt).toLocaleString("zh-CN")
      : "未知";
    return `  ${i + 1}. ${r.profile?.nickname || "(无昵称)"}  ${String(r.profile?.id).slice(0, 8)}…  凭据到期 ${expiry}`;
  });
  console.log(`数据目录：${directory}`);
  console.log(
    `导入前 ${before} 个账号，新增 ${added} 个，当前 ${store.records.length} 个：`,
  );
  console.log(rows.join("\n") || "  （空）");
}

app
  .whenReady()
  .then(main)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(`恢复失败：${error?.message || String(error)}`);
    app.exit(1);
  });
