import path from "node:path/posix";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function requestMacQuit(executable, run = exec) {
  let bundle;
  try {
    // Registry defaults may lag client updates. Read the selected installation
    // instead of guessing an identifier or quitting another installed variant.
    const { stdout } = await run("/usr/bin/plutil", [
      "-extract", "CFBundleIdentifier", "raw", "-o", "-",
      path.join(executable, "Contents", "Info.plist"),
    ], { timeout: 5000 });
    bundle = stdout.trim();
    if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(bundle))
      throw new Error("invalid bundle identifier");
  } catch {
    throw new Error("无法读取 WorkBuddy 实际应用标识，请检查设置中的安装路径。");
  }
  try {
    await run("/usr/bin/osascript", [
      "-e", `tell application id "${bundle}" to quit`,
    ], { timeout: 10000 });
  } catch (error) {
    const detail = String(error?.stderr || error?.message || "");
    if (detail.includes("-1743") || /not authorized to send apple events/i.test(detail))
      throw new Error("macOS 拒绝自动退出：请在系统设置 → 隐私与安全性 → 自动化中，允许 WorkBuddy Switch 控制 WorkBuddy，然后重试。");
    if (error?.killed || detail.includes("-1712"))
      throw new Error("WorkBuddy 退出请求超时，请检查是否有确认窗口或运行中的任务，完成后重试。");
    if (detail.includes("-10814") || detail.includes("-1728"))
      throw new Error("无法定位正在运行的 WorkBuddy，请确认安装路径指向当前使用的应用。");
    throw new Error("WorkBuddy 未接受正常退出请求，请手动退出后重试。");
  }
}
