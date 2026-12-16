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
    await fs.mkdir(path.dirname(modern), { recursive: true });
    assert.equal(resolvePaths({}, context).auth, legacy);
    for (const suffix of [".migrated", ".logged-out", ""]) {
      await fs.writeFile(modern + suffix, "present");
      assert.equal(resolvePaths({}, context).auth, modern);
      assert.equal(resolvePaths({ dataPath: home }, context).auth, modern);
      assert.equal(resolvePaths({ authPath: legacy }, context).auth, legacy);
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
