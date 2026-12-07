# 迭代为DSH实现DIFY

方案：

- 多用户 DSH 使用 [dsh-server-deployment](https://github.com/AnkoCD/dsh-server-deployment)
- 本项目负责DSD缺少/不满足要求的资源管理、沙箱管理和监控部分，账号对接等

## 需求

一个 Linux 环境里跑 dsh-server-deployment。用户、登录、每个用户一个 DSH 进程、私有目录、API Key、CPU / 内存帽由它负责。

本项目补 dsh-server-deployment 缺少或不满足要求的部分：资源管理、沙箱管理、监控、账号对接。路由、创建和删除 DSH 环境、用命令指定 `DSH_HOME` 不在本项目里。

本项目最核心的功能是应用（app）。创建新会话时要选择使用哪个 app，默认是基础 app agent。

1. 基础 app agent：特殊的 app agent，安全的全功能基础 agent，提供平台的基础功能，也是其他 app 的模板。新建会话不另选时用它
2. 场景 app：按一个场景定制，例如办公、单词记忆、项目调研

能力	限制策略  
Python/Node.js/Shell	在沙箱内执行，限制 CPU、内存、执行时间（可开关）  
文件读取	仅允许该用户自己的DSD环境  
文件写入	自己的DSD环境，限制目录、磁盘容量（区分只读区域和读写区域；数据、归档等不可见区域不进入沙箱）  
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

- 0.0.0 实现功能，不管权限。沙箱只做兜底：工作根用该用户已有DSD环境，越界拒绝，API Key 不进沙箱。CPU / 内存用部署方案已有的 systemd 限额
  - DSH 数据、提醒、文件、RAG、通知，其他全禁止
- 0.1.0 基本权限和功能
- 0.2.0 完整权限和功能

## 一、整体架构

```
浏览器
  → dsh-server-deployment
      登录、反代
      一用户一个 DSH 进程，系统账号 dsh-<name>
      DSH_HOME 为 0700 私有目录
      systemd：MemoryMax=2G，CPUQuota=200%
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

## 二、多用户增加的消耗

多用户这层壳相对一个 DSH 进程是小头。每多一个在线用户，增加的是另一个完整 DSH 进程。

口径：DeepSeek Harness 讨论 [#11689](https://github.com/deepseek-ai/deepseek-harness/discussions/11689)（`dsh` 0.2.1-rc.2，同一份会话数据）；限额来自 [dsh-server-deployment](https://github.com/AnkoCD/dsh-server-deployment) 的 `userctl` 默认值和网关 systemd 单元。网关常驻没有上游实测，表中标明估算。

| 项 | 内存 | 相对一个 DSH |
| --- | --- | --- |
| 一个 DSH，重启后约 25 分钟 | 472 MB RSS（实测） | 100% |
| 一个 DSH，交互约 5 小时 40 分的峰值 | 2.1 GB RSS（实测） | — |
| 每个用户进程默认帽 | `MemoryMax=2G`，`CPUQuota=200%` | 帽，不是常驻 |
| 网关（全用户共享一份） | 单元上限 1G；零依赖 Node 反代按约 80 MB 估算 | 冷启动约 17%，忙碌约 4% |
| 系统账号、iptables、文件助手 | 助手按需拉起，不常驻 | 可忽略 |

10 个用户同时在线，且都处在刚重启的 472 MB：用户进程约 4.7 GB，网关按 80 MB 估算，壳约占这部分内存的 1.7%。用户停掉之后，进程内存回到约 0，只留该用户的私有目录。

DSH 安装树（代码、`node_modules`）所有用户共享一份只读副本。每个进程的堆是私有的。

## 三、完整能力管控清单

| 能力 | 限制策略 | 实现层 |
| --- | --- | --- |
| Python / Node / Shell | 按需沙箱、资源限制、独立开关 | 本仓库沙箱 |
| 文件读取 | DSD环境隔离、目录白名单 | 部署侧用户私有目录 + 本仓库沙箱 |
| 文件写入 | 可写目录、磁盘配额 | 本仓库沙箱 + 文件系统配额 |
| 网络访问 | 强制代理、域名/IP 限制、流量配额 | 本仓库 Network Gateway |
| 浏览器 | 独立浏览器上下文或进程、资源限制、操作白名单 | 本仓库 Browser Pool |
| MCP | 默认禁止、工作区级授权、Tool 级白名单 | 本仓库 MCP Gateway |
| Skill | 工作区级安装、允许生成、脚本沙箱执行 | DSH + 本仓库沙箱 |
| DSH Plugin | 默认禁止、仅平台审核插件 | DSH（装进该用户实例） |
| SubAgent | 数量、递归深度、权限继承 | DSH |
| 后台任务 | 并发、运行时间、任务取消 | DSH |
| CPU / 内存 | 用户、任务级配额 | 部署方案 systemd `MemoryMax` / `CPUQuota`；用量由本仓库记录 |
| 磁盘 | 用户总配额、DSD环境子配额 | 本仓库 Storage |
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
- 其他所有DSH插件架构的东西

基础 app agent 是一个特殊的 app agent。它是安全的全功能基础 agent，提供平台的基础功能，并作为其他 app 的模板。场景 app 在这个模板上按自己的场景裁剪，例如办公、单词记忆、项目调研。

app 跑在该用户已有的 DSH 进程里。本仓库不另起 DSH 进程。

app 的安装位置：(通过已有的DSH会话插件 插件实现)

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
| 应用（app） | 带 app 标志的 DSH 插件。新建会话时选择，默认基础 app agent。一般 DSH 插件不是 app。当前装进该用户已有实例；工作空间、会话安装预留 |
| 脚本沙箱 | 本仓库 |
| 磁盘配额 | 本仓库 |
| Network Gateway / Browser Pool | 本仓库（0.1.0 起） |
| LLM 计量 | 本仓库 |
| 资源监控 | 本仓库 |

## 八、关键安全边界

1. 用户之间的隔离边界是 dsh-server-deployment 的系统账号。沙箱工作根只取该用户的 `workspace/`，不放宽这条边界。
2. 用户自行安装插件现阶段仍然禁止。插件跑在该用户自己的 DSH 进程里，不能把它当成另一个租户。
3. CPU、内存帽是该用户进程上的 systemd 限额。脚本和浏览器的任务级限制留到 0.1.0，做在沙箱和后续执行器上。

0.0.0 的兜底是：工作根、越界拒绝、API Key 不进沙箱，CPU / 内存沿用部署限额。


# RAGflow部署资源分析
RAGflow部署占用资源分布分析，（xx模块支持(如数据库/向量数据库) - xx资源）
阿里云有没有Ragflow服务，可全量导出迁移。对比市面上用量最大价格最低的Ragflow

## **一、RAGFlow 资源占用分布**

RAGFlow 不是单一服务，而是一套完整的文档处理、存储和检索系统。
```drawio

<mxfile host="app.diagrams.net">
  <diagram name="RAGFlow Architecture" id="ragflow">
    <mxGraphModel dx="1100" dy="700" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="330" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>

        <!-- Nodes -->
        <mxCell id="api" value="RAGFlow API / Web"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="129" y="10" width="181" height="51" as="geometry"/>
        </mxCell>

        <mxCell id="task" value="Task Executor · 文档解析 /&lt;br&gt;切片"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="59" y="129" width="213" height="56" as="geometry"/>
        </mxCell>

        <mxCell id="mysql" value="MySQL · 业务数据库"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="306" y="129" width="176" height="55" as="geometry"/>
        </mxCell>

        <mxCell id="redis" value="Redis · 缓存 / 任务队列"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="516" y="129" width="190" height="52" as="geometry"/>
        </mxCell>

        <mxCell id="minio" value="MinIO · 文件存储"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="33" y="235" width="159" height="52" as="geometry"/>
        </mxCell>

        <mxCell id="embedding" value="Embedding / Rerank API"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="226" y="235" width="208" height="52" as="geometry"/>
        </mxCell>

        <mxCell id="elastic" value="Elasticsearch / Infinity"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=13;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="593" y="235" width="194" height="52" as="geometry"/>
        </mxCell>

        <!-- Connections -->
        <mxCell id="e1" edge="1" parent="1" source="api" target="task"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.2;exitY=1;entryX=0.5;entryY=0;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e2" edge="1" parent="1" source="api" target="mysql"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.4;exitY=1;entryX=0.5;entryY=0;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e3" edge="1" parent="1" source="api" target="redis"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.6;exitY=1;entryX=0.5;entryY=0;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e4" edge="1" parent="1" source="api" target="elastic"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.8;exitY=1;entryX=0.67;entryY=0;">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="273" y="78"/>
              <mxPoint x="722" y="78"/>
            </Array>
          </mxGeometry>
        </mxCell>

        <mxCell id="e5" edge="1" parent="1" source="task" target="minio"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.25;exitY=1;entryX=0.5;entryY=0;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e6" edge="1" parent="1" source="task" target="embedding"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.5;exitY=1;entryX=0.5;entryY=0;">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="166" y="218"/>
              <mxPoint x="330" y="218"/>
            </Array>
          </mxGeometry>
        </mxCell>

        <mxCell id="e7" edge="1" parent="1" source="task" target="elastic"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=0.75;exitY=1;entryX=0.33;entryY=0;">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="219" y="201"/>
              <mxPoint x="657" y="201"/>
            </Array>
          </mxGeometry>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>

```

### **各模块资源估算**

以传统 Python 版本 RAGFlow、10 万文档切片、低并发、远程模型 API 为例：

| 模块     | 支持服务          | CPU     | 内存         | 主要用途         |
| ------ | ------------- | ------- | ---------- | ------------ |
| 检索引擎   | Elasticsearch | 2～4 核   | 4～8 GB     | 向量、全文索引      |
| 文档处理   | Task Executor | 2～4 核   | 2～6 GB     | PDF解析、OCR、切片 |
| 主服务    | RAGFlow API   | 1 核     | 0.5～2 GB   | 业务逻辑、检索调度    |
| 业务数据库  | MySQL         | 0.5～1 核 | 0.5～1 GB   | 用户、知识库、任务    |
| 缓存及队列  | Redis         | 0.2 核   | 128～512 MB | 任务调度         |
| 文件存储   | MinIO         | 0.5 核   | 256～512 MB | 原文、图片        |
| Web 服务 | Nginx         | 0.1 核   | 64 MB      | Web访问        |

各模块 CPU 是活跃时的预算，不代表需要永久独占这些核心。内存是工程估算，并非官方逐模块压测数据。

### **典型 16 GB 服务器内存预算**

| 资源 | 内存 | 比例 |
| --- | --- | --- |
| Elasticsearch | 6 GB | 37.5% |
| 文档解析 | 4 GB | 25.0% |
| RAGFlow API | 1.5 GB | 9.4% |
| MySQL | 1 GB | 6.3% |
| Redis / MinIO / Nginx | 0.8 GB | 5.0% |
| 系统与剩余空间 | 2.7 GB | 16.9% |

**内存消耗最大的两个模块是检索引擎和文档解析，合计约占上述预算的 62.5%。**

新版 RAGFlow 1.x 的 Go 部署架构还引入了 Kvrocks、NATS、ClickHouse 等组件，具体取决于启用的服务配置，不能直接套用旧版本预算。

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub+1



## **二、将资源密集模块迁移到云端**

| RAGFlow 模块    | 可替代的云服务                  | 是否需要适配开发    |
| ------------- | ------------------------ | ----------- |
| MySQL         | 阿里云 RDS MySQL            | 通常不需要       |
| Elasticsearch | 阿里云 Elasticsearch        | 需验证版本及连接    |
| Redis         | 阿里云 Tair                 | 需验证兼容性      |
| MinIO         | 阿里云 OSS                  | 需验证存储适配     |
| Embedding     | 阿里云百炼                    | 配置即可        |
| 向量检索引擎        | OSS Vectors / DashVector | 需要开发适配层     |
| 文档解析          | 云端解析 API                 | 需要适配或采用已有集成 |

需要注意，逐个购买托管数据库服务，固定费用可能比直接购买一台 16 GB ECS 更高。

## **三、阿里云 RAGFlow 服务**

阿里云有两种不同的部署方案。

[DTS data transmission Vector Icons free download in SVG, PNG Format](https://images.openai.com/static-rsc-4/yWgK84SsKiKBMc8yoyLrKodEVQiTJM_pJabIrAKzeXV-Bjs6BzXUVpUH6D4K9wiC6rqt7SINNdIhwLqIZP4MWNCJdE2itO9FftSQUoY9vxst_DWeQ0aoGANN5y8iD3ZWkWL6RggstOH6Qv3Y6e_y_nifqId6SnLemaPz3Xoau8M?purpose=inline)

**阿里云 DTS RAGFlow 知识库**

真正的托管 RAGFlow 服务，支持使用 AnalyticDB PostgreSQL、PolarDB pgvector、Lindorm 等向量数据库。

[官方文档](https://help.aliyun.com/zh/dts/user-guide/create-and-use-a-ragflow-instance?utm_source=chatgpt.com)

| 计费项         | 中国大陆价格     |
| ----------- | ---------- |
| 基础服务        | ¥1.7273/小时 |
| 数据准备服务      | ¥1.7273/小时 |
| 基础服务单独运行30天 | ¥1,243.66  |
| 两项均运行30天    | ¥2,487.31  |
| 向量数据库       | 额外收费       |
| OSS         | 额外收费       |
| 内置模型、增强解析   | 额外收费       |

首次购买提供15天免费试用。

[image](https://www.google.com/s2/favicons?domain=https://help.aliyun.com\&sz=32)

help.aliyun.com+1



**价格很高，不适合你的初期小规模部署。** 按量付费在这里是按服务运行时长计费，并非仅按实际检索次数计费。

[Alibaba Cloud Community](https://images.openai.com/static-rsc-4/bD-waq2ipMCI9msH2eiig2C9YgBlvmtkiSh3sj4dR4VTsESaZFNzGjSvAVRyQ2E6NRsiyI6fg8ZH2tZXcwrbGTKz1Kx0FX3pRGnepa0L37cuYE78XKcAvJ7sfTZQyLHSO_Jy5D3cPfTwe82wEC8AKpMrWSapYJqBzt_xpg72gG8?purpose=inline)

**阿里云计算巢 RAGFlow 社区版**

一键在自己的 ECS 上部署开源版本，软件免费，只收服务器、磁盘、带宽费用。

[官方部署文档](https://help.aliyun.com/zh/compute-nest/use-cases/ragflow-community-edition-service-instance-deployment-document?utm_source=chatgpt.com)

支持自行控制服务器和底层数据，因此更容易完整备份和迁移。

[image](https://www.google.com/s2/favicons?domain=https://help.aliyun.com\&sz=32)

help.aliyun.com



## **四、市面上 RAGFlow 云服务价格对比**

| 服务                                                                                                 | 起步价格     | API | 完整底层数据控制 |
| -------------------------------------------------------------------------------------------------- | -------- | --- | -------- |
| [RAGFlow Cloud Free](https://cloud.ragflow.io?utm_source=chatgpt.com)                              | 免费       | 不支持 | 否        |
| [RAGFlow Cloud Starter](https://ragflow.io/?utm_source=chatgpt.com)                                | $29/月    | 支持  | 否        |
| RAGFlow Cloud Pro                                                                                  | $129/月   | 支持  | 否        |
| [Elestio](https://elest.io/open-source/ragflow/resources/plans-and-pricing?utm_source=chatgpt.com) | 按服务器规格计费 | 支持  | 需确认备份权限  |
| 阿里云计算巢                                                                                             | ECS价格    | 支持  | 是        |
| 阿里云 DTS                                                                                            | ¥1244/月起 | 支持  | 部分       |
| 自行购买 VPS 部署                                                                                        | VPS价格    | 支持  | 是        |

[image](https://www.google.com/s2/favicons?domain=https://ragflow.io\&sz=32)

ragflow\.io+3

其中，**RAGFlow 官方 Cloud 是目前查到具有明确低价订阅、且支持 API 的托管方案。**

### **官方 Cloud 套餐**

|            | Free   | Starter | Pro   |
| ---------- | ------ | ------- | ----- |
| 月费         | $0     | $29     | $129  |
| 知识库存储      | 0.1 GB | 5 GB    | 50 GB |
| 团队成员       | 1      | 5       | 20    |
| App 数量     | 5      | 50      | 无限    |
| 每月 Credits | 500    | 5000    | 20000 |
| API Key    | ❌      | ✅       | ✅     |

[image](https://www.google.com/s2/favicons?domain=https://ragflow.io\&sz=32)

ragflow\.io

目前没有找到各家托管 RAGFlow 的真实活跃用户数量，因此不能准确判断哪个云服务用量最大。

## **五、全量导出和迁移能力**

| 数据     | 自部署 RAGFlow | 官方 Cloud  | 阿里云 DTS |
| ------ | ----------- | --------- | ------- |
| 原始文件   | ✅           | API 下载    | OSS     |
| 知识库配置  | ✅           | API 导出    | 部分      |
| 文档切片   | ✅           | API 导出    | 底层数据库   |
| 原始向量   | ✅           | 未提供公开导出接口 | 底层数据库   |
| 全文索引   | ✅           | ❌         | 需验证     |
| 用户及权限  | ✅           | 部分        | 需验证     |
| 完整实例迁移 | ✅           | 未确认支持     | 未确认支持   |

官方 API 支持下载文档、遍历知识库及切片，但切片接口未提供原始 Embedding 向量字段。

[image](https://www.google.com/s2/favicons?domain=https://ragflow.io\&sz=32)

RAGFlow+1



自部署版本则提供完整备份恢复方案：

- [RAGFlow 1.x 备份与恢复](https://ragflow.io/docs/backup_and_restore_v1?utm_source=chatgpt.com)
- [RAGFlow 0.x 备份与恢复](https://ragflow.io/docs/backup_and_restore_v0?utm_source=chatgpt.com)

包含数据库、文件、向量索引及其他持久化数据。

[image](https://www.google.com/s2/favicons?domain=https://ragflow.io\&sz=32)

RAGFlow+1



## **六、最低成本方案**

低价 VPS 自部署通常比购买完整托管服务划算。

| VPS 厂商                                                                    | 内存    | 参考月费        |
| ------------------------------------------------------------------------- | ----- | ----------- |
| [Hostinger](https://www.hostinger.com/vps-hosting?utm_source=chatgpt.com) | 16 GB | **$28.99**|
| [OVHcloud](https://www.ovhcloud.com/en/vps/?utm_source=chatgpt.com)       | 24 GB | $57.16      |
| [Netcup](https://www.netcup.com/?utm_source=chatgpt.com)                  | 16 GB | $25.39      |
| [Vultr](https://www.vultr.com/?utm_source=chatgpt.com)                    | 16 GB | $80         |

**长期 有货的价格**
以上为近期第三方价格调查数据，需确认购买周期、续费价格及库存。

[image](https://www.google.com/s2/favicons?domain=https://hostmath.dev\&sz=32)

hostmath.dev



## **七、最终推荐**

| 需求          | 推荐方案                  |
| ----------- | --------------------- |
| 最低成本        | 低价 VPS 自部署 RAGFlow    |
| 不想维护服务器     | RAGFlow Cloud Starter |
| 完整数据控制和迁移   | 自部署 RAGFlow           |
| 阿里云企业托管     | DTS RAGFlow           |
| 极低资源、按使用量计费 | 自研 RAG + OSS Vectors  |

针对你的 DSH 平台，我更建议 **独立部署一个 RAGFlow 实例，所有用户共享，通过业务 MCP 实现知识库隔离**。

这样既能获得完整 RAG 能力，又可以将 RAGFlow 单独迁移、扩容，不影响 DSH 主服务。初期一台 4 核 16 GB 的低价 VPS 即可作为起步配置，而不必为每个用户部署 RAGFlow。



是的，**RAGFlow 官方云服务与 16GB VPS 的长期成本基本相同。**

| 对比     | RAGFlow Cloud Starter | Hostinger KVM 4 |
| ------ | --------------------- | --------------- |
| 月费     | $29                   | $28.99          |
| 知识库存储  | 5 GB                  | 自主分配            |
| 总磁盘    | 受套餐限制                 | 200 GB          |
| API 调用 | 支持                    | 不限平台调用次数        |
| 用户数量   | 5 个团队成员               | 自主管理            |
| 完整数据迁移 | 受限                    | 支持              |
| 二次开发   | 受限                    | 支持              |
| 运维成本   | 低                     | 较高              |
| 部署其他服务 | 不支持                   | 支持              |


# LightRAG
**Microsoft GraphRAG 已进入维护模式，不再主动开发新功能。LightRAG 仍在活跃开发**
知识图谱构建时的 LLM Token 消耗才是需要重点关注的成本。

**LightRAG 比 RAGFlow 更适合低成本部署。** 最新版本支持仅使用 PostgreSQL 承载全部四类存储，无需额外部署图数据库、Redis 或独立向量数据库。

## **1. 资源占用分布**

假设 3 个用户、10 万文档切片、远程 LLM 和 Embedding API。

| 模块              | 支持的存储或服务                            | 内存估算        |
| --------------- | ----------------------------------- | ----------- |
| LightRAG 主服务    | Python / FastAPI                    | 512 MB～1 GB |
| KV 存储           | PostgreSQL、MongoDB、Redis、JSON       | 128～512 MB  |
| 向量存储            | pgvector、Qdrant、Milvus、NanoVectorDB | 1～3 GB      |
| 知识图谱            | PostgreSQL、Neo4j、NetworkX、Memgraph  | 512 MB～2 GB |
| 文档状态            | PostgreSQL、MongoDB、Redis、JSON       | 64～128 MB   |
| LLM / Embedding | 远程 API                              | 可忽略         |

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub+1

以上是模块资源预算，共享数据库时不应简单累加。

### **不同部署组合**

| 部署组合                                   | CPU       | 建议内存       |
| -------------------------------------- | --------- | ---------- |
| LightRAG + 默认本地存储                      | 2 核       | 2～4 GB     |
| **LightRAG + PostgreSQL**              | **2～4 核** | **4～8 GB** |
| LightRAG + PostgreSQL + Qdrant         | 4 核       | 8 GB       |
| LightRAG + PostgreSQL + Milvus + Neo4j | 8 核       | 16 GB      |

默认本地存储会将全部数据加载至内存，不适合大规模生产环境。

新版 `PGTableGraphStorage` 不再依赖 Apache AGE，普通 PostgreSQL 14+ 配合 pgvector 即可承载全部四类存储。

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub



## **2. 阿里云 LightRAG 服务**

阿里云提供 [LightRAG 一键部署方案](https://help.aliyun.com/zh/ecs/user-guide/lightrag?utm_source=chatgpt.com)，但本质上是 **ECS + 百炼模型 API**，不是独立的 Serverless LightRAG 服务。

[image](https://www.google.com/s2/favicons?domain=https://help.aliyun.com\&sz=32)

help.aliyun.com



| 模块              | 阿里云服务                     |
| --------------- | ------------------------- |
| LightRAG        | ECS                       |
| 统一数据库           | RDS PostgreSQL + pgvector |
| LLM / Embedding | 百炼                        |
| 原始文档            | OSS（需适配）                  |

目前未找到阿里云独立运营的全托管 LightRAG API 服务。

## **3. 云服务及长期价格对比**

以下采用公开常规价格，不采用新用户优惠、限时促销。

| 服务商                                                                                  | 2核4GB    | 4核8GB  | 部署方式   |
| ------------------------------------------------------------------------------------ | -------- | ------ | ------ |
| [OVHcloud](https://www.ovhcloud.com/en/vps/?utm_source=chatgpt.com)                  | $4.54起   | $8.50起 | VPS自部署 |
| [DigitalOcean](https://www.digitalocean.com/pricing/droplets?utm_source=chatgpt.com) | $24      | $48    | VPS自部署 |
| [Railway](https://railway.com/deploy/lightrag?utm_source=chatgpt.com)                | 按资源用量    | 按资源用量  | 一键部署   |
| [WZ-IT](https://wz-it.com/en/expertises/lightrag/?utm_source=chatgpt.com)            | €129.90起 | 更高     | 全托管    |

[image](https://www.google.com/s2/favicons?domain=https://www.ovhcloud.com\&sz=32)

OVHcloud Worldwide+3

单位：每月，不含模型费用。

Hetzner 的低价实例由于存在明显缺货问题，不列入长期可采购推荐。OVHcloud 是本次核实的低价候选，但不能保证未来始终有货，具体续费及区域库存需以订单为准。

目前没有公开的 LightRAG 托管服务使用量排名，无法确定哪家用户量最大。

## **4. 全量导出迁移**

| 数据           | 自部署 LightRAG |
| ------------ | ------------ |
| 原始文档         | ✅            |
| 文档切片         | ✅            |
| Embedding 向量 | ✅            |
| 知识图谱         | ✅            |
| LLM 缓存       | ✅            |
| 完整实例迁移       | ✅            |

采用 PostgreSQL 统一存储时，通过 `pg_dump` 加上文档目录及配置文件备份，即可迁移至兼容实例，无需重新计算向量和知识图谱。

但跨不同存储引擎迁移需要额外适配，不能仅依赖 LightRAG 的 CSV 导出功能。

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub+1



## **5. 最低成本架构推荐**
```drawio

<mxfile host="app.diagrams.net">
  <diagram name="DSH RAG Architecture" id="dsh-rag">
    <mxGraphModel dx="1100" dy="700" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="800" pageHeight="200" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>

        <!-- Nodes -->
        <mxCell id="dsh" value="DSH"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=14;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="27" y="20" width="103" height="60" as="geometry"/>
        </mxCell>

        <mxCell id="rag-mcp" value="RAG MCP"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=14;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="170" y="20" width="140" height="60" as="geometry"/>
        </mxCell>

        <mxCell id="lightrag" value="LightRAG"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=14;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="350" y="20" width="140" height="60" as="geometry"/>
        </mxCell>

        <mxCell id="postgres" value="PostgreSQL + pgvector"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=14;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="530" y="10" width="237" height="60" as="geometry"/>
        </mxCell>

        <mxCell id="deepseek" value="百炼 / DeepSeek API"
          style="rounded=1;whiteSpace=wrap;html=1;arcSize=25;fillColor=#E5F3FF;strokeColor=#D5E1EA;fontColor=#004F99;fontSize=14;fontStyle=1;"
          vertex="1" parent="1">
          <mxGeometry x="530" y="110" width="213" height="60" as="geometry"/>
        </mxCell>

        <!-- Connections -->
        <mxCell id="e1" edge="1" parent="1" source="dsh" target="rag-mcp"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=1;exitY=0.5;entryX=0;entryY=0.5;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e2" edge="1" parent="1" source="rag-mcp" target="lightrag"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=1;exitY=0.5;entryX=0;entryY=0.5;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e3" edge="1" parent="1" source="lightrag" target="postgres"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=1;exitY=0.333;entryX=0;entryY=0.5;">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>

        <mxCell id="e4" edge="1" parent="1" source="lightrag" target="deepseek"
          style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#A0A0A0;strokeWidth=1;endArrow=open;endFill=0;exitX=1;exitY=0.667;entryX=0;entryY=0.5;">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="510" y="60"/>
              <mxPoint x="510" y="140"/>
            </Array>
          </mxGeometry>
        </mxCell>

      </root>
    </mxGraphModel>
  </diagram>
</mxfile>

```

- **硬件：** 4核8GB，LightRAG 与 PostgreSQL 共享服务器。
- **成本：** OVHcloud $8.50/月起。
- **迁移：** 完整可控。
- **额外开销：** 知识图谱构建需要大量 LLM Token，可能远高于服务器成本。

**相比 RAGFlow，LightRAG 更值得你当前的平台采用，但需要额外关注复杂文档解析能力及图谱构建的模型费用。**


# 资源安全和沙箱

## 要求

多用户跑在同一个 Linux 环境的 dsh-server-deployment 里，每个在线用户一个 DSH 进程。脚本不直接跑在该进程里，走本仓库沙箱。沙箱管网络次数和请求频率、硬盘、内存、CPU，以及 Python / Node / Shell。避免高危高权限的命令和库。读写限制在该用户自己的工作区。

## 方案

| 方案 | Python | JS | Shell | 资源开销 | 推荐 |
| --- | --- | --- | --- | --- | --- |
| QuickJS WASM | ❌ | ✅ | ❌ | 极低 | JS 脚本首选 |
| Eryx | ✅ | ❌ | ❌ | 低 | 安全 Python |
| nsjail | ✅ | ✅ | ✅ | 低 | 通用脚本首选 |
| Bubblewrap | ✅ | ✅ | ✅ | 低 | Linux 轻量隔离 |
| Docker 容器池 | ✅ | ✅ | ✅ | 中 | 兼容性优先 |

通用脚本用 nsjail。0.0.0 只接沙箱出口和兜底（工作根、越界拒绝、密钥不进沙箱）。nsjail 的具体配置在后续版本。