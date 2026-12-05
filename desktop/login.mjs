import { randomUUID } from "node:crypto";
import { parseAuth } from "./auth.mjs";
import { clientDefinition } from "./client-registry.mjs";

const stages = {
  state: "申请官方登录链接",
  token: "等待网页授权结果",
  account: "读取已授权账号",
};

class TopLevelLoginRequired extends Error {
  constructor(stage) {
    super("官方服务要求在浏览器顶层页面完成登录。");
    this.stage = stage;
  }
}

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
  async json(stage, url, options = {}) {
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
      throw new Error(`${stages[stage]}时无法连接网页登录服务，请检查网络后重试。`);
    }
    const body = await response.json().catch(() => null);
    const code = body?.code;
    if (
      response.status === 400 && String(code) === "10001" &&
      /^login auth route must be requested via top-level navigation[.!]?$/i.test(
        String(body?.message ?? body?.msg ?? "").trim(),
      )
    ) throw new TopLevelLoginRequired(stage);

    const pending = stage === "token" && String(code) === "11217";
    if (!response.ok || (code != null && !["0", "200"].includes(String(code)) && !pending)) {
      const numericCode = (typeof code === "string" || typeof code === "number") && /^-?\d{1,10}$/.test(String(code));
      const detail = `HTTP ${response.status}${numericCode ? `，业务码 ${code}` : ""}`;
      throw new Error(`${stages[stage]}失败（${detail}）。`);
    }
    if (!body || typeof body !== "object")
      throw new Error(`${stages[stage]}时收到无法识别的响应（HTTP ${response.status}）。`);
    return body;
  }
  start() {
    const id = randomUUID(), expiresAt = Date.now() + 300000;
    this.ticket = { id, expiresAt, mode: "web" };
    return { id, expiresAt, mode: "web" };
  }
  blockWeb(ticket, stage) {
    this.ensureCurrent(ticket);
    this.ticket = { id: ticket.id, expiresAt: ticket.expiresAt, mode: "web-blocked", stage };
    return { mode: "web-blocked", stage };
  }
  async openWeb(id, openBrowser) {
    const ticket = this.require(id);
    if (ticket.mode === "desktop" || ticket.opening)
      throw new Error("当前请求无法再次打开网页登录。");
    ticket.opening = true;
    try {
      if (!ticket.url) {
        const { origin, oauthPlatform } = this.definition;
        const response = await this.json(
          "state", `${origin}/v2/plugin/auth/state?platform=${oauthPlatform}`,
          { method: "POST", body: "{}" },
        );
        this.ensureCurrent(ticket);
        const state = response.data?.state;
        if (typeof state !== "string" || !state || state.length > 500)
          throw new Error("登录服务未返回有效授权请求。");
        const fallback = new URL("/login", origin);
        fallback.search = new URLSearchParams({ platform: oauthPlatform, state }).toString();
        ticket.url = officialLoginURL(
          response.data.authUrl || response.data.auth_url || response.data.url || fallback.href,
          this.definition.id,
        );
        ticket.state = state;
      }
      try {
        await openBrowser(ticket.url);
      } catch {
        throw new Error("系统浏览器未能打开官方登录页，请检查默认浏览器后重试。");
      }
      this.ensureCurrent(ticket);
      ticket.mode = "web";
      ticket.opened = true;
      delete ticket.stage;
      return { mode: "web" };
    } catch (error) {
      if (error instanceof TopLevelLoginRequired)
        return this.blockWeb(ticket, error.stage);
      throw error;
    } finally {
      ticket.opening = false;
    }
  }
  chooseDesktop(id) {
    const ticket = this.require(id);
    if (ticket.mode !== "web-blocked" || ticket.opening)
      throw new Error("请先确认网页登录状态，再选择客户端快照。");
    this.ticket = { id, expiresAt: ticket.expiresAt, mode: "desktop" };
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
  ensureCurrent(ticket) {
    if (this.require(ticket.id) !== ticket)
      throw new Error("登录方式已变更，请重新确认。");
  }
  async poll(id) {
    const ticket = this.require(id);
    if (ticket.mode !== "web" || !ticket.opened || ticket.opening) return null;
    try {
      return await this.pollWeb(ticket);
    } catch (error) {
      if (error instanceof TopLevelLoginRequired) {
        this.blockWeb(ticket, error.stage);
        return null;
      }
      if (this.ticket === ticket)
        this.ticket = { id, expiresAt: ticket.expiresAt, mode: "web" };
      throw error;
    }
  }
  async pollWeb(ticket) {
    const origin = this.definition.origin;
    const response = await this.json(
      "token",
      `${origin}/v2/plugin/auth/token?state=${encodeURIComponent(ticket.state)}`,
    );
    this.ensureCurrent(ticket);
    if (String(response.code) === "11217") return null;
    const data = response.data;
    const token = data?.accessToken ?? data?.access_token;
    if (typeof token !== "string" || !token) return null;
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
      "account",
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
    this.ensureCurrent(ticket);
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
