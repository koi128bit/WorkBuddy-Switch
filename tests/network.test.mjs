import test from "node:test";
import assert from "node:assert/strict";
import {
  stripFetchMetadataHeaders,
  configureMainProcessFetchHeaders,
} from "../desktop/network.mjs";

test("stripFetchMetadataHeaders removes Sec-Fetch-* case-insensitively and preserves auth headers", () => {
  const cleaned = stripFetchMetadataHeaders({
    "Content-Type": "application/json",
    "X-Client-Platform": "web",
    Authorization: "Bearer fixture-token",
    "X-Refresh-Token": "fixture-refresh",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-Mode": "no-cors",
    "sec-fetch-dest": "empty",
    "SEC-FETCH-USER": "?1",
  });
  assert.deepEqual(cleaned, {
    "Content-Type": "application/json",
    "X-Client-Platform": "web",
    Authorization: "Bearer fixture-token",
    "X-Refresh-Token": "fixture-refresh",
  });
});

test("configureMainProcessFetchHeaders strips Sec-Fetch-* only on main-process requests", () => {
  let filter = null;
  let listener = null;
  configureMainProcessFetchHeaders({
    webRequest: {
      onBeforeSendHeaders(registeredFilter, registeredListener) {
        filter = registeredFilter;
        listener = registeredListener;
      },
    },
  });
  assert.deepEqual(filter, { urls: ["https://*/*", "http://*/*"] });
  assert.equal(typeof listener, "function");

  let mainResult = null;
  listener(
    {
      url: "https://www.codebuddy.cn/v2/plugin/auth/state?platform=workbuddy",
      requestHeaders: {
        "Content-Type": "application/json",
        "X-Client-Platform": "web",
        "Sec-Fetch-Mode": "no-cors",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Site": "none",
      },
    },
    (value) => {
      mainResult = value;
    },
  );
  assert.deepEqual(mainResult.requestHeaders, {
    "Content-Type": "application/json",
    "X-Client-Platform": "web",
  });

  let rendererResult = null;
  listener(
    {
      url: "https://www.codebuddy.cn/login",
      webContentsId: 1,
      requestHeaders: {
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Dest": "document",
      },
    },
    (value) => {
      rendererResult = value;
    },
  );
  assert.deepEqual(rendererResult.requestHeaders, {
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Dest": "document",
  });
});
