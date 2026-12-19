import path from "node:path";
import { requestMacQuit } from "./mac-quit.mjs";
import os from "node:os";
import fs from "node:fs/promises";
import net from "node:net";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { clientDefinition } from "./client-registry.mjs";
import { assertPlatform } from "./platform.mjs";
import { exists, readBounded } from "./files.mjs";
import {
  linuxProcesses,
  linuxExecutable,
  sameLinuxExecutable,
} from "./linux-processes.mjs";

const exec = promisify(execFile);
const packagedCLI = (command) => /[/\\]cli[/\\].*codebuddy/i.test(command);
const isDesktop = ({ command }) =>
  !/(?:^|\s)--type(?:=|\s)|[/\\]daemon-app-server-entry\.js(?:["'\s]|$)/i.test(command);

// The Windows launcher hands off to versions/<version>/<brand>-app.exe.
// Compare the entire installation path so a second copy cannot be stopped.
function windowsLauncher(file) {
  return path.win32.normalize(file).toLowerCase().replace(
    /\\versions\\\d{1,5}\.\d{1,5}\.\d{1,5}(?:\.\d{1,10})?\\([a-z0-9_-]+)-app\.exe$/,
    "\\$1.exe",
  );
}
const prewarmId = (command) =>
  command.match(
    /codebuddy(?:\.m?js)?["']?\s+--prewarm\s+--prewarm-id(?:=|\s+)(wb-pool-\d+-[a-f0-9]{6})["']?\s*$/i,
  )?.[1];

// WorkBuddy 5.13 reports the identity actually restored by the daemon. Read
// only recent events from this launch. Never expose log contents to the UI.
async function restoredIdentity(file, startedAt) {
  let handle;
  try {
    handle = await fs.open(file, "r");
    const { size } = await handle.stat();
    const tail = Buffer.alloc(Math.min(size, 512 * 1024));
    await handle.read(tail, 0, tail.length, size - tail.length);
    for (const line of tail.toString("utf8").split("\n").reverse()) {
      if (!line.includes("daemon-server:FirstScreen")) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue; // The tail can start or end in a partial record.
      }
      if (
        !(Date.parse(entry?.timestamp) >= startedAt) ||
        !/^daemon-server:FirstScreen(?:-|$)/.test(entry.scope)
      ) continue;
      const message = entry.message?.[0];
      const match = typeof message === "string" &&
        message.match(/^event=(?:sessionRestored|subject-next#\d+)\s.*?\buid=(\S+)/);
      if (match) return match[1];
    }
  } catch (error) {
    if (error.code !== "ENOENT")
      throw new Error("无法读取 WorkBuddy 的登录恢复记录，请检查数据目录权限。");
  } finally {
    await handle?.close();
  }
  return null;
}

// If logging is disabled or rotated, the daemon can also confirm a change
// through its per-endpoint session observation. Ignore previous launches.
async function observedIdentity(auth, startedAt) {
  const directory = path.dirname(auth);
  const prefix = path.basename(auth) + ".";
  let latest;
  for (const name of await fs.readdir(directory)) {
    if (!name.startsWith(prefix) || !name.endsWith(".observation.json")) continue;
    try {
      const record = JSON.parse(await readBounded(path.join(directory, name), 65536));
      if (record?.version === 1 && record.updatedAt >= startedAt &&
          (!latest || record.updatedAt > latest.updatedAt)) latest = record;
    } catch {
      // Optional observation files can be replaced while the daemon starts.
    }
  }
  return latest?.active && latest.identity?.userId
    ? String(latest.identity.userId)
    : null;
}

export class WorkBuddyController {
  constructor(
    settings,
    {
      platform = process.platform,
      home = os.homedir(),
      env = process.env,
      provider = "workbuddy",
      run = exec,
    } = {},
  ) {
    this.settings = settings;
    this.run = run;
    this.platform = platform;
    this.home = home;
    this.env = env;
    this.definition = clientDefinition(provider);
    assertPlatform(platform);
    if (this.definition.product !== "workbuddy")
      throw new Error("请选择 WorkBuddy 客户端。");
  }
  async executable() {
    const custom = this.settings().executablePath;
    const local =
      this.env.LOCALAPPDATA || path.join(this.home, "AppData", "Local");
    const candidates = custom
      ? [custom]
      : this.platform === "darwin"
        ? [
            path.join("/Applications", this.definition.app),
            path.join(this.home, "Applications", this.definition.app),
          ]
        : this.platform === "linux"
          ? this.definition.linuxExecutables
          : [
              path.join(
                local,
                "Programs",
                this.definition.app.replace(/\.app$/, ""),
                this.definition.executable,
              ),
              path.join(
                local,
                this.definition.app.replace(/\.app$/, ""),
                this.definition.executable,
              ),
              path.join(
                this.env.ProgramFiles || "C:\\Program Files",
                this.definition.app.replace(/\.app$/, ""),
                this.definition.executable,
              ),
            ];
    for (const file of candidates) {
      try {
        const stat = await fs.stat(file);
        if (
          this.platform === "darwin" &&
          file.endsWith(".app") &&
          stat.isDirectory()
        )
          return file;
        if (this.platform === "linux" && stat.isFile())
          return await linuxExecutable(file);
        if (
          this.platform === "win32" &&
          file.toLowerCase().endsWith(".exe") &&
          stat.isFile()
        )
          return file;
      } catch (error) {
        if (error.code !== "ENOENT")
          throw new Error("无法访问 WorkBuddy 安装路径。");
      }
    }
    return null;
  }
  async processes() {
    try {
      if (this.platform === "linux")
        return await linuxProcesses(this.definition.linuxNames);
      if (this.platform === "darwin") {
        const { stdout } = await this.run("/bin/ps", ["-axo", "pid=,command="], {
          timeout: 8000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return stdout
          .split("\n")
          .map((line) => {
            const match = line.trim().match(/^(\d+)\s+(.+)$/);
            return match ? { pid: Number(match[1]), command: match[2] } : null;
          })
          .filter(Boolean);
      }
      const { stdout } = await this.run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'WorkBuddy|codebuddy|node' } | Select-Object Name,ProcessId,ExecutablePath,CommandLine) | ConvertTo-Json -Compress",
        ],
        { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
      );
      const items = JSON.parse(stdout.trim() || "[]");
      const list = Array.isArray(items) ? items : [items];
      if (
        list.some(
          (item) => /workbuddy/i.test(item.Name) && !item.ExecutablePath,
        )
      )
        throw new Error("unreadable");
      return list.map((item) => ({
        pid: Number(item.ProcessId),
        command: item.CommandLine ?? "",
        executable: item.ExecutablePath ?? "",
      }));
    } catch {
      throw new Error("无法确认 WorkBuddy 进程状态，请手动关闭客户端后重试。");
    }
  }
  async status() {
    const executable = await this.executable();
    if (!executable)
      return { installed: false, running: false, executable: null };
    const processes = await this.processes();
    return {
      installed: true,
      executable,
      running: this.mainProcesses(processes, executable).some(isDesktop),
    };
  }
  mainProcesses(processes, executable) {
    if (this.platform === "linux")
      return processes.filter(
        (item) =>
          sameLinuxExecutable(item, executable) && !packagedCLI(item.command),
      );
    if (this.platform === "darwin")
      return processes.filter(
        (p) =>
          p.command.startsWith(`${executable}/Contents/MacOS/`) &&
          !p.command.includes("/Helper") &&
          !packagedCLI(p.command),
      );
    const launcher = windowsLauncher(executable);
    return processes.filter(
      (p) =>
        windowsLauncher(p.executable) === launcher &&
        !packagedCLI(p.command),
    );
  }
  async stop() {
    const executable = await this.executable();
    if (!executable)
      throw new Error("未找到 WorkBuddy，请在设置中指定安装路径。");
    const processList = await this.processes();
    await this.ensureNoCLI(processList, executable);
    const owned = this.mainProcesses(processList, executable);
    if (!owned.length) return false;
    const active = owned.filter(isDesktop);
    try {
      if (this.platform === "darwin") {
        if (active.length) await requestMacQuit(executable, this.run);
      } else if (this.platform === "linux") {
        for (const item of active) {
          try {
            process.kill(item.pid, "SIGTERM");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
      } else
        for (const p of active)
          await this.run("taskkill.exe", ["/PID", String(p.pid)], {
            windowsHide: true,
            timeout: 8000,
          });
    } catch (error) {
      if (this.platform === "darwin") throw error;
      throw new Error("WorkBuddy 未能正常退出，请手动关闭后重试。");
    }
    for (let i = 0; i < 30; i++) {
      await delay(250);
      const current = await this.processes();
      if (!this.mainProcesses(current, executable).length) {
        await this.ensureNoCLI(current, executable);
        return true;
      }
    }
    throw new Error(
      "WorkBuddy 仍在运行。为保护进行中的任务，请手动关闭后重试。",
    );
  }
  async prewarmIdle(process) {
    const id = prewarmId(process.command);
    if (!id) return false;
    const socketPath =
      this.platform === "win32"
        ? `\\\\.\\pipe\\codebuddy-prewarm-${id}`
        : path.join(
            this.env.CODEBUDDY_CODE_PREWARM_SOCKET_PATH || "/tmp",
            `codebuddy-prewarm-${id}.sock`,
          );
    return new Promise((resolve) => {
      const socket = net.createConnection(socketPath);
      let raw = "";
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(1200);
      socket.once("connect", () => socket.write('{"cmd":"ping"}\n'));
      socket.on("data", (bytes) => {
        raw += bytes.toString("utf8");
        if (Buffer.byteLength(raw) > 4096) return finish(false);
        if (!raw.includes("\n")) return;
        try {
          const status = JSON.parse(raw.split("\n")[0]);
          finish(
            status.ok === true &&
              status.cmd === "ping" &&
              status.status === "idle" &&
              status.pid === process.pid,
          );
        } catch {
          finish(false);
        }
      });
      socket.once("error", () => finish(false));
      socket.once("timeout", () => finish(false));
      socket.once("close", () => finish(false));
    });
  }
  async ensureNoCLI(processes, executable) {
    const windows = this.platform === "win32";
    const root = windows && /\.exe$/i.test(executable)
      ? path.win32.dirname(windowsLauncher(executable))
      : executable;
    const prefix = windows
      ? path.win32.join(root, "\\").toLowerCase()
      : root.toLowerCase();
    for (const p of processes) {
      const command = windows ? p.command.replaceAll("/", "\\") : p.command;
      if (
        !command.toLowerCase().includes(prefix) ||
        !packagedCLI(p.command) ||
        /(^|\s)--serve(\s|$)/.test(p.command)
      )
        continue;
      // A pooled worker keeps --prewarm after being assigned real work. Only a
      // read-only ping proving this exact PID is idle may pass the guard.
      if (prewarmId(p.command) && (await this.prewarmIdle(p))) continue;
      throw new Error(
        "WorkBuddy 终端会话仍在运行，请先退出后再修改登录信息或恢复对话。",
      );
    }
  }
  async launch() {
    const executable = await this.executable();
    if (!executable)
      throw new Error("未找到 WorkBuddy，请在设置中指定安装路径。");
    if (this.platform === "darwin") {
      try {
        await this.run("/usr/bin/open", ["-a", executable], { timeout: 10000 });
      } catch {
        throw new Error("WorkBuddy 启动失败，请检查安装路径。");
      }
    } else
      await new Promise((resolve, reject) => {
        const child = spawn(executable, [], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.once("error", () =>
          reject(new Error("WorkBuddy 启动失败，请检查安装路径。")),
        );
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
    await this.waitForStartup(executable);
  }
  async waitForStartup(executable, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    let previous = new Set();
    do {
      await delay(400);
      const desktop = this.mainProcesses(await this.processes(), executable)
        .filter(isDesktop);
      if (desktop.some(({ pid }) => previous.has(pid))) return;
      previous = new Set(desktop.map(({ pid }) => pid));
    } while (Date.now() < deadline);
    throw new Error("未检测到 WorkBuddy 启动，请检查安装路径并手动打开客户端。");
  }
  async verifyAccount(readActive, id, { auth, data, startedAt }) {
    const authRoot = path.dirname(auth);
    const modern = path.basename(authRoot) === "auth" &&
      path.basename(path.dirname(authRoot)) !== "Public" &&
      path.basename(auth) === this.definition.authFile;
    const log = path.join(modern ? path.dirname(authRoot) : data, "logs", "daemon.log");
    const requireRestore = modern && (
      path.basename(path.dirname(authRoot)) === this.definition.data ||
      await exists(auth + ".migrated") || await exists(log)
    );
    let confirmedAt;
    const start = Date.now();
    for (let attempt = 0; ; attempt++) {
      await delay(250);
      if ((await readActive())?.id !== id)
        throw new Error("客户端没有接受目标账号，登录信息已发生变化。");
      if (attempt % 2 === 0) continue;
      const restored = await restoredIdentity(log, startedAt) ||
        (modern && await observedIdentity(auth, startedAt));
      if (restored && restored !== id)
        throw new Error("WorkBuddy 恢复了其他账号，请检查登录文件路径并重新保存目标账号。");
      if (restored) confirmedAt ??= Date.now();
      const now = Date.now();
      if (confirmedAt && now - confirmedAt >= 4000) break;
      if (!confirmedAt && !requireRestore && now - start >= 3000) break;
      if (!confirmedAt && now - start >= 20000)
        throw new Error("未能确认 WorkBuddy 恢复了目标账号，请检查客户端登录状态与数据目录。");
    }
    if (!(await this.status()).running)
      throw new Error("WorkBuddy 启动后已退出，请检查客户端后重试。");
  }
}
