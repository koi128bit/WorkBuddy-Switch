import { useState, useEffect, useRef } from "react";
import { ExternalLink, Globe, ShieldCheck } from "lucide-react";
import { Button, mask, Modal } from "./components";
import { apiFor, providerNames, isWorkBuddy } from "./providers";
import type { Account, LoginTicket, Provider, WebLoginBlocked } from "./types";

type LoginProps = {
  ticket: LoginTicket;
  provider: Provider;
  privacy?: boolean;
  close: () => void;
  complete: () => void;
  restoreBackup?: () => void;
};

export function LoginModal(props: LoginProps) {
  if (isWorkBuddy(props.provider)) return <WorkBuddyLoginModal {...props} />;
  return <WebLoginModal {...props} />;
}

function WorkBuddyLoginModal(props: LoginProps) {
  const { restoreBackup } = props;
  const [desktop, setDesktop] = useState(false);
  const [ticket, setTicket] = useState(props.ticket);
  const active = useRef<LoginTicket | null>(props.ticket);
  const api = apiFor(props.provider);
  const renew = async () => {
    const previous = active.current;
    if (!previous) throw new Error("本次登录已取消。");
    const fresh = await api.startLogin();
    if (active.current !== previous) {
      await api.cancelLogin(fresh.id);
      throw new Error("本次登录已取消。");
    }
    active.current = fresh;
    setTicket(fresh);
    return fresh;
  };
  const leave = (next: () => void) => {
    const current = active.current;
    active.current = null;
    if (current) void api.cancelLogin(current.id);
    next();
  };
  const step = {
    ...props,
    ticket,
    complete: () => {
      active.current = null;
      props.complete();
    },
    close: () => leave(props.close),
    restoreBackup: restoreBackup && (() => leave(restoreBackup)),
  };
  return desktop
    ? <DesktopLoginModal {...step} />
    : <WebLoginModal {...step} renew={renew} onDesktop={() => setDesktop(true)} />;
}

const loginStages = {
  state: "申请官方登录链接",
  token: "等待网页授权结果",
  account: "读取已授权账号",
} as const;

function WebLoginModal({
  ticket, provider, close, complete, restoreBackup, renew, onDesktop,
}: LoginProps & { renew?: () => Promise<LoginTicket>; onDesktop?: () => void }) {
  const api = apiFor(provider);
  const [blocked, setBlocked] = useState<WebLoginBlocked | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [action, setAction] = useState<"web" | "desktop" | "growth" | null>(null);
  const busy = action !== null;
  const [expired, setExpired] = useState(false);
  const [failure, setFailure] = useState("");
  const completeRef = useRef(complete);
  completeRef.current = complete;

  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, ticket.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [ticket.expiresAt]);

  useEffect(() => {
    if (!waiting || expired) return;
    let stopped = false, running = false;
    const timer = setInterval(async () => {
      if (stopped || running) return;
      running = true;
      try {
        const result = await api.pollLogin(ticket.id);
        if (stopped) return;
        if (result.mode === "web-blocked") {
          clearInterval(timer);
          setBlocked(result);
          setWaiting(false);
        } else if (result.done) {
          clearInterval(timer);
          completeRef.current();
        }
      } catch (error) {
        if (!stopped) {
          clearInterval(timer);
          setWaiting(false);
          setFailure((error as Error).message);
        }
      } finally {
        running = false;
      }
    }, 2500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ticket.id, api, waiting, expired]);

  const run = async (name: "web" | "desktop" | "growth", perform: () => Promise<void>) => {
    setAction(name);
    setFailure("");
    try {
      await perform();
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setAction(null);
    }
  };
  const openWeb = async () => {
    let attempt = ticket;
    const timedOut = Date.now() >= ticket.expiresAt;
    if (!waiting || timedOut) setAttempts(count => count + 1);
    if (renew && (blocked || timedOut)) {
      setWaiting(false);
      attempt = await renew();
      setBlocked(null);
      setExpired(false);
    }
    const result = await api.openLogin(attempt.id);
    if (result?.mode === "web-blocked") {
      setBlocked(result);
      setWaiting(false);
    } else {
      setBlocked(null);
      setWaiting(true);
    }
  };
  const useDesktop = async () => {
    await api.chooseDesktopLogin(ticket.id);
    onDesktop?.();
  };

  let openLabel = "打开官方登录页";
  if (action === "web") openLabel = "正在打开官方登录页…";
  else if (expired && renew) openLabel = "重新发起网页授权";
  else if (blocked) openLabel = "重试网页授权";
  else if (waiting) openLabel = "重新打开官方登录页";

  return (
    <Modal
      title="网页登录添加账号"
      subtitle={`在 ${providerNames[provider]} 官方页面授权，登录信息加密保存在本机。`}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>取消登录</Button>
          {blocked && onDesktop && !expired && (
            <Button disabled={busy} onClick={() => void run("desktop", useDesktop)}>
              使用客户端快照
            </Button>
          )}
          <Button
            primary
            icon={ExternalLink}
            disabled={busy || (expired && !renew)}
            onClick={() => void run("web", openWeb)}
          >
            {openLabel}
          </Button>
        </>
      }
    >
      <div className="confirm-icon"><Globe size={26} /></div>
      <div aria-live="polite">
        {expired ? (
          <p className="confirmation-copy">
            {renew ? "本次登录请求已过期。点击「重新发起网页授权」可申请新的登录链接。" : "本次登录请求已过期，请关闭后重新开始。"}
          </p>
        ) : blocked ? (
          <p className="confirmation-copy">
            {attempts > 1 && `第 ${attempts} 次尝试仍受限。`}
            {loginStages[blocked.stage]}时，官方服务要求在浏览器顶层页面完成此步骤（HTTP 400，业务码 10001）。本次尚未取得独立网页授权。
          </p>
        ) : (
          <p className="confirmation-copy">
            {waiting ? "官方授权页面已打开，完成后会自动保存账号。" : "点击打开官方登录页，在系统浏览器中完成授权。"}
          </p>
        )}
        {isWorkBuddy(provider) && (blocked || expired || failure) && (
          <>
            <p className="quiet-note">
              已有此账号的加密授权备份时，可导入以恢复授权。客户端快照可用于本机切换账号。
            </p>
            <div className="page-actions">
              {restoreBackup && (
                <Button disabled={busy} onClick={restoreBackup}>导入授权备份</Button>
              )}
              {provider === "workbuddy" && (
                <Button
                  icon={ExternalLink}
                  disabled={busy}
                  onClick={() => void run("growth", () => api.openLink("growth"))}
                >
                  打开官方成长中心
                </Button>
              )}
            </div>
            {provider === "workbuddy" && (
              <p className="quiet-note">在官网核对当前登录的账号，按活动页面的提示签到、领取积分。</p>
            )}
          </>
        )}
        {failure && <p className="confirmation-copy" role="alert">{failure}</p>}
      </div>
      {!isWorkBuddy(provider) && (
        <p className="quiet-note">
          首次切换前，请在客户端登录这个账号并保存当前账号，关联完整登录资料。
        </p>
      )}
      <div className="inline-note">
        <ShieldCheck size={15} />
        本次登录请求有效期为 5 分钟。添加账号后，当前客户端继续使用原来的身份。
      </div>
    </Modal>
  );
}

