# robotFactory – QQ 机器人平台

TypeScript / Node 22（不含 Python）。QQ 通过 [NapCatQQ](https://github.com/NapNeko/NapCatQQ)（Docker，OneBot v11）登录；
**core** 接收 QQ 消息，按固定关键词/命令分发给各个**服务**；服务之间、服务与 core 之间通过 **NATS JetStream** 通信。

```
QQ ⇄ NapCat ⇄ core ──(Bus)── ping / netmon / 你的服务 …
                       │
                     NATS（持久化队列、请求/应答）
```

## 快速开始
```bash
npm install
npm run setup -- --user <你的QQ号> --account <机器人QQ号>   # 生成所有 token / 配置（幂等，不覆盖已有文件）
docker load -i napcat-docker-v4.18.42-amd64.tar              # 见下方 "NapCat 镜像"
docker compose up -d --build
docker compose logs -f core                                  # 未登录时这里会直接显示二维码，用手机 QQ 扫
docker compose exec core node apps/core/dist/cli.js status   # 健康检查
```
给机器人发 `/ping`、`/help` 试试。**不需要手工复制 token、写 NapCat 配置或维护网络白名单**：

| 以前要手工做的 | 现在 |
| --- | --- |
| 复制 token 到 `onebot11_<QQ>.json` | core 登录后通过 NapCat WebUI API 自动写入/校验 OneBot 服务与 token |
| 打开 WebUI 扫码 | core 在终端显示二维码并自动刷新；掉线后会再次出码 |
| 白名单里加 NapCat/NATS 地址 | 平台自身地址、各服务在清单里声明的 `network` 自动放行（`config/whitelist.json` 只写你自己的额外规则） |

## 命令行 `rf`（`npm run rf -- <cmd>`，容器内 `node apps/core/dist/cli.js <cmd>`）
`setup` · `start`（默认）· `status` · `worker <service>` · `new-service <name>`

## 目录
```
packages/common   错误体系、日志(脱敏)、环境/密钥读取
packages/bus      Bus 接口 + MemoryBus(单进程) + NatsBus(NATS/JetStream)
packages/sdk      服务契约(defineService)、协议校验、runService
packages/napcat   OneBot 客户端 + NapCat WebUI 封装(登录/二维码/OneBot 配置)
apps/core         路由/鉴权/限流/出站队列/服务注册表 + rf 命令行
services/*        每个服务一个包：ping、netmon
templates/service 新服务模板
```

## 增加一个服务（如 手游代行、行程通知）
```bash
npm run new-service -- daixing      # 生成 services/daixing 并接好构建与依赖
npm install
# 编辑 services/daixing/src/index.ts，在 .env 的 SERVICES 里加上 daixing
```
服务只依赖 `@rf/sdk` 与 `@rf/common`（ESLint 强制，不能碰 NapCat/QQ 细节）：
```ts
export default defineService({
  name: 'daixing', version: '1.0.0', description: '手游代行',
  triggers: [
    { type: 'keyword', words: ['代行'], help: '代行 <游戏>' },   // QQ 收到固定关键词即触发（相等，或以它开头后跟空白）
    { type: 'command', name: 'daixing' },                       // 也可以是 /daixing
  ],
  network: [{ host: 'api.example.com', port: 443 }],            // 需要访问的外部地址，自动加入网络白名单
  handle: async (call, ctx) => {
    // call.args = 关键词之后的参数；长任务先答复"已受理"，完成后用 ctx.send 主动通知
    void doWork(call).then((r) => ctx.send({ userId: call.userId, ...(call.groupId ? { groupId: call.groupId } : {}) }, r));
    return '已受理';
  },
});
```
- **触发**：命令（`/name args`）与固定关键词；冲突时先注册者生效，后者被拒绝并记录 `SERVICE_CONFLICT`。`/help` 由注册表自动生成。
- **主动推送**（行程提醒等）：`ctx.send(target, text)` 进入持久化出站队列，QQ 断线或 core 重启也不丢，core 统一限速。
- **运行方式**：默认与 core 同进程（零运维，`SERVICES=ping,netmon`）。需要隔离/扩容时同一份代码作为独立进程运行：
  `node apps/core/dist/cli.js worker daixing`（需要 `NATS_URL`；compose 里有 `worker-ping` 注释示例，并把它从 `SERVICES` 里去掉）。
- **手游控制**（安卓/iOS）属于服务内部实现，可在服务里使用 Node 生态库（如 adb / Appium / WebDriverAgent 的 JS 客户端）。平台不限制，但请只依赖 Node/TS，避免 Python。

## 消息总线
`Bus` 接口只有 publish/subscribe、request/respond、enqueue/consume（持久队列，处理失败自动重投）。
无 `NATS_URL` 时用内存实现（开发/测试零依赖）；compose 默认使用 NATS（token 认证，端口不对外发布）。
主题全部集中在 `packages/sdk/src/protocol.ts` 的 `SUBJECTS`；总线上收到的数据一律当作不可信并校验。

## 凭据与数据
- 不保存 QQ 密码；登录为扫码，会话在 `data/qq`。`data/`、`secrets/`、`.env` 均被 git 忽略，请保持 700。
- 所有 token 在 `secrets/*.txt`，以 docker secret 方式经 `<NAME>_FILE` 读取；日志统一脱敏（敏感字段、`token=…`、已注册的密钥值）。
- WebUI 仅绑定 `127.0.0.1:6099`；OneBot 3001 与 NATS 4222 不对外发布。

## NapCat 镜像
上游 NapCatQQ 已停止维护，`mlikiowa/napcat-docker:latest` 不再存在于 Docker Hub。使用社区归档的 v4.18.42 镜像（导入后沿用原名）：
```bash
gh release download v4.18.42 -R XingYunStar/NapCatQQ -p 'napcat-docker-v4.18.42-amd64.tar*'   # arm64 换成 arm64 的 tar
sha256sum -c napcat-docker-v4.18.42-amd64.tar.sha256 && docker load -i napcat-docker-v4.18.42-amd64.tar
```
这是社区归档而非官方构建，请使用专用的机器人 QQ 小号。

## 安全模型
- 仅 `ALLOWED_QQ_USERS` 能指挥；群消息还需 `ALLOWED_QQ_GROUPS`。其他人**不回复**（记 warn）；非触发词的普通聊天直接忽略。
- 输入 ≤ 512 字符、无控制字符；每用户限速（5 次 / 10 秒）；入站帧 ≤ 1 MiB 并校验；回复 ≤ 1500 字符。
- 参数从不被执行/拼接/传给 shell；出站消息用 OneBot 文本段（无 CQ 码注入）；出站统一限速。
- 容器：非 root、只读文件系统、丢弃所有 capabilities。

## 网络监控（services/netmon）
只读。Linux：`ss -H -tuan`；Windows：`netstat -an`。默认拒绝：`config/whitelist.json` 的
`allowedRemoteCidrs` + `allowedRemotePorts`（出站需同时命中）、`allowedListenPorts`（非回环监听）；回环始终放行；
平台自身地址（NapCat/NATS/服务清单声明）按 **IP:端口** 自动放行。新违规写日志，并发给 `ALERT_QQ_USER`。
命令：`/net status` `/net violations` `/whitelist`。限制：轮询可能漏掉瞬时连接；无进程归属；不支持 macOS；
容器内只能看到容器自身的 socket（需要看宿主机请用 `network_mode: host`，见 compose 注释）。

## 错误规则
1. 只能抛 `AppError` 子类（`packages/common/src/errors.ts`）；不得 `throw new Error(...)`/字符串，ESLint 强制。
2. 每个错误有稳定 **code**（`ERROR_CODES`：分类、对用户安全的提示、是否可重试），并保留 `cause`。
3. 捕获后要么带上下文包装重抛，要么交给 `handleError`——唯一记录日志并生成用户回复的地方。禁止静默吞掉。
4. 每个被处理的错误一行日志：`{code, cat, msg, loc: "fn@file.ts:line", cid, scope, retry, cause?}`，密钥已脱敏。
5. 用户只看到 `safeMessage [CODE#cid]`，不含内部细节。未知错误统一为 `INTERNAL_UNEXPECTED` 并保留原始位置。
6. 新的失败类型：先在 `ERROR_CODES` 加 code。

## 开发
`npm run typecheck && npm run lint && npm test`（构建：`npm run build`）。
总线契约测试默认只跑内存实现；设置 `NATS_URL`（和 `NATS_TOKEN`）后同一套测试也会跑 NATS 实现。
