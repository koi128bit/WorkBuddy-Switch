import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { resolvePaths } from "../desktop/settings.mjs";
import { WorkBuddyController } from "../desktop/controller.mjs";

test("WorkBuddy prefers migrated state, including logout, without mixing editions or overriding custom auth", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "wb-paths-"));
  t.after(() => fs.rm(home, { recursive: true }));
  for (const platform of ["win32", "darwin", "linux"]) {
    const context = { platform, home: path.join(home, platform), env: {} };
    const legacy = resolvePaths({}, context).auth;
    const modern = path.join(context.home, ".workbuddy", "auth", "workbuddy-desktop.info");
    const global = { ...context, provider: "workbuddy-global" };
    const international = resolvePaths({}, global).auth;
    await fs.mkdir(path.dirname(legacy), { recursive: true });
    await fs.writeFile(legacy, "old");
    assert.equal(resolvePaths({ authPath: legacy }, context).auth, legacy);
    await fs.mkdir(path.dirname(modern), { recursive: true });
    assert.equal(resolvePaths({}, context).auth, legacy);
    for (const suffix of [".migrated", ".logged-out", ""]) {
      await fs.writeFile(modern + suffix, "present");
      assert.equal(resolvePaths({}, context).auth, modern);
      assert.equal(resolvePaths({ dataPath: home }, context).auth, modern);
      assert.equal(resolvePaths({ authPath: legacy }, context).auth, modern);
      const customFile = path.join(home, "custom.info");
      assert.equal(resolvePaths({ authPath: customFile }, context).auth, customFile);
      if (platform === "win32")
        assert.equal(resolvePaths({ authPath: legacy.toUpperCase() }, context).auth, modern);
      assert.equal(resolvePaths({}, global).auth, international);
      await fs.unlink(modern + suffix);
    }
    const custom = path.join(context.home, "custom");
    const moved = path.join(custom, "auth", path.basename(modern));
    await fs.mkdir(path.dirname(moved), { recursive: true });
    await fs.writeFile(moved, "present");
    assert.equal(resolvePaths({ dataPath: custom }, context).auth, moved);
    assert.equal(resolvePaths({}, { ...context, env: { WORKBUDDY_CONFIG_DIR: custom } }).auth, moved);
  }
});

const launcher = String.raw`D:\Program Files\WorkBuddy\WorkBuddy.exe`;
const versioned = String.raw`D:\Program Files\WorkBuddy\versions\5.13.1\WorkBuddy-app.exe`;
const proc = (executable, args = "", pid = 41) => ({
  pid, executable, command: `"${executable}" ${args}`,
});
const windows = (run) => new WorkBuddyController(() => ({}), { platform: "win32", run });

test("Windows recognizes only the selected install's legacy or versioned WorkBuddy", async () => {
  const c = windows();
  const ui = proc(versioned.toUpperCase());
  const unrelated = [
    proc(versioned.replace("D:", "C:")),
    proc(versioned.replace("WorkBuddy-app", "WorkBuddyAI-app")),
    proc(versioned.replace("5.13.1", "other")),
    proc(versioned.replace("versions", "downloads")),
    proc(versioned.replace("WorkBuddy-app", "WorkBuddy Switch")),
    proc(versioned, "resources\\cli\\bin\\codebuddy.mjs interactive"),
  ];
  assert.deepEqual(c.mainProcesses([...unrelated, ui], launcher), [ui]);
  assert.deepEqual(c.mainProcesses([proc(launcher)], launcher), [proc(launcher)]);
  const cli = proc("node.exe", versioned.replace("WorkBuddy-app.exe", "resources\\cli\\bin\\codebuddy.mjs interactive"));
  await assert.rejects(c.ensureNoCLI([cli], launcher), /终端会话/);
  await assert.rejects(c.ensureNoCLI([
    { ...cli, command: cli.command.replaceAll("\\", "/") },
  ], launcher), /终端会话/);
  await assert.rejects(c.ensureNoCLI([
    proc("node.exe", "/fixture/cli/bin/codebuddy interactive"),
  ], "/fixture"), /终端会话/);
  await c.ensureNoCLI([{ ...cli, command: cli.command.replace("D:", "C:") }], launcher);
});

