修复 WorkBuddy 账号过期后，点击「添加账号」出现「网页登录服务暂不可用（HTTP 400）」的问题。[问题 #11](https://github.com/koi128bit/WorkBuddy-Switch/issues/11)

**如何重新添加账号**

1. 在 WorkBuddy Switch 进入「账号 → 添加账号」。
2. 如果看到「打开 WorkBuddy」，在官方桌面客户端登录目标账号，按浏览器提示完成授权。
3. 回到 Switch，核对显示的昵称与账号 ID，点击「确认保存账号」。同一账号会更新原记录并保留备注和收藏。

国内版登录服务在部分请求上要求通过浏览器顶层页面发起授权。新版能识别这一响应，并交由官方客户端完成登录。服务正常提供独立网页登录时，仍可使用「打开官方登录页」。[WorkBuddy 官方登录说明](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Installation-Win-Guide)

客户端加密快照可用于本机账号切换。积分和本机 API 仍需要该账号的有效独立授权。
