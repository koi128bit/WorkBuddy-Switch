import { randomUUID } from "node:crypto";
import { parseAuth } from "./auth.mjs";
import { clientDefinition } from "./client-registry.mjs";

class TopLevelLoginRequired extends Error {}

function expired(document) {
  return document.tokenExpiresAt !== null && document.tokenExpiresAt <= Date.now();
}

export function officialLoginURL(url, provider = "workbuddy") {
  const global = provider === "workbuddy-global";
  const parsed = new URL(url);
  if (
    parsed.protocol !== "https:" ||
    !(
      global
        ? ["www.workbuddy.ai", "workbuddy.ai"]
        : ["www.codebuddy.cn", "www.workbuddy.cn"]
    ).includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.port
  )
    throw new Error("登录服务返回了无法信任的授权地址。");
  return parsed.toString();
}
export class Login {
  constructor(request, provider = "workbuddy") {
    this.request = request;
    this.definition = clientDefinition(provider);
    if (this.definition.product !== "workbuddy")
      throw new Error("请选择 WorkBuddy 客户端。");
  }
  async json(url, options = {}) {
    let response;
    try {
      response = await this.request(url, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          "Content-Type": "application/json",
          "X-Client-Platform": "web",
          ...(options.headers || {}),
        },
      });
    } catch {
      throw new Error("无法连接网页登录服务，请检查网络后重试。");
    }
    if (!response.ok) {
      if (response.status === 400) {
        const body = await response.json().catch(() => null);
        if (
          String(body?.code) === "10001" &&
          /^login auth route must be requested via top-level navigation[.!]?$/i.test(
            String(body?.message ?? body?.msg ?? "").trim(),
          )
        ) throw new TopLevelLoginRequired();
      }
      throw new Error(`网页登录服务暂不可用（HTTP ${response.status}）。`);
    }
    try {
      return await response.json();
    } catch {
      throw new Error("网页登录服务返回了未知数据。");
    }
  }
  async start() {
    const origin = this.definition.origin;
    const ticket = { id: randomUUID(), expiresAt: Date.now() + 300000 };
    this.ticket = ticket;
    try {
      const response = await this.json(
        `${origin}/v2/plugin/auth/state?platform=${this.definition.oauthPlatform}`,
        { method: "POST", body: "{}" },
      );
      this.require(ticket.id);
      const state = response.data?.state;
      if (typeof state !== "string" || !state || state.length > 500)
        throw new Error("登录服务未返回有效授权请求。");
      ticket.url = officialLoginURL(
        response.data.authUrl || response.data.auth_url || response.data.url ||
          `${origin}/login?state=${encodeURIComponent(state)}`,
        this.definition.id,
      );
      ticket.state = state;
    } catch (error) {
      if (!(error instanceof TopLevelLoginRequired)) {
        this.cancel(ticket.id);
        throw error;
      }
      this.require(ticket.id);
      ticket.mode = "desktop";
    }
    return { id: ticket.id, expiresAt: ticket.expiresAt, mode: ticket.mode ?? "web" };
  }
  require(id) {
    if (
      !this.ticket ||
      this.ticket.id !== id ||
      this.ticket.expiresAt <= Date.now()
    )
      throw new Error("网页登录请求已过期，请重新开始。");
    return this.ticket;
  }
  cancel(id) {
    if (this.ticket?.id === id) this.ticket = null;
  }
  async poll(id) {
    const ticket = this.require(id);
    if (ticket.mode === "desktop") return null;
    try {
      return await this.pollWeb(ticket);
    } catch (error) {
      if (!(error instanceof TopLevelLoginRequired)) throw error;
      this.require(id);
      this.ticket = { id, expiresAt: ticket.expiresAt, mode: "desktop" };
      return null;
    }
  }
  async pollWeb(ticket) {
    const origin = this.definition.origin;
    const response = await this.json(
      `${origin}/v2/plugin/auth/token?state=${encodeURIComponent(ticket.state)}`,
    );
    const data = response.data;
    const token = data?.accessToken ?? data?.access_token;
    if (typeof token !== "string" || !token) {
      if (response.code != null && ![0, 200, 11217].includes(Number(response.code)))
        throw new Error("网页登录请求已失效或被拒绝，请重新添加账号。");
      return null;
    }
    const domain = data.domain || new URL(origin).hostname;
    if (
      !(
        this.definition.region === "global"
          ? ["workbuddy.ai", "www.workbuddy.ai"]
          : [
              "codebuddy.cn",
              "www.codebuddy.cn",
              "workbuddy.cn",
              "www.workbuddy.cn",
            ]
      ).includes(domain)
    )
      throw new Error("登录凭据的服务域名不匹配，已停止保存。");
    const responseProfile = await this.json(
      `${origin}/v2/plugin/login/account?state=${encodeURIComponent(ticket.state)}`,
      { headers: { Authorization: `Bearer ${token}`, "X-Domain": domain } },
    );
    if (!responseProfile.data?.uid)
      throw new Error("网页登录未返回有效账号信息。");
    const document = parseAuth(
      JSON.stringify({
        account: responseProfile.data,
        auth: {
          ...data,
          accessToken: token,
          refreshToken: data.refreshToken ?? data.refresh_token,
          domain,
          expiresAt:
            data.expiresAt ??
            (data.expiresIn
              ? Date.now() + Number(data.expiresIn) * 1000
              : null),
        },
        allAccounts: [responseProfile.data],
      }),
    );
    this.require(ticket.id);
    return document;
  }
  async desktopAccount(id, store) {
    if (this.require(id).mode !== "desktop")
      throw new Error("当前请求不属于客户端登录。");
    const document = await store.active();
    this.require(id);
    return document;
  }
  async desktopStatus(id, store) {
    let document;
    try {
      document = await this.desktopAccount(id, store);
    } catch (error) {
      if (this.require(id).mode !== "desktop") throw error;
      return {
        done: false,
        mode: "desktop",
        account: null,
        expired: false,
        readError: "暂时无法读取客户端登录，请确认 WorkBuddy 已完成登录，并检查设置中的登录文件路径。",
      };
    }
    return {
      done: false,
      mode: "desktop",
      account: document ? { id: document.id, nickname: document.nickname } : null,
      expired: !!document && expired(document),
    };
  }
  async confirmDesktop(id, accountId, store) {
    return store.exclusive(async () => {
      const document = await this.desktopAccount(id, store);
      if (!document || document.id !== accountId)
        throw new Error("客户端登录的账号已变化，请确认当前显示的账号后再保存。");
      if (expired(document))
        throw new Error("客户端登录已过期，请先在 WorkBuddy 中重新登录。");
      await store.capture(document);
      this.cancel(id);
      store.log("已保存用户确认的 WorkBuddy 客户端账号。");
    });
  }
}
