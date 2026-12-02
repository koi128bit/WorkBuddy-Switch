修复 macOS 上 WorkBuddy 更新后，切换账号可能提示「WorkBuddy 未能正常退出」的问题。Switch 会读取所选 WorkBuddy.app 的实际标识，正常退出客户端后再切换账号。旧版客户端和自定义安装路径也受支持。感谢 arjuntam 提交修复。[PR #12](https://github.com/koi128bit/WorkBuddy-Switch/pull/12)

首次切换时，如果 macOS 询问是否允许 WorkBuddy Switch 控制 WorkBuddy，请点「允许」。如果曾经拒绝，可以在「系统设置 → 隐私与安全性 → 自动化」中开启这项权限后重试。

有交互式 CLI 会话时，请先结束该会话再切换。遇到等待退出超时或找不到应用时，Switch 会提示检查客户端窗口或安装路径。
