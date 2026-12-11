# DSD 已知缺口

对照 DSH `0.2.2-rc.5`。由 DSD 处理，本项目不修。

1. 问题：建号未拉起进程，写入 `127.0.0.1:3101` 被拒绝。
   解决：建号同时拉起该用户的 DSH。
   原因：只有账号，没有进程。

2. 问题：保存 Key 失败，继续后要求 `?token=`。
   解决：改用新的写 Key 路径，回环请求可打开页面。
   原因：网关仍按旧接口转发。

3. 问题：对话报 `Not Found`。
   解决：`DEEPSEEK_BASE_URL` 改为 `https://api.deepseek.com/anthropic`。
   原因：现为 `https://api.deepseek.com`，Messages 打到不存在的 `/v1/messages`。
