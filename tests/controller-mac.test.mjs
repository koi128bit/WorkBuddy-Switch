import test from "node:test";
import assert from "node:assert/strict";
import { WorkBuddyController } from "../desktop/controller.mjs";

const app = "/Applications/WorkBuddy.app";
const active = { pid: 12345, command: `${app}/Contents/MacOS/WorkBuddy` };
const cli = {
  pid: 12346,
  command: `${app}/Contents/Resources/cli/codebuddy.mjs interactive`,
};

function controller(processes, run) {
  const result = new WorkBuddyController(() => ({}), {
    platform: "darwin",
    run,
  });
  result.executable = async () => app;
  result.processes = processes;
  return result;
}

test("already stopped WorkBuddy does not read a plist or send a quit request", async () => {
  const c = controller(async () => [], async () => assert.fail("unexpected command"));
  assert.equal(await c.stop(), false);
});

test("an interactive CLI prevents any quit request", async () => {
  const c = controller(async () => [active, cli], async () => assert.fail("unexpected command"));
  await assert.rejects(c.stop(), /终端会话仍在运行/);
});

test("stop targets the installed bundle and confirms that the process exited", async () => {
  let checks = 0;
  const calls = [];
  const c = controller(async () => ++checks === 1 ? [active] : [], async (cmd, args) => {
    calls.push({ cmd, args });
    return { stdout: cmd.endsWith("plutil") ? "com.tencent.workbuddy.mac\n" : "" };
  });
  assert.equal(await c.stop(), true);
  assert.equal(checks, 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, ["-e", 'tell application id "com.tencent.workbuddy.mac" to quit']);
});

test("macOS automation denial remains actionable at the controller boundary", async () => {
  const c = controller(async () => [active], async (cmd) => {
    if (cmd.endsWith("plutil")) return { stdout: "com.tencent.workbuddy.mac" };
    throw Object.assign(new Error("request failed"), { stderr: "(-1743)" });
  });
  await assert.rejects(c.stop(), /系统设置.*自动化/);
});

test("a CLI that starts during shutdown prevents successful completion", async () => {
  let checks = 0;
  const c = controller(async () => ++checks === 1 ? [active] : [cli], async (cmd) => ({
    stdout: cmd.endsWith("plutil") ? "com.tencent.workbuddy.mac" : "",
  }));
  await assert.rejects(c.stop(), /终端会话仍在运行/);
});
