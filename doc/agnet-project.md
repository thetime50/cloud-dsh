# cloud-dsh 项目说明

方案：

- 多用户 DSH 使用 [dsh-server-deployment](https://github.com/AnkoCD/dsh-server-deployment)（下称 DSD）
- 本项目负责 DSD 缺少或不满足要求的资源管理、沙箱管理和监控，以及账号对接

进行插件开发时可以参考本地 DSH 创造模式里面提供的方法和工具。

## 需求

一个 Linux 环境里跑 dsh-server-deployment。用户、登录、每个用户一个 DSH 进程、私有目录、API Key、CPU / 内存帽由它负责。

本项目补上它缺少的部分。路由、创建和删除 DSH 环境、用命令指定 `DSH_HOME` 不在本项目里。

本项目最核心的功能是应用（app）。创建新会话时要选择使用哪个 app，默认是基础 app agent。

1. 基础 app agent：特殊的 app agent，安全的全功能基础 agent，提供平台的基础功能，也是其他 app 的模板。新建会话不另选时用它
2. 场景 app：按一个场景定制，例如办公、单词记忆、项目调研

能力	限制策略  
Python/Node.js/Shell	在沙箱内执行，限制 CPU、内存、执行时间（可开关）  
文件读取	仅允许该用户自己的 DSD 环境  
文件写入	自己的 DSD 环境，限制目录、磁盘容量（区分只读区域和读写区域；数据、归档等不可见区域不进入沙箱）  
网络访问	通过受控代理访问，流量限制（请求来源：沙箱、浏览器，可以知道来源的用户）  
浏览器	通过代理，给一个轻量无头浏览器，限制资源，用户 context 隔离，只允许有限的安全操作  
MCP	默认禁止。白名单、工具级权限、工作区级安装（区分客户需求能力和框架基础设施能力，如数据库、RAG。基础设施的密钥、端口和多余指令不暴露）  
	（用户安装 MCP 预留 / 当前禁止，基础设施能力用一个公共窗口插件管控）  
Skill	允许生成，脚本必须在沙箱执行，工作区级安装  
DSH Plugin	默认禁止。白名单（系统内的安全镜像）。当前装进该用户已有的 DSH 实例；工作空间、会话上的安装预留  
SubAgent	限制数量、递归深度  
后台任务	限制并发、运行时间  
网络、CPU、内存、磁盘配额	容器内监控和限制。知道哪个任务占用大、网络请求多、来自哪个用户  
LLM	用户自己的 token、配额、费用上限  
API Key	服务端托管，禁止脚本读取  

### 阶段

- 0.0.0 实现功能，不管权限。沙箱只做兜底：工作根用该用户已有 DSD 环境，越界拒绝，API Key 不进沙箱。CPU / 内存用部署方案已有的 systemd 限额
  - DSH 数据、提醒、文件、RAG、通知，其他全禁止
- 0.1.0 基本权限和功能
- 0.2.0 完整权限和功能

## 一、项目框架

```
浏览器
  → dsh-server-deployment
      登录、反代
      一用户一个 DSH 进程，系统账号 dsh-<name>
      DSH_HOME 为 0700 私有目录
      systemd：MemoryMax=2G，CPUQuota=200%
  → 应用（本仓库，核心）
      带 app 标志的 DSH 插件
      新建会话时选择，默认基础 app agent
  → 沙箱管理（本仓库）
      Python / Node / Shell，以及这次执行能碰到的文件
      工作根 = 该用户已有工作区
  → 资源管理与监控（本仓库）
      CPU / 内存帽沿用上面的 systemd 限额，本仓库记录用量
      磁盘、网络、LLM 计量在 0.1.0 及以后
      按该用户的系统账号记账
```

权限采用交集模型：

实际权限 = 平台权限 ∩ 用户权限 ∩ 工作区权限 ∩ Agent 权限 ∩ 任务权限

下级只能缩小权限，不能扩大权限。

多用户这层壳相对一个 DSH 进程是小头。每多一个在线用户，增加的是另一个完整 DSH 进程。网关全用户共享一份，常驻按约 80 MB 估算，约占一个刚重启的 DSH（472 MB）的 17%。10 个这样的用户同时在线时，壳约占这部分内存的 1.7%。数量和出处见 `doc/research/agent-research.md` 第二节。

## 二、代码架构

### 1. dsh-server-deployment

用户、登录、每个用户一个 DSH 进程、私有目录、端口、API Key、CPU / 内存帽。本仓库不实现路由，不创建或删除 DSH 环境，不用命令指定 `DSH_HOME`。

### 2. 应用（app）

本项目最核心的功能。一个 app 对应一个场景，是带有 app 标志的 DSH 插件。没有这个标志的是一般 DSH 插件，不出现在新建会话的选择里。

插件里放这个场景要用的东西：工具、应用提示词、Skill、MCP、依赖的其他 DSH 插件，以及其他 DSH 插件架构里的东西。依赖本身是一般插件，除非它自己也带 app 标志。

安装走 DSH 已有的会话插件机制。当前位置是该用户已有的 DSH 实例。工作空间、会话上的安装预留。

### 3. 沙箱

让该用户 DSH 的 Python / Node / Shell 和文件读写走沙箱。工作根是 DSD 已经建好的该用户工作区。共享只读的是 DSH 安装树。API Key、其他用户目录、网关数据不进入这次执行。

### 4. 资源管理与监控

CPU、内存帽用 DSD 的 systemd 限额，本仓库记录用量。磁盘、网络、LLM 计量在后续版本。记账身份取系统账号 `dsh-<name>`，不采用脚本自报的 id。

### 5. 账号对接

补 DSD 缺少的账号对接。不在这里建用户表，也不做实例的增删启停。

### 6. 支持 / 管理页面（预留）

（Nuxt，`/manage`）

- 应用列表页
- 后台资源监控页
- 后台安全监控页

## 三、完整能力管控清单

| 能力 | 限制策略 | 实现层 |
| --- | --- | --- |
| Python / Node / Shell | 按需沙箱、资源限制、独立开关 | 本仓库沙箱 |
| 文件读取 | DSD 环境隔离、目录白名单 | 部署侧用户私有目录 + 本仓库沙箱 |
| 文件写入 | 可写目录、磁盘配额 | 本仓库沙箱 + 文件系统配额 |
| 网络访问 | 强制代理、域名/IP 限制、流量配额 | 本仓库 Network Gateway |
| 浏览器 | 独立浏览器上下文或进程、资源限制、操作白名单 | 本仓库 Browser Pool |
| MCP | 默认禁止、工作区级授权、Tool 级白名单 | 本仓库 MCP Gateway |
| Skill | 工作区级安装、允许生成、脚本沙箱执行 | DSH + 本仓库沙箱 |
| DSH Plugin | 默认禁止、仅平台审核插件。当前装进该用户已有实例；工作空间与会话安装预留 | 一般插件归 DSH。带 app 标志的才是 app |
| SubAgent | 数量、递归深度、权限继承 | DSH |
| 后台任务 | 并发、运行时间、任务取消 | DSH |
| CPU / 内存 | 用户、任务级配额 | 部署方案 systemd `MemoryMax` / `CPUQuota`；用量由本仓库记录 |
| 磁盘 | 用户总配额、DSD 环境子配额 | 本仓库 Storage |
| LLM | Token、费用、模型白名单 | 本仓库 Model Gateway |
| API Key | 服务端托管、禁止脚本访问 | dsh-server-deployment（`.credentials.yaml`，0600） |
| 基础设施 | 仅暴露业务接口 | 本仓库 Internal MCP / Tool |

0.0.0 只落实沙箱兜底和部署方案已有的 CPU / 内存帽。网络、浏览器、MCP、磁盘配额、LLM 计量留到 0.1.0、0.2.0。

## 四、工作区存储

不另建一套用户目录，也不给每个用户单独建磁盘。工作区用 dsh-server-deployment 已经建好的私有目录。磁盘配额用文件系统的目录级配额。

```
/opt/deepseek-harness/                 共享只读：DSH 与依赖
  users/<user>/                        0700，属主 dsh-<user>，即该用户的 DSH_HOME
    .credentials.yaml                  0600，API Key，不进入沙箱
    workspace/                         沙箱工作根
```

| 存储方案 | 特点 |
| --- | --- |
| XFS Project Quota | 目录级配额，推荐 |
| Btrfs Subvolume | 子卷隔离、配额、快照 |
| ZFS Dataset | 独立配额、快照 |
| S3 / MinIO | 适合归档及非本地文件 |

只读区域与不可见区域是不同的权限。其他用户的目录、网关数据、凭据文件不进入这次沙箱执行。

## 五、应用（app）

本项目最核心的功能是应用（app）。一个 app 对应一个场景。

创建新会话时要选择使用哪个 app，默认是基础 app agent。

app agent 是带有 app 标志的 DSH 插件。没有这个标志的是一般 DSH 插件，例如依赖和基础设施，不出现在新建会话的选择里。不是所有 DSH 插件都是 app。

一个 app 插件里放这个场景要用的东西：

- 工具
- 应用提示词
- Skill
- MCP
- 依赖的其他 DSH 插件。依赖本身是一般插件，除非它自己也带 app 标志
- 其他所有 DSH 插件架构的东西

基础 app agent 是一个特殊的 app agent。它是安全的全功能基础 agent，提供平台的基础功能，并作为其他 app 的模板。场景 app 在这个模板上按自己的场景裁剪，例如办公、单词记忆、项目调研。

app 跑在该用户已有的 DSH 进程里。本仓库不另起 DSH 进程。

app 的安装位置通过 DSH 已有的会话插件机制实现：

| 位置 | 状态 |
| --- | --- |
| 该用户已有的 DSH 实例 | 当前 |
| 工作空间 | 预留 |
| 会话 | 预留 |

## 六、资源监控与追踪

任务及工具调用携带以下上下文。`userId` 取部署侧的系统账号 `dsh-<name>`。

```
interface ExecutionContext {
  userId: string;
  workspaceId: string;
  sessionId: string;
  agentId: string;
  taskId: string;
  workerId: string;
  traceId: string;
}
```

通过该上下文统计：

- CPU 使用时间、内存峰值、磁盘占用。
- 网络请求次数、上传下载流量。
- 脚本、浏览器、MCP 调用情况。
- LLM Token 消耗与费用。

CPU、内存的帽在该用户进程的 systemd 限额上。本仓库记录用量。来源身份取该用户的系统账号，不采用脚本自报的 id。

## 七、实现归属

| 模块 | 实现方式 |
| --- | --- |
| 用户、登录、实例生命周期、私有目录、端口 | dsh-server-deployment |
| API Key | dsh-server-deployment |
| CPU / 内存帽 | dsh-server-deployment（systemd） |
| Agent Loop | DSH 原生 |
| Session / SubAgent | DSH 原生 + 限制扩展 |
| Skill / MCP | DSH 原生 + 本仓库管控 |
| 应用（app） | 带 app 标志的 DSH 插件。新建会话时选择，默认基础 app agent。一般 DSH 插件不是 app。当前装进该用户已有实例；工作空间、会话安装预留。安装走 DSH 已有的会话插件机制 |
| 脚本沙箱 | 本仓库 |
| 磁盘配额 | 本仓库 |
| Network Gateway / Browser Pool | 本仓库（0.1.0 起） |
| LLM 计量 | 本仓库 |
| 资源监控 | 本仓库 |
| 账号对接 | 本仓库。补 DSD 缺少的对接，不建用户、不创建删除 DSH 环境 |

## 八、关键安全边界

1. 用户之间的隔离边界是 dsh-server-deployment 的系统账号。沙箱工作根只取该用户的 `workspace/`，不放宽这条边界。
2. 用户自行安装插件现阶段仍然禁止。插件跑在该用户自己的 DSH 进程里，不能把它当成另一个租户。没有 app 标志的插件不能当作 app 会话。
3. CPU、内存帽是该用户进程上的 systemd 限额。脚本和浏览器的任务级限制留到 0.1.0，做在沙箱和后续执行器上。

0.0.0 的兜底是：工作根、越界拒绝、API Key 不进沙箱，CPU / 内存沿用部署限额。
