import { useState, useEffect, useRef, useCallback } from "react";
import { ExternalLink, Globe, ShieldCheck } from "lucide-react";
import { Button, mask, Modal } from "./components";
import { apiFor, providerNames, isWorkBuddy } from "./providers";
import type { Account, LoginTicket, Provider } from "./types";

type LoginProps = {
  ticket: LoginTicket;
  provider: Provider;
  privacy?: boolean;
  close: () => void;
  complete: () => void;
};

export function LoginModal(props: LoginProps) {
  const [desktop, setDesktop] = useState(props.ticket.mode === "desktop");
  const showDesktop = useCallback(() => setDesktop(true), []);
  return desktop
    ? <DesktopLoginModal {...props} />
    : <WebLoginModal {...props} onDesktop={showDesktop} />;
}

function WebLoginModal({
  ticket,
  provider,
  close,
  complete,
  onDesktop,
}: LoginProps & { onDesktop: () => void }) {
  const api = apiFor(provider);
  const [message, setMessage] = useState("请在官方网页完成登录或扫码授权。"),
    [failure, setFailure] = useState("");
  const completeRef = useRef(complete);
  completeRef.current = complete;
  useEffect(() => {
    let stopped = false,
      running = false;
    const timer = setInterval(async () => {
      if (stopped || running) return;
      if (Date.now() >= ticket.expiresAt) {
        setFailure("授权请求已过期，请关闭弹窗后重新开始。");
        clearInterval(timer);
        return;
      }
      running = true;
      try {
        const result = await api.pollLogin(ticket.id);
        if (!stopped && result.mode === "desktop") {
          clearInterval(timer);
          onDesktop();
        } else if (!stopped && result.done) {
          clearInterval(timer);
          completeRef.current();
        }
      } catch (e) {
        if (!stopped) {
          setFailure((e as Error).message);
          clearInterval(timer);
        }
      } finally {
        running = false;
      }
    }, 2500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ticket, api, onDesktop]);
  return (
    <Modal
      title="网页登录添加账号"
      subtitle={`在 ${providerNames[provider]} 官方页面授权，登录信息加密保存在本机。`}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>取消登录</Button>
          <Button
            primary
            icon={ExternalLink}
            disabled={!!failure}
            onClick={() => {
              void api
                .openLogin(ticket.id)
                .then(() =>
                  setMessage("官方授权页面已打开，完成后会自动保存账号。"),
                )
                .catch((e: Error) => setFailure(e.message));
            }}
          >
            打开官方登录页
          </Button>
        </>
      }
    >
      <div className="confirm-icon">
        <Globe size={26} />
      </div>
      <p className="confirmation-copy">{failure || message}</p>
      {!isWorkBuddy(provider) && (
        <p className="quiet-note">
          首次切换前，请在客户端登录这个账号并保存当前账号，关联完整登录资料。
        </p>
      )}
      <div className="inline-note">
        <ShieldCheck size={15} />
        授权有效期 5 分钟。添加账号后，当前客户端继续使用原来的身份。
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
  const run = async (action: () => Promise<void>) => {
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
