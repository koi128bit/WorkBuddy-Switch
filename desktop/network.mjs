// Electron main-process net.fetch injects Chromium Fetch Metadata headers
// (Sec-Fetch-Mode: no-cors, Sec-Fetch-Dest: empty, Sec-Fetch-Site: none).
// WorkBuddy/CodeBuddy CN auth endpoints (/v2/plugin/auth/state, /token and
// /token/refresh) reject Sec-Fetch-Mode: no-cors with HTTP 400 / 10001
// ("login auth route must be requested via top-level navigation").
// Stripping Sec-Fetch-* only on main-process requests preserves OS proxy
// handling through Chromium's network stack while matching non-browser clients.
export function stripFetchMetadataHeaders(headers) {
  const result = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (!/^sec-fetch-/i.test(key)) result[key] = value;
  }
  return result;
}

export function configureMainProcessFetchHeaders(targetSession) {
  if (!targetSession?.webRequest?.onBeforeSendHeaders) return;
  targetSession.webRequest.onBeforeSendHeaders(
    { urls: ["https://*/*", "http://*/*"] },
    (details, callback) => {
      if (typeof details.webContentsId === "number" && details.webContentsId > 0) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      callback({
        requestHeaders: stripFetchMetadataHeaders(details.requestHeaders),
      });
    },
  );
}