test("Windows quits the versioned UI only and waits for its helpers to exit", async () => {
  const killed = [];
  const c = windows(async (cmd, args) => {
    assert.equal(cmd, "taskkill.exe");
    killed.push(args);
  });
  const renderer = proc(versioned, "--type=renderer", 42);
  const daemon = proc(versioned, "resources\\app.asar\\main\\daemon-app-server-entry.js", 43);
  const states = [[proc(versioned), renderer, daemon], [daemon], []];
  c.executable = async () => launcher;
  c.processes = async () => states.shift();
  assert.equal(await c.stop(), true);
  assert.deepEqual(killed, [["/PID", "41"]]);
  assert.equal(states.length, 0);
});

test("launch detection waits through a stub exit, a gap and background processes", async () => {
  const c = windows();
  const states = [[proc(launcher)], [], [proc(versioned, "--type=gpu-process")],
    [proc(versioned, "main\\daemon-app-server-entry.js")], [proc(versioned)], [proc(versioned)]];
  c.processes = async () => states.shift();
  await c.waitForStartup(launcher);
  assert.equal(states.length, 0);
  c.processes = async () => [];
  await assert.rejects(c.waitForStartup(launcher, 1), /未检测到 WorkBuddy 启动/);
});

test("5.13.2 rejects a false success when only the file changed, without disclosing the restored UID", async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "wb-confirm-"));
  t.after(() => fs.rm(data, { recursive: true }));
  const auth = path.join(data, "auth", "workbuddy-desktop.info");
  await fs.mkdir(path.dirname(auth));
  await fs.mkdir(path.join(data, "logs"));
  const file = path.join(data, "logs", "daemon.log");
  const startedAt = Date.now();
  const entry = (uid, time = startedAt, event = "sessionRestored") => JSON.stringify({
    timestamp: new Date(time).toISOString(), scope: "daemon-server:FirstScreen-107526",
    message: [`event=${event} totalMs=32 tsMs=${time} uid=${uid}`],
  }) + "\n";
  const c = windows();
  c.status = async () => ({ running: true });
  const verify = () => c.verifyAccount(async () => ({ id: "target" }), "target", { data, auth, startedAt });
  await fs.writeFile(file, entry("target", startedAt - 10000) + entry("private-old-id"));
  await assert.rejects(verify(), (error) =>
    /恢复了其他账号/.test(error.message) && !error.message.includes("private-old-id"));
  await fs.writeFile(file, entry("private-old-id", startedAt - 10000) + "bad log\n" + entry("target"));
  await verify();
  await fs.appendFile(file, entry("private-old-id", Date.now(), "subject-next#2"));
  await assert.rejects(verify(), /恢复了其他账号/);
});

test("when daemon logs are unavailable a fresh session observation reports a mismatched login", async (t) => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "wb-observe-"));
  t.after(() => fs.rm(data, { recursive: true }));
  const auth = path.join(data, "auth", "workbuddy-desktop.info");
  await fs.mkdir(path.dirname(auth));
  const startedAt = Date.now();
  await fs.writeFile(auth + ".migrated", "{}");
  await fs.writeFile(auth + ".old.observation.json", JSON.stringify({
    version: 1, updatedAt: startedAt - 1, active: true, identity: { userId: "target" },
  }));
  await fs.writeFile(auth + ".current.observation.json", JSON.stringify({
    version: 1, updatedAt: startedAt, active: true, identity: { userId: "other" },
  }));
  await assert.rejects(windows().verifyAccount(async () => ({ id: "target" }), "target",
    { data, auth, startedAt }), /恢复了其他账号/);
});
