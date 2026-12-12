# cloud-dsh

接在 [dsh-server-deployment](https://github.com/AnkoCD/dsh-server-deployment) 旁边。进程、私有目录和端口由 DSD 负责。本仓库做三件事：脚本和文件的沙箱出口、两个内置 app、主站账号桥接。

## 启动

先有正在运行的 DSD 网关（默认 `127.0.0.1:3100`）和主站 play-site。本仓库需要 Node.js 24.9 或更高，没有第三方依赖。

本机直接跑：

```powershell
$env:CLOUD_DSH_PLAY_SITE_URL = "http://127.0.0.1:3000"
$env:CLOUD_DSH_DSD_URL = "http://127.0.0.1:3100"
$env:CLOUD_DSH_PLAY_SITE_ORIGIN = "https://xx.yy.com"
$env:CLOUD_DSH_BRIDGE_TOKEN = "主站调用桥接用的令牌"
pnpm start
```

标准输出是监听地址。未设置 `CLOUD_DSH_PORT` 时绑在 `127.0.0.1` 的空闲端口上。前面的反向代理把 `https://dsh.<主站父域>` 转到这个地址。

在 DSD 那台 Linux 上用容器跑（一个实例，主机网络）：

```bash
docker compose up -d --build
```

先改 `docker-compose.yml` 里的主站地址、`CLOUD_DSH_PLAY_SITE_ORIGIN` 和 `CLOUD_DSH_BRIDGE_TOKEN`。桥接监听 `127.0.0.1:3200`。

## 开发环境

开发设备在 hosts 写入主站 `xxk.yy.com` 和子站 `dsh.xxk.yy.com`，指向本机。正式环境子站是 `dsh.xx.yy.com`。

跳转主站登录时，`redirect` 用当前这次请求的地址。从 `dsh.xxk.yy.com` 进来就传开发地址，从 `dsh.xx.yy.com` 进来就传正式地址。

## 桥接

桥接挂在 `https://dsh.<主站父域>`，浏览器从这里进 DSH。

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `CLOUD_DSH_HOST` | `127.0.0.1` | 桥接监听地址 |
| `CLOUD_DSH_PORT` | 空闲端口 | 桥接监听端口。容器里是 `3200` |
| `CLOUD_DSH_PLAY_SITE_URL` | `http://127.0.0.1:3000` | 主站接口根地址 |
| `CLOUD_DSH_DSD_URL` | `http://127.0.0.1:3100` | DSD 网关 |
| `CLOUD_DSH_USERS_SH` | `dsh-users.sh` | 建号、删号、改密、写 dskey 的脚本 |
| `CLOUD_DSH_PLAY_SITE_ORIGIN` | `https://xx.yy.com` | 浏览器打开的主站源，用来拼登录页。开发环境用 `https://xxk.yy.com` |
| `CLOUD_DSH_BRIDGE_TOKEN` | 空 | 主站调 `/bridge/*` 时放在 `Authorization: Bearer` |
| `CLOUD_DSH_SECRETS` | `bridge-secrets.json` | 桥接自己保存的 DSD 密码，不进页面 |

进入页面时：

1. 有 cloud-dsh cookie 且 DSD 网关 `GET /__gw/status` 接受，直接进入该用户的 DSH。
2. 否则用浏览器带来的 `play_site_token` 调主站 `GET /api/auth/me`。主站要返回已绑定的 DSD 用户 id。还没有账号时这次访问不建号。
3. 桥接用只有自己知道的密码向 DSD 换会话，种下 cookie `cloud_dsh`（HttpOnly，4 小时，不设 Domain）。
4. 最终没有主站登录态时，页面提示「请登录」，约 1.2 秒后当前窗口打开 `{主站}/login?from=cloud-dsh&redirect={当前地址}`。

`play_site_token` 的 Domain 要设成父域，子域才带得上。没有 `dskey` 时仍走 DSH 自己的填写页，不因此跳登录。

主站用令牌通知桥接，不走页面：

| 事件 | 请求 |
| --- | --- |
| 建号 | `POST /bridge/users`，正文 `{ "username": "alice" }` |
| 删号 | `DELETE /bridge/users/alice` |
| 退出 | `POST /bridge/logout`，正文 `{ "username": "alice" }` |
| 下发配置 | `POST /bridge/config`，正文 `{ "username": "alice", "dskey": "sk-..." }` |

用户名只能是字母、数字、下划线和连字符。桥接再在本机执行 `dsh-users.sh`：

| 动作 | 命令 |
| --- | --- |
| 建号 | `dsh-users.sh add <用户> <密码>`。已存在视为成功 |
| 删号 | `dsh-users.sh del <用户> --yes` |
| 改密（退出） | `dsh-users.sh passwd <用户> <密码>` |
| 写入 dskey | `dsh-users.sh set-key <用户> <dskey>` |

`dskey` 只进该用户的 `.credentials.yaml`，不进页面、cookie 和沙箱环境。

## 沙箱

DSH 的 Python / Node / Shell / 文件工具改为调用：

```powershell
pnpm sandbox-run -- --user alice --timeout 30s -- node script.js
```

`<用户>` 必须已在 DSD 里。工作根是该用户的 `workspace/`：

- 目录来自 `DSH_USERS_DIR`，否则是 `{DSH_BASE_DIR|/opt/deepseek-harness}/users/<用户>/workspace`
- 命令参数里指向这个目录以外的路径会被拒绝
- 环境只留 `PATH`、`LANG`、`TMPDIR`、`HOME`，没有 API Key
- 默认超时 30 秒，stdout / stderr 各截断到 1MB
- 每次执行往 `CLOUD_DSH_SANDBOX_LOG` 追加一行；未设置时写到用户目录的上一级 `gateway/sandbox.log`。`userId` 是 `dsh-<用户名小写>`

可选日志字段：`--workspace`、`--session`、`--agent`、`--task`、`--worker`、`--trace`。

## 应用

`apps/` 里带 `cd-app.json` 且有 `kind` 的目录才是 app。新建会话默认用 `kind` 为 `base` 的那一个。

| 目录 | 说明 |
| --- | --- |
| `apps/base` | 基础助手，也是其他 app 的模板 |
| `apps/rag-blank` | 继承 base，只改启动提示语 |

没有 `cd-app.json` 的依赖插件不会出现在选择里。安装走 DSH 已有的会话插件机制，装进该用户已有的实例。本服务不代建会话。

## Docker

本仓库用一个容器。DSD 仍在同一台 Linux 上：一个网关（`127.0.0.1:3100`），每个用户一个 DSH 进程。容器使用主机网络，所以 `127.0.0.1:3100` 就是这台机器上的 DSD，用户目录也是同一份 `/opt/deepseek-harness/users`。主站 play-site 另外部署，不放进这个容器。密码文件在卷 `cloud-dsh-data` 里。

沙箱命令在这个容器里执行，工作根仍是挂载进来的用户目录：

```bash
docker compose exec cloud-dsh sandbox-run -- --user alice --timeout 30s -- node script.js
```

## 检查

```powershell
pnpm test
pnpm smoke
```

`pnpm test` 用本地假主站和假 DSD。`pnpm smoke` 只检查默认 app 和沙箱隔离，不打开真实 DSH 页面。
