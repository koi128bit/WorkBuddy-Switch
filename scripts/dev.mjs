import { spawn } from "node:child_process";
import path from "node:path";
import electron from "electron";
const vite = spawn(
  process.execPath,
  [path.resolve("node_modules/vite/bin/vite.js")],
  { stdio: "inherit" },
);
let desktop;
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch("http://127.0.0.1:5173")).ok) break;
  } catch {
    /* Wait for the local server. */
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}
const desktopEnv = {
  ...process.env,
  WB_SWITCH_DEV_URL: "http://127.0.0.1:5173",
};
// 从 IDE / agent 终端继承到 ELECTRON_RUN_AS_NODE 时，Electron 会退化成纯 Node，
// 主进程拿不到 app 对象并在启动阶段崩溃。
delete desktopEnv.ELECTRON_RUN_AS_NODE;
desktop = spawn(electron, ["."], {
  stdio: "inherit",
  env: desktopEnv,
});
const stop = () => {
  desktop?.kill();
  vite.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
desktop.on("exit", () => {
  vite.kill();
});
