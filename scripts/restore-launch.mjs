/**
 * 启动恢复脚本。
 *
 * 存在的唯一原因：某些终端环境里设置了 ELECTRON_RUN_AS_NODE=1，
 * 会让 electron 退化成纯 Node，恢复脚本就拿不到 safeStorage。
 * 这里显式清掉这个变量再拉起 Electron 主进程。
 *
 * 用法：node scripts/restore-launch.mjs <backup|keychain> [...参数]
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const here = path.dirname(fileURLToPath(import.meta.url));

const scripts = {
  backup: "restore-backup.mjs",
  keychain: "restore-keychain.mjs",
};
const which = process.argv[2];
if (!scripts[which]) {
  console.error("用法：node scripts/restore-launch.mjs <backup|keychain> [...参数]");
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(
  electronPath,
  [path.join(here, scripts[which]), ...process.argv.slice(3)],
  { stdio: "inherit", env },
);

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