function DesktopLoginModal({
  ticket,
  provider,
  privacy = true,
  close,
  complete,
}: LoginProps) {
  const api = apiFor(provider);
  const [current, setCurrent] = useState<Pick<Account, "id" | "nickname"> | null>(null);
  const [expired, setExpired] = useState(false);
  const [ticketExpired, setTicketExpired] = useState(false);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let stopped = false;
    let reading = false;
    const read = async () => {
      if (stopped || reading) return;
      if (Date.now() >= ticket.expiresAt) {
        setTicketExpired(true);
        clearInterval(timer);
        return;
      }
      reading = true;
      try {
        const result = await api.pollLogin(ticket.id);
        if (!stopped && result.mode === "desktop") {
          setCurrent(result.account);
          setExpired(result.expired);
          setReadError(result.readError ?? "");
        }
      } catch (error) {
        if (!stopped) {
          setCurrent(null);
          setReadError((error as Error).message);
        }
      } finally {
        reading = false;
      }
    };
    const timer = setInterval(() => void read(), 2500);
    void read();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [api, ticket.id, ticket.expiresAt]);

  const name = providerNames[provider];
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setActionError("");
    try {
      await action();
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!current) return;
    await api.confirmDesktopLogin(ticket.id, current.id);
    complete();
  };
  return (
    <Modal
      title="添加 WorkBuddy 账号"
      subtitle={`在 ${name} 桌面客户端登录要添加的账号，完成后回到这里确认保存。`}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>取消</Button>
          <Button
            icon={ExternalLink}
            disabled={busy || ticketExpired}
            onClick={() => void run(() => api.openLogin(ticket.id))}
          >
            打开 {name}
          </Button>
          <Button
            primary
            disabled={busy || !current || expired || ticketExpired}
            onClick={() => void run(save)}
          >
            确认保存账号
          </Button>
        </>
      }
    >
      <p className="confirmation-copy" aria-live="polite">
        {ticketExpired ? "本次添加请求已过期，请关闭后重新添加。" :
          readError || (current
            ? `客户端当前账号为 ${current.nickname}（${mask(current.id, privacy)}）${expired ? "，登录已过期，请重新登录。" : "。"}`
            : "正在等候客户端登录。请在官方客户端中点击登录，并在浏览器完成授权。")}
      </p>
      {actionError && (
        <p role="alert" className="confirmation-copy">{actionError}</p>
      )}
      <p className="quiet-note">
        重新登录同一账号后可以直接保存，已有备注和收藏会保留。客户端加密快照可用于本机切换，积分和 API 使用已有的独立授权。
      </p>
    </Modal>
  );
}
