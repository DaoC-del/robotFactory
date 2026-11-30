# robotFactory – QQ bot service

A single-language (TypeScript / Node 22) service that logs a QQ account in through
[NapCatQQ](https://github.com/NapNeko/NapCatQQ) (dockerized, OneBot v11), accepts commands from
allow-listed QQ users, and monitors the host's network sockets against a whitelist.

## Layout (shared modules, no duplication)
`src/errors.ts` (taxonomy) · `errorHandler.ts` (the one handler) · `logger.ts` (redaction) ·
`config.ts` (validated startup config) · `policy.ts` (whitelist logic) · `monitor.ts` (read-only socket snapshot) ·
`commands.ts` (authz, rate limit, router) · `onebot.ts` (WS client) · `index.ts` (wiring).

## Setup
```bash
# 1. secrets (never committed; data/ secrets/ .env are git-ignored)
mkdir -p secrets data/napcat/config data/qq && chmod 700 secrets data
openssl rand -hex 32 > secrets/onebot_token.txt && chmod 600 secrets/onebot_token.txt
cp .env.example .env                       # set ALLOWED_QQ_USERS etc.
cp config/whitelist.example.json config/whitelist.json
# 2. NapCat OneBot config: copy config/napcat-onebot11.example.json to
#    data/napcat/config/onebot11_<BOT_QQ>.json and paste the token (verify file name/schema
#    against the NapCat docs for your image version).
docker compose up -d
# 3. Log in: open http://127.0.0.1:6099 (WebUI token is printed in `docker compose logs napcat`)
#    and scan the QR code. The login session persists in data/qq.
```
Local dev: `npm install && npm run dev` (set env vars; use `ONEBOT_WS_URL=ws://127.0.0.1:3001`).
Checks: `npm run typecheck && npm run lint && npm test && npm run build`.

## Credentials & framework data
- **No QQ password is ever stored by this service.** Login is by QR in NapCat; its session data lives in
  `data/qq` and OneBot config (with the token) in `data/napcat/config` — both git-ignored, keep chmod 700.
- OneBot token is a Docker secret (`ONEBOT_ACCESS_TOKEN_FILE`), sent as `Authorization: Bearer` header, min 16 chars, validated at startup.
- All logs pass through redaction (sensitive keys, `token=…` patterns, and the registered token value).
- OneBot port 3001 is not published to the host; WebUI is bound to 127.0.0.1 only. Treat `data/` as secret.

## Security model
- Commands only from `ALLOWED_QQ_USERS`; group messages additionally need `ALLOWED_QQ_GROUPS`. Others get **no reply** (logged as warn).
- Input ≤ 512 chars, no control chars; per-user rate limit (5 / 10 s); inbound frames ≤ 1 MiB and schema-validated.
- Commands come from a fixed table; arguments are never executed, interpolated, or passed to a shell. The monitor uses `execFile` with fixed argv.
- Replies are sent as OneBot text segments (no CQ-code injection) and truncated to 1500 chars.
- Container: non-root, read-only FS, all caps dropped.

## Network monitor
Read-only. Linux: `ss -H -tuan`; Windows: `netstat -an`. Default-deny against `config/whitelist.json`:
`allowedRemoteCidrs` + `allowedRemotePorts` (both must match for outbound/established), `allowedListenPorts`
(non-loopback listeners). Loopback is always allowed. New violations are logged and sent to `ALERT_QQ_USER`.
Commands: `/help /ping /net status /net violations /whitelist`.
Limits: snapshot polling can miss short-lived connections; no per-process attribution; macOS unsupported;
inside a container you only see the container's sockets unless `network_mode: host` (Linux) is used.

## Error rule
1. Only `AppError` subclasses (`src/errors.ts`) may be thrown. No strings, no `new Error(...)`; ESLint enforces it (`npm run lint`).
2. Each error has a stable **code** from `ERROR_CODES` (category, safe user message, retryable) and keeps its `cause`.
3. Catch → wrap/rethrow with context, or hand to `handleError` — the single place that logs and builds the user reply. Never swallow silently.
4. Each handled error = **one log line**: `{code, cat, msg, loc: "fn@file.ts:line", cid, scope, retry, cause?}` with secrets redacted.
   Find the origin with `loc`; correlate with `cid`.
5. Users see only `safeMessage [CODE#cid]`, never internals. Unknown/raw errors become `INTERNAL_UNEXPECTED`, preserving the original location.
6. New failure kinds: add a code to `ERROR_CODES` first.
