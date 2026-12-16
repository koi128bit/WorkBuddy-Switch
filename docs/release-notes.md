本次更新修复新版 WorkBuddy 的账号切换和 Windows 启动检测问题。

- [#19 切换后仍停在原账号](https://github.com/koi128bit/WorkBuddy-Switch/issues/19)　自动识别 WorkBuddy 5.13.1 迁移后的登录文件。保存、切换和重启核验使用客户端当前的登录位置。已退出登录时，不再把旧文件中的账号显示为当前账号。旧版客户端仍可使用原目录。
- [#18 Windows 提示未检测到启动](https://github.com/koi128bit/WorkBuddy-Switch/issues/18)　识别同一安装目录下的启动器和版本子目录中的主程序。启动时等待主进程稳定运行，退出时等待相关进程结束后再写入登录信息。

**升级提示**　使用自动发现的用户无需改设置。若曾手动指定旧的 `CodeBuddyExtension` 登录文件，请在「设置 → 连接与路径」中清空「登录信息文件」并保存路径配置。Windows 安装路径仍可选择安装目录下的 `WorkBuddy.exe`，无需每次升级后重新选择版本子目录。
