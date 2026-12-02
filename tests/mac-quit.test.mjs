import test from 'node:test';
import assert from 'node:assert/strict';
import { requestMacQuit } from '../desktop/mac-quit.mjs';

test('uses bundle from installed Info.plist, including a custom path with spaces', async () => {
  const calls = [];
  await requestMacQuit('/Users/test/Apps/WorkBuddy Custom.app', async (...args) => {
    calls.push(args);
    return { stdout: calls.length === 1 ? 'com.tencent.workbuddy.mac\n' : '' };
  });
  assert.equal(calls[0][0], '/usr/bin/plutil');
  assert.equal(calls[0][1].at(-1), '/Users/test/Apps/WorkBuddy Custom.app/Contents/Info.plist');
  assert.deepEqual(calls[1][1], ['-e', 'tell application id "com.tencent.workbuddy.mac" to quit']);
  assert.equal(calls[1][2].timeout, 10000);
});

test('legacy WorkBuddy identifier remains supported', async () => {
  let script;
  await requestMacQuit('/Applications/WorkBuddy.app', async (cmd, args) => {
    if (cmd.endsWith('plutil')) return { stdout: 'com.workbuddy.workbuddy' };
    script = args[1]; return { stdout: '' };
  });
  assert.match(script, /com\.workbuddy\.workbuddy/);
});

for (const value of ['', 'com.test" & do shell script "bad', 'com.test\ncom.other']) {
  test(`invalid plist identifier never sends Apple Events: ${JSON.stringify(value)}`, async () => {
    let count = 0;
    await assert.rejects(requestMacQuit('/Applications/WorkBuddy.app', async () => {
      count++; return { stdout: value };
    }), /无法读取/);
    assert.equal(count, 1);
  });
}

for (const [name, error, expected] of [
  ['automation denied', { stderr: 'Not authorized to send Apple events. (-1743)' }, /自动化/],
  ['timeout', { killed: true }, /超时/],
  ['Apple Event timeout', { stderr: '(-1712)' }, /超时/],
  ['missing app', { stderr: '(-10814)' }, /安装路径/],
  ['unknown error', { stderr: 'private details' }, /未接受正常退出请求/],
]) {
  test(name, async () => {
    await assert.rejects(requestMacQuit('/Applications/WorkBuddy.app', async (cmd) => {
      if (cmd.endsWith('plutil')) return { stdout: 'com.tencent.workbuddy.mac' };
      throw error;
    }), expected);
  });
}

test('unreadable plist does not fall back to a guessed application', async () => {
  let calls = 0;
  await assert.rejects(requestMacQuit('/missing.app', async () => {
    calls++; throw new Error('missing plist');
  }), /无法读取/);
  assert.equal(calls, 1);
});
