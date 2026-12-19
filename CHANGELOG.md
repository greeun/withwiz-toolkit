# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.36.0] - 2026-12-20

### Added
- `core/storage/node-web-stream`: `nodeToWebStream(source)` turns a Node `Readable` into a web `ReadableStream` for a
  response body. `Readable.toWeb()` and the AWS SDK's `transformToWebStream()` can throw
  `Invalid state: Controller is already closed` as an uncaught exception when the client aborts a download. This one
  reads a chunk only when the consumer asks for it and destroys the source when the stream is cancelled.

### Changed
- `getFromR2` returns a real web `ReadableStream` as `body`, as its type always said. On Node.js it used to return the
  SDK's Node `Readable` cast to that type. Passing the body to `new Response(body)` works as before, and the R2
  connection is now closed when a client aborts while R2 has stalled. Code that cast `body` back to a Node `Readable`
  (`.pipe()`, `.on()`) needs `Readable.fromWeb(body)`.

## [0.35.0] - 2026-12-18

### Added
- `core/jobs`: background jobs inside a long-running Node.js process, such as a self-hosted Next.js server. Importing
  it starts nothing and it imports no Node.js built-in.
  - `runExclusive(name, fn, { timeoutMs, onTimeout, lock, logger })` runs `fn(signal)` unless a run of the same name
    is still in flight in this process, and resolves to `{ status, durationMs, error }` with `status` one of `ok`,
    `failed`, `timeout`, `skipped`, `locked`. It never throws, and an error thrown by `onTimeout` is logged. The
    timeout aborts the signal; the name stays busy until the function settles, so a run that ignores the signal cannot
    overlap with the next one. `lock` is supplied by the app (`(signal) => Promise<release | null>`) for deployments
    with more than one replica. The timeout covers taking the lock: a lock that does not answer in time ends the run
    as `timeout`, and a lock that arrives afterwards is released at once. A release that hangs is given up after 5 s.
  - `startJob({ name, everyMs, run, firstDelayMs, enabled, jitterMs, backoff, nextDelayMs, ... })` runs a job on a
    timer through `runExclusive`. `everyMs` is measured from the start of a run. The timer does not keep the process
    alive, and starting a job again under the same name replaces the earlier one (a dev-server reload). Set
    `timeoutMs`: when it passes, the timeout is logged and recorded at once, and later ticks are logged as skipped
    until the stuck run returns. Without it a run that never settles ends the schedule silently. A delay longer than
    a timer can hold (about 24.8 days) is slept in parts. When `nextDelayMs` throws or returns something that is not
    a finite number, the error is logged and the job waits `everyMs` (one minute when `everyMs` is not set).
  - `installShutdown({ deadlineMs, exitWhenDrained, ... })` and `onShutdown(name, fn, { phase })`: on SIGTERM or
    SIGINT, stop the timers, abort the signal of running jobs, and hold back `process.exit` until running jobs and shutdown hooks have
    settled and the server has asked to exit, or `deadlineMs` (default 8000) has passed. A Next.js server alone exits
    as soon as its requests in flight are finished, which cuts background work off. A hook is either `drain`
    (default; starts at the signal, for flushing a buffer) or `exit` (runs last, one at a time and newest
    registration first, once requests are finished; for closing database and cache clients). A hook registered again
    under the same name replaces the earlier one. `deadlineMs` bounds the whole shutdown: a request or a streaming
    response still open at the deadline is cut off. `exit` hooks then still run, for at most 2 more seconds, unless
    jobs or `drain` hooks are still running (exit code 1). See the doc comment of
    `installShutdown` on other `process.exit` callers and on the time the platform allows.
  - `getJobsStatus()` returns run counts, the last result and the next run time of every job, for a health endpoint.
    `lastStatus` is the result of the last run that finished or timed out; a skipped call counts in `skips` and
    `lastSkippedAt` without replacing it.

## [0.34.0] - 2026-12-01

### Added
- `core/logger/env`: `resolveLoggerConfig(env = process.env)` and `resolveLogLevel(env)` build the
  `initializeLogger()` settings from `LOG_LEVEL` (default `info`), `LOG_CONSOLE_ENABLED` (default `true`),
  `LOG_FILE_ENABLED` (default `false`), `LOG_DIR` (default `./logs`), `LOG_FILE` (default `app.log`) and `LOG_PATH`
  (a full path that wins over `LOG_DIR` and `LOG_FILE`). Blank values count as unset. It imports no `fs`/`path`, so an
  app can call `initializeLogger(resolveLoggerConfig())` from a module that is also compiled for the edge runtime.
  Apps that kept their own copy of this resolver (`logger-init.ts`) can import it instead.

## [0.33.0] - 2026-11-15

### Added
- `createRedisRateLimiter` (`core/rate-limit/redis-rate-limiter`). A fixed-window limiter that counts in Redis with a Lua
  script (`INCR`, then `PEXPIRE` on the first increment) and returns `{ allowed, remaining, retryAfter, resetIn }`
  (seconds). It takes any client with `eval(script, numKeys, ...args)`, so it does not depend on `ioredis`. When
  `getClient()` returns `null` it counts with `InMemoryRateLimitStore`. When Redis throws it keeps limiting in memory
  for `retryIntervalMs` (default 30s) and retries Redis on the first request after that, so a Redis outage neither
  allows nor blocks every request. Keys are `{keyPrefix}:{bucket}:{subject}` with `keyPrefix` defaulting to `rl`.
  The failure state is per limiter instance.
- `createMiddlewareRateLimiter` (`next/middleware/redis-rate-limiter`) wraps that limiter as an `IRateLimiter`, so an
  app can pass it to `setRateLimitAdapter` and the rate limit in `withAuthApi` and `createRateLimitMiddleware` takes
  effect with a shared Redis count.
- `serializeJsonLd` (`core/security/json-ld`, also exported from `core/security`). It returns `JSON.stringify` output
  with `<`, `>`, `&`, U+2028 and U+2029 written as `\uXXXX`, so a `</script>` inside user content cannot close a
  JSON-LD `<script>` element. `JSON.parse` of the result equals the input. A value `JSON.stringify` cannot serialize
  (`undefined`, a function) throws `TypeError`.
- `prisma/log`: `resolvePrismaLogConfig(env = process.env)`, `prismaLogDefinitions(config)` and
  `attachPrismaLogging(client, { config?, env?, logger? })`. Prisma log events go to the toolkit logger by default (or
  any logger with `debug`/`info`/`warn`/`error`). `PRISMA_LOG_LEVEL` (default `warn,error`), `PRISMA_LOG_QUERY_EVENT`
  (slow-query reports without logging every query, default on in development), `PRISMA_SLOW_QUERY_MS` (default 100),
  `PRISMA_LOG_TO_FILE` and `PRISMA_LOG_FILE` (default `./logs/prisma.log`). The client is typed structurally (`$on`),
  so `@prisma/client` is not a dependency.
- `prisma/probe`: `probeDatabase(client, migrationDirs, timeoutMs = 3000)` reads the round trip, server version and
  migrations that are on disk (`listMigrationDirs(root?, migrationsDir?)`) but not finished in `_prisma_migrations`.
  It never throws; failure and timeout come back as `{ ok: false, reason }`. `pingLine`, `serverLine` and
  `migrationsLine` return values for `printStartupBanner` (`core/utils/startup-banner`), e.g.
  `lines: [['Ping', pingLine(probe)], ['Server', serverLine(probe)], ['Migrations', migrationsLine(probe)]]`.
  `migrationsLine(probe, { locale })` takes `'en'` (default) or `'ko'` for its wording
  (`(no DB response)` / `(DB 응답 없음)`, `⚠ unknown — prisma/migrations not found` / `⚠ 확인 불가 — prisma/migrations 없음`).
  The client needs only `$queryRawUnsafe`.

## [0.32.0] - 2026-11-11

### Added
- `hooks.resolveSessionEmail(req)` for `resendVerification`. When it returns an email (the signed-in user's, from the
  app's own session check), the verification email goes to that address and the body `email` is ignored, so a signed-in
  unverified user can resend without typing an address. When it returns `null`/`undefined`, the body `email` is required
  as before. If it throws, the request is treated as having no session and `logger.warn`
  (`Session email lookup failed for verification resend`) records it.

## [0.31.0] - 2026-11-11

### Added
- `createResendVerificationHandler` (`next/auth-handlers/resend-verification.handler`), returned by `createAuthHandlers`
  as `resendVerification`. `POST { email }` issues a new verification token and sends the email through
  `EmailVerificationService.resend`. The response is `{ success: true }` with 200 whether the account exists, is
  already verified, or was sent the email, so it does not reveal which addresses are registered. Unexpected failures
  (token store, mail sender) keep the same response but are logged with `logger.error`
  (`Verification email resend failed`) so an outage does not stay hidden. An invalid email answers 400, a missing
  `emailSender` answers 500. Apps route it (for example `POST /api/auth/resend-verification`) and keep it behind
  their auth rate limit.

## [0.30.1] - 2026-11-09

### Fixed
- `/me` and the `/mfa/*` management handlers now reject an access token revoked by logout. The shared resolver
  (`createAccessUserResolver`) checks the checker registered with `setAccessTokenBlacklistChecker`, the same rule
  `withAuthApi` applies, and answers 401 for a revoked token. Before this, `/me` kept returning the user for a
  logged-out token until it expired. Apps that checked the blacklist in their own `/me` route before delegating can
  drop that check.

## [0.30.0] - 2026-11-09

### Added
- TOTP multi-factor authentication with one-time recovery codes (`core/auth/mfa`: `totp`, `secret-box`, `recovery-codes`,
  `attempt-store`, `mfa.service`, `types`, `amr`). SHA-1, 6 digits, 30 seconds, one step of drift allowed, a code cannot
  be reused. Secrets are encrypted with AES-256-GCM (`v1.<keyId>.<iv>.<ciphertext>.<tag>`, first key encrypts, the others
  only decrypt so keys can rotate). Recovery codes are 10 `xxxx-xxxx` codes stored as SHA-256 hashes.
- Login and the OAuth callback add a pending step. For a user with MFA on, no access or refresh token is issued;
  a 300 second `mfa_pending` token is returned instead (cookie, `mfaToken` in the body, or both, following
  `tokenDelivery`), and the OAuth callback redirects to `urls.mfaChallenge` with only the pending cookie set.
- Six handlers in `next/auth-handlers/mfa.handlers`: `createMfaVerifyHandler`, `createMfaStatusHandler`,
  `createMfaSetupHandler`, `createMfaEnableHandler`, `createMfaDisableHandler`, `createMfaRecoveryCodesHandler`.
  `createAuthHandlers` returns them as `mfaVerify`, `mfaStatus`, `mfaSetup`, `mfaEnable`, `mfaDisable`, `mfaRecoveryCodes`.
- Access tokens carry an `amr` claim (`pwd`, `fed`, `otp`, `rec`, `mfa`) only when MFA is configured. `/me` reports `mfaEnabled`.
- `PrismaMfaRepository` (`prisma/auth-adapter/mfa-repository`) and the `UserMfa` / `MfaRecoveryCode` schema below.
- Failure limits: 5 failures per pending token discards it; 10 failures per user within 900 seconds lock the user for
  900 seconds (verify and the management endpoints count together, 429 `MFA_LOCKED` with `retryAfter`).
- `MfaLockedError` (`core/auth/errors`, code `MFA_LOCKED`, status 429, `retryAfter` in seconds) for a locked user.
- `resetMfa({ repository, attemptStore }, userId)` (`core/auth/mfa`) for operators: removes the user's MFA settings
  and clears their failure count and lock.
- A successful password reset clears the user's MFA failure count and lock (only when `mfa` is configured; a failure
  to clear is logged and does not change the reset result).
- Attempt stores: `createCacheMfaAttemptStore(cache)` for a shared cache and `createInMemoryMfaAttemptStore()` for a
  single process. For more than one server instance, inject a cache with atomic `increment`, `expire` and
  `setIfNotExists` (the toolkit Redis and Hybrid cache managers have them). Without `increment`/`expire` the store
  falls back to a non-atomic get→set, so concurrent failures can be undercounted and the limits weakened. If
  `increment` returns less than 1 (the toolkit managers' error value) the store throws rather than skip counting.
  `MfaAttemptStore.lock` returns `true` only when the call created the lock; `onMfaLocked` runs once per lock.
- New error keys are registered in `ERROR_CODES`, `AUTH_ERROR_CODE_MAP` and the ko/en/ja messages.

### Changed
- Behavior fix: `createAuthProxy` and `verifyAccessTokenEdge` now reject a token whose `tokenType` is not `access`.
  Before, a refresh token or a pending token placed in the access cookie passed the edge guard. Consumers that verify
  access JWTs themselves must also reject `tokenType !== 'access'`.

### Compatibility
- MFA is off by default. When `mfa` is unset or `enabled` is false, every response body, status, cookie and token
  claim is the same as in 0.29 (no `amr`).

### Setup
```ts
import { PrismaMfaRepository } from '@withwiz/toolkit/prisma/auth-adapter';
import { createCacheMfaAttemptStore } from '@withwiz/toolkit/core/auth/mfa/attempt-store';

const handlers = createAuthHandlers({
  ...options,
  urls: { ...options.urls, mfaChallenge: '/login/mfa' },
  mfa: {
    enabled: true,
    issuer: 'my-service',
    encryptionKeys: [process.env.MFA_ENCRYPTION_KEY!], // base64 (32 bytes); first key encrypts
    repository: new PrismaMfaRepository(prisma),
    attemptStore: createCacheMfaAttemptStore(cache), // shared cache; omit and an in-memory store is used with a warning
  },
  // optional hooks (in `hooks`): onMfaEnabled, onMfaDisabled, onMfaFailed, onMfaLocked
});
```

Add the dispatch lines to the auth route:

```
POST mfa/verify          -> handlers.mfaVerify
GET  mfa                 -> handlers.mfaStatus
POST mfa/setup           -> handlers.mfaSetup
POST mfa/enable          -> handlers.mfaEnable
POST mfa/disable         -> handlers.mfaDisable
POST mfa/recovery-codes  -> handlers.mfaRecoveryCodes
```

Prisma schema (also add the back-relations `userMfa UserMfa?` and `mfaRecoveryCodes MfaRecoveryCode[]` to your `User` model; same as `docs/MODULE_USAGE.md`):

```prisma
model UserMfa {
  userId       String    @id
  secretEnc    String
  enabledAt    DateTime?
  lastUsedStep Int?
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
  user         User      @relation(fields: [userId], references: [id], onDelete: Cascade)
}
model MfaRecoveryCode {
  id        String    @id @default(cuid())
  userId    String
  codeHash  String
  usedAt    DateTime?
  createdAt DateTime  @default(now())
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([userId, codeHash])
  @@index([userId])
}
```

Notes:
- `attemptStore` must be a shared cache store when more than one instance runs; the in-memory default only counts per
  process and warns at startup.
- The toolkit does not rate-limit `/mfa/*` itself. Your route-level rate limiter must cover these routes, in addition to the failure limits above.
- With `cookieHostPrefix` the pending cookie also uses the `__Host-` prefix, which forces its path to `/`
  (`mfa.cookiePath` is ignored).

## [0.29.0] - 2026-11-05

### Added
- `core/auth/config`: `initializeAuth` accepts `cookieHostPrefix`. When on, the access, refresh and OAuth state cookies
  use `__Host-` names with `Secure`, `Path=/` and no `Domain`, and only those names are read, so a cookie planted by
  another subdomain is ignored. It requires `cookieSecure: true`, moves the refresh cookie from `/api/auth` to `/`, and
  ends existing sessions when turned on. The default keeps the current behaviour.
- `core/auth/config`: `authCookieName`, `isCookieHostPrefixEnabled`. `core/auth/cookie-names`: `HOST_COOKIE_PREFIX`.
  `core/auth/oauth`: `oauthStateCookieName`.

## [0.28.0] - 2026-11-05

### Changed
- zod 를 3 에서 4(`^4.6.7`)로 올렸다. 보안 권고(`<4.6.6`, 크기 제한이 걸린 큰 컬렉션을 검증할 때의 메모리 고갈)를 해소한다.
- 인증 핸들러의 en 검증 문구는 종전 문구(`Required`, `Invalid email` 등)로 고정해 응답을 바꾸지 않았다. 잘못된 형식의 en 문구만 `Invalid input` 으로 통일된다.

### Fixed
- zod 실패 판정을 `instanceof` 에서 `isZodError` 로 바꿨다. 소비 앱이 toolkit 과 다른 zod 사본(3·4 혼재 포함)을 써도 검증 실패가 500 이 아니라 400 으로 나간다.

## [0.27.0] - 2026-11-04

### Added
- `core/utils/ip-utils`: `extractClientIp` accepts `trustCloudflare`. Set it to `false` when the app is not
  behind Cloudflare, because a client can then send `CF-Connecting-IP` or `True-Client-IP` itself and bypass
  rate limits and IP allow lists. The default keeps the current behaviour.
- `core/auth/services/cache-token-stores`: `createCacheBlacklistChecker` and `createCacheRefreshTokenStore`
  accept `failClosed`, which passes `throwOnError` to revocation checks so a cache failure reaches the caller.
  The default keeps the current behaviour. Only `RedisCacheManager` throws: `HybridCacheManager` still falls
  back to memory on a Redis error.

### Fixed
- `core/utils/sanitizer`, `core/security/dangerous-scheme`: `sanitizeUrl` and `isDangerousUrlScheme` now ignore
  tabs, line breaks and leading control characters when reading the scheme, as browsers do, so
  `java\tscript:` is no longer treated as safe. Safe URLs are returned unchanged.
- `core/logger`: `logApiResponse` masks credential headers such as `Set-Cookie` and `Authorization`, and body
  masking now covers nested objects, arrays and password variants such as `newPassword`.

## [0.26.0] - 2026-10-25

### Fixed
- `core/cache/hybrid-cache-manager`: `HybridCacheManager.getInstance(prefix, config)` kept the Redis manager it
  was first created with. When the first call for a prefix had no Redis manager (`getCacheManager` passes
  `null` while Redis is not configured, e.g. before `initializeCache()` is called again with Redis settings),
  that prefix stayed in-memory only for the life of the process, and the reconnect timer never ran. A later
  call that passes a Redis manager now attaches it. An attached manager is never replaced.
- `core/cache`: `ttl` is interpreted the same way by every backend. `0`, negative numbers, `NaN` and
  `Infinity` mean "no ttl given" (the backend default: no expiry on Redis, `defaultTTL` in memory, the
  configured duration in `withCache`); positive fractions are rounded up to whole seconds. Before, `ttl: 0`
  stored a key without expiry on Redis but expired it immediately in memory, so a hybrid cache answered
  differently depending on which backend served the read; negative values failed on Redis (`EX` must be a
  positive integer) and were swallowed. `expire(key, ttl)` is unchanged.
- `core/cache/hybrid-cache-manager`: Redis failures in `get`/`exists` now reach the hybrid fallback path. The
  underlying `RedisCacheManager` returned `null`/`false` on errors, so the in-memory fallback counter, the
  local error threshold and the temporary Redis disable for those operations never ran.
- `core/cache/redis-cache-manager`: `exists` failures update `errors` in `getMetrics()` and the global Redis
  error state, as `get` failures already did.
- `core/cache/cache-redis`: `notifyRedisError` counts the same `Error` object once. A single failure reported by
  both `RedisCacheManager` and `HybridCacheManager` (as `setIfNotExists` already did) no longer counts twice
  toward the global disable threshold.

### Added
- `core/cache/redis-cache-manager`: `get(key, { throwOnError: true })` and `exists(key, { throwOnError: true })`
  throw on Redis command errors and when no Redis client is available, instead of returning `null`/`false`.
  A disabled cache or a globally disabled Redis is still reported as a miss. Without the option the behavior is
  unchanged (fail-open). Type `RedisReadOptions` is exported. `HybridCacheManager` uses the option internally;
  a custom Redis manager passed to it may ignore the extra argument.

## [0.25.0] - 2026-10-23

### Security
- `core/auth/services/oauth-callback.service`: an OAuth sign-in is no longer linked to an existing account
  whose own email is unverified (`emailVerified` null). Such an account may have been created by someone who
  never proved ownership of the address; linking it let that person keep signing in with their password to
  the account the victim now uses. The callback answers 403 `OAUTH_ACCOUNT_NOT_VERIFIED` (the provider-side
  check `OAUTH_EMAIL_NOT_VERIFIED` is unchanged).

### Changed
- `core/auth/services/register.service`: sign-up always creates the account with `emailVerified: null`.
  It used to record the current time when `emailVerificationRequired` was false, claiming a verification that
  never happened. Apps that read `emailVerified` as "this address is confirmed" now see null for those sign-ups.
- `next/auth-handlers` signup: with `features.emailVerificationRequired: false` the session is still issued
  right after sign-up (the same rule login uses), even though the account is now unverified.

### Added
- `next/auth-handlers`: `locale` option — a fixed `TLocale` or `(request) => TLocale`. It decides the language
  of standard error `userMessage`, `details.fieldErrors` reasons, the password-policy function's `ctx.locale`
  and the required-field messages. Without it the locale is detected from the request as before
  (`locale`/`NEXT_LOCALE` cookie, then Accept-Language). `resolveAuthLocale(options, request)` and the
  responder's `locale(request)` expose the same decision; `zodFieldErrors` and `checkPasswordPolicy` take an
  optional locale argument.

### Migration
- Existing rows keep their stored `emailVerified`; only new sign-ups change. Accounts created earlier with a
  recorded time still link to OAuth as before.
- An unverified account that wants to add OAuth sign-in has to verify its email first (or sign in with its
  password). Map `OAUTH_ACCOUNT_NOT_VERIFIED` to a message in apps that redirect callback failures.

## [0.24.0] - 2026-10-22

### Added
- `next/auth-handlers`: `hooks.extendRegisterData(data, ctx)` is now called. It was declared on
  `AuthHandlerHooks` but never invoked, so a sign-up could not store repository-specific fields such as
  a required `username`. register and signup call it after `onBeforeRegister`, with the same
  `ctx = { body, request }` (body without `password`), and pass the result to the repository.
- `core/auth/types`: `CreateUserData.extra` — repository-specific fields for `userRepository.create`.
  `RegisterService.register` accepts `extra` and forwards it.
- `prisma/auth-adapter`: `PrismaUserRepository.create` stores the keys of `extra` along with the
  standard fields. `id`, `email`, `name`, `isActive` and the configured `userFields` columns
  (password, role, emailVerified, image) are ignored in `extra`, so a hook that forwards the request
  body cannot set a role or a verification date. `SqlUserRepository` ignores `extra`.

### Changed
- `hooks.extendRegisterData` signature: `(data: { email, name? }, ctx) => Promise<Record<string, unknown>>`.
  The unused `password` field of `data` was removed; the hook never ran before, so no caller depended on it.

## [0.23.2] - 2026-10-22

### Fixed
- `core/auth/oauth` Meta: `emailVerified` was `!!data.email`. The Graph API `/me` response has no
  verification signal, so a Meta account that claims someone else's address was linked by the OAuth
  callback to the existing local account with that email. `getUserInfo` now always returns
  `emailVerified: false`, the same rule GitHub got in 0.22.1 when no verified primary email is known.
  As a result, for the `meta` provider:
  - linking to an existing local account with the same email is rejected with 403
    `OAUTH_EMAIL_NOT_VERIFIED` (matching by provider account id is unchanged, so accounts already
    linked keep signing in);
  - a new user is created with `emailVerified: null` and goes through the app's own email
    verification.

## [0.23.1] - 2026-10-22

### Fixed
- `next/middleware/error-handler`: 429 responses carried no `Retry-After` and no `X-RateLimit-*` headers.
  The rate limit middleware throws `AppError(42901, …, { resetIn })`, so the response never passes
  `responseLoggerMiddleware`, which is the only place that set `X-RateLimit-*`. The error handler now sets
  `Retry-After` (whole seconds, rounded up, at least 1) from `details.resetIn`, then `details.retryAfter`
  (`AppError.rateLimit`), then `metadata.rateLimit.reset`, and omits it when none is a finite number.
  `X-RateLimit-Limit`/`-Remaining`/`-Reset` are set from `metadata.rateLimit` when present. Other
  statuses and the JSON envelope are unchanged.

## [0.23.0] - 2026-10-19

### Added
- `core/security` (new): `isNonPublicIP`/`isNonPublicIPv4`/`isNonPublicIPv6`; string-based SSRF check
  `isSSRFSafe(url, { locale })` and `isInternalIP(hostname)` (decimal/hex/octal-encoded IPv4,
  IPv4-mapped IPv6, unicode dots, DNS rebinding domains, cloud metadata hostnames, null byte,
  protocol-relative URLs); `isDangerousUrlScheme` for redirect targets; block reason codes
  (`TSsrfBlockCode`) with ko/en/ja messages via `getSsrfBlockMessage`. `isSSRFSafe` returns
  `{ safe, code?, reason? }`; `reason` uses the given locale (default `ko`).
- `core/security/safe-fetch`: `safeFetch(url, init, { locale, maxRedirects })` resolves the host with
  `node:dns` and rejects any resolved non-public address, and follows redirects manually, re-checking
  every hop. Throws `SSRFBlockedError` with `code`. Node.js only; not re-exported from `core/security`.
- `core/logger/log-sanitizer`: `maskEmail`, `maskIpAddress`, `maskString`, `isSensitiveKey`,
  `sanitizeLogData`, `toSafeLogString`, `sanitizeLogMessage`, `createSafeLogMeta`. Opt-in; the
  logger's own request-body masking is unchanged.
- `core/rate-limit/in-memory-rate-limit-store`: `InMemoryRateLimitStore` (fixed window, entry cap with
  earliest-expiry eviction, periodic cleanup, metrics).
- `next/middleware/in-memory-rate-limiter`: `createInMemoryRateLimiter({ limit, windowMs, keyPrefix, store })`
  returns an `IRateLimiter` that can be passed to `setRateLimitAdapter`.

### Changed
- `core/utils/ip-utils` `isPrivateIP` now uses the same classification as `core/security`. Newly
  treated as private: 100.64.0.0/10 (CGNAT), all of 224.0.0.0/4 and 240.0.0.0/4 (previously only
  addresses starting with `224.`/`240.`), the full fe80::/10 and fc00::/7 ranges (previously only
  `fe80:`/`fc00:`/`fd00:` prefixes), `::`, and IPv4-mapped IPv6 of private IPv4. Malformed IPv4
  strings such as `10.abc` are no longer reported as private.

## [0.22.1] - 2026-10-19

### Fixed
- `core/auth/oauth` GitHub: `emailVerified` was `!!data.email`, i.e. "the public profile has an email",
  which says nothing about verification, and users with a private email got `email: null`. `getUserInfo`
  now reads `GET /user/emails` (the `user:email` scope it already requests) and returns the primary
  email with its `verified` flag. If the list cannot be read, it keeps the profile email and reports
  `emailVerified: false`, so the OAuth callback does not link it to an existing local account.
  The returned email can now differ from before (primary instead of public email); accounts are still
  matched by provider account id first.
- `next/auth-handlers`: in the standard body, `details.fieldErrors` carried the English zod text
  ("Invalid email", "String must contain at least 8 character(s)", "Required") even for ko/ja requests.
  The reasons now use the request locale (cookie, then Accept-Language), the same rule as
  `userMessage`. This covers the schema failures of login, register, signup, forgot/reset-password and
  verify-email, the "email required" reason when a token cannot supply it, and the 72-byte password
  limit without a `passwordPolicy`.

### Unchanged
- en requests get the same `fieldErrors` text as 0.22.0. The legacy body (`errorFormat: 'legacy'`),
  including register's `details`, is byte for byte the same.

### Removed
- devDependency `@types/bcryptjs` (a stub; `bcryptjs` 3 ships its own types).

## [0.22.0] - 2026-10-18

### Changed (breaking)
- `next/auth-handlers`: `errorFormat` now defaults to `'standard'` (was `'legacy'`). Every auth handler —
  login, register, signup, logout, refresh, me, forgot/reset-password, verify-email, OAuth authorize and
  callback, and the `createAuthHandlers` bundle — answers failures with
  `{ success: false, error: { code, key, message, userMessage: { title, description, action }, requestId?, details? } }`
  unless `errorFormat` is set. The default is decided in one place (`DEFAULT_AUTH_ERROR_FORMAT`).
- HTTP statuses do not change. Where a legacy body carried a string `code`, the same value is the standard
  `error.key`. Validation failures carry `error.details.fieldErrors`.
- The text a user sees can change: `error.userMessage.description` is the error dictionary message in the
  request locale, while the legacy `error` string was the developer message (now `error.message`).
  Password policy reasons are the same text in both shapes.

### Fixed
- `next/auth-handlers`: a request body that is missing or not JSON (e.g. `xx`) no longer becomes
  `500 INTERNAL_SERVER_ERROR`. signup, register, login, reset-password, verify-email (POST) and OAuth
  authorize now answer 400 `VALIDATION_ERROR`, the same response as their schema validation failure
  (legacy: the same string `error` as before, e.g. `Invalid input`). forgot-password answered 200 for such
  bodies and now answers its validation failure (400, legacy `Invalid email`), as it already did for an
  invalid email. OAuth authorize also answers 400 `OAUTH_PROVIDER_INVALID` instead of 500 for a JSON body
  that is not an object (e.g. `null`). The body is read by one shared helper (`readJsonBody`).
- `next/auth-handlers`: OAuth authorize / callback accept only providers that are own keys of the `oauth`
  option. Names such as `__proto__` or `constructor` used to pass the check through the prototype chain
  and end in 500; they now answer 400 `OAUTH_PROVIDER_INVALID` / `OAUTH_CALLBACK_INVALID`.

### Unchanged
- `errorFormat: 'legacy'` still returns the 0.20 bodies byte for byte (`{ success: false, error: "…", code? }`).
  It is planned for removal in 1.0.
- With a `passwordPolicy`, a password over 72 bytes is still 400 `PASSWORD_TOO_WEAK` with a message in the
  request locale (0.21.1).

### Migration
Clients that read auth failures as a string — `body.error` used as display text, `body.code` used for
branching, or `body.details.fieldErrors` — receive an object in `body.error` after upgrading. Choose one:

1. **Keep the old shape for now.** Set it explicitly where the handlers are created:
   ```ts
   createAuthHandlers({ ...options, errorFormat: 'legacy' });
   ```
2. **Read both shapes.** Use `readApiError` from `@withwiz/toolkit/core/error` on the client; it accepts the
   standard and the legacy body, so it can ship before or after the server switch:
   ```ts
   const { key, text, fieldErrors } = readApiError(await res.json());
   if (key === 'EMAIL_NOT_VERIFIED') { /* … */ }
   showError(text); // userMessage.description, else the legacy string
   ```
3. **Read the standard shape directly.** Branch on `body.error.key` instead of `body.code`, display
   `body.error.userMessage.description` instead of `body.error`, and read field errors from
   `body.error.details.fieldErrors`.

Tests that assert legacy bodies from these handlers need `errorFormat: 'legacy'` or standard assertions.
Projects whose dependency range already admits 0.22 (for example `latest`) get the new default on install.

## [0.21.1]

### Fixed
- `next/auth-handlers`: with a `passwordPolicy`, a password over 72 bytes was rejected by the request
  schema, so the reason reached the field error as the English zod text ("Password cannot exceed 72
  bytes"). The limit is now checked after the policy and answered as 400 `PASSWORD_TOO_WEAK` with a
  ko/en/ja message in the request locale. A policy that rejects long passwords itself keeps its own
  message. Without a policy nothing changes (schema failure, `Invalid input`).

## [0.21.0]

### Added
- `next/auth-handlers`: `errorFormat` option. `'legacy'` (default in 0.21) keeps the 0.20 bodies
  byte for byte; `'standard'` answers with `{ success: false, error: { code, key, message,
  userMessage, details? } }`. HTTP statuses are the same in both. The legacy string `code` becomes
  the standard `key`, so branching on it keeps working after switching.
- `next/auth-handlers`: `signup` handler (`POST /signup`) — register plus a session issued the same way
  as login when the account can sign in right away (`emailVerified` set); otherwise `verificationSent`
  without a session. `signup.autoLogin: false` never issues a session. A session failure after a
  successful sign-up falls back to the sign-up response instead of reporting a failure.
- `next/auth-handlers`: `passwordPolicy` option (`Partial<PasswordConfig>` or a function receiving
  `{ purpose: 'register' | 'reset', locale }`), applied to register, signup and reset-password.
  A violation is 400 `PASSWORD_TOO_WEAK` with the reason in `details.fieldErrors.password` (legacy:
  also in `error`). Without a policy the minimum stays 8 characters; the 72-byte limit always applies.
- `core/auth/types`: optional `EmailTokenRepository.findEmailByToken(hashedToken, type)`, implemented by
  the Prisma and SQL adapters. With it, reset-password and verify-email accept a token without `email`.
  Repositories without it behave as in 0.20 (email required).
- `next/error`: `buildErrorResponse(key, options)` / `buildErrorBody`, and `withStandardErrors(handler)`
  that rewrites string-form failures of a route into the standard shape (status and headers kept).
- `core/error`: `readApiError(body)` — client-side reader for both shapes.
- `core/types/api`: `IApiResponse.error.key`.
- `core/constants/error-codes`: `LINK_INVALID` (40008) with ko/en/ja messages. Mail-link token failures
  (reset-password, verify-email) use key `TOKEN_INVALID` — the same as the services' `AuthError` — and
  this entry's user message; the generic `TOKEN_INVALID` mapping (40102) reads as a login-session error.

### Changed
- `hooks.onBeforeRegister(data, ctx)` / `hooks.onAfterRegister(user, ctx)` receive a second argument
  `{ body, request }` (raw request body). One-argument hooks are unaffected.
- `next/middleware` error envelopes and `errorToResponse` now also carry `key`; the middleware adds
  `details.fieldErrors` for validation errors, and `errorToResponse` adds `userMessage` (locale from the
  new optional `request` argument). Existing fields are unchanged.
- `login` issues its session through the shared session issuer also used by `signup` (no behavior change).
- `AuthError` keys are the same on every path: auth handlers, `errorToResponse`, the middleware and
  `withStandardErrors` all use the error's own `code` as `key`.
- `next/error/locale-detector`: `detectServer()` also reads `accept-language` from a standard `Request`
  without the cookies API (it returned `'ko'` before).
- Register hooks' `ctx.body` excludes `password`.

### Notes
- Config-object password policies report the `PasswordValidator` reason in English. Use a policy
  function to return a message in the request locale.
- Without `features`, sign-up treats email verification as required while login does not check it, so
  `signup` issues no session unless `features.emailVerificationRequired` is `false` (as in 0.20 services).
- `findEmailByToken` separates token kinds by table; configure distinct tables per kind.

### Planned for 0.22
- `errorFormat` defaults to `'standard'`. Code reading the string `error` of auth handler failures
  should switch to `readApiError` (or `error.userMessage.description` / `error.key`) before upgrading.

## [0.20.0]

### Added
- `core/error/messages`: Japanese dictionary (`jaMessages`). `getErrorMessage(code, 'ja')`
  previously returned the Korean text because the `ja` registry pointed at
  `koMessages`. All three dictionaries now carry the same codes and fields, and a
  unit test fails when a code or field is missing from `en` or `ja`.
- `next/error/locale-detector`: `detectServer()` also reads the `NEXT_LOCALE`
  cookie (the name Next.js and next-intl use), after the existing `locale`
  cookie. Accept-Language now picks the first supported language in the list
  instead of looking only at the first entry, and cookie values are matched
  case-insensitively.

### Fixed
- `next/middleware/wrappers`: `withPublicApi`, `withAuthApi`, `withAdminApi`,
  `withOptionalAuthApi` and `withCustomApi` seeded the context with
  `locale: 'ko'`. `initRequestMiddleware` only detects a locale when none is set,
  so detection never ran and every error envelope's `userMessage` was Korean.
  The wrappers now detect the locale from the request when building the context,
  so errors thrown before `initRequestMiddleware` (security, CORS) are localized
  too. Handlers that read `ctx.locale` now see the request locale instead of
  always `'ko'`.
- `core/error/friendly-messages` (deprecated, not in the export map):
  `getFriendlyMessage()` ignored `locale` and always returned its own Korean
  table. It now delegates to `getErrorMessage()`, so its Korean text matches
  `friendly-messages-v2` (for example 50001).

## [0.19.0]

### Added
- `core/cache`: atomic `setIfNotExists(key, value, ttl?)` on all four cache
  managers. It returns `true` when this call stored the value and `false` when
  the key already existed, so a toolkit manager passed straight to
  `createCacheRefreshTokenStore()` now takes the atomic path when marking a
  refresh token as used. Previously no toolkit manager had the method, and
  rotation was only serialized inside one process, so instances sharing a cache
  could both accept the same refresh token.
  - `RedisCacheManager`: Upstash `SET key value NX` (with `EX ttl` when given),
    atomic across instances. Redis errors are thrown rather than reported as
    `true` (which would allow token reuse) or `false` (which the refresh service
    treats as reuse and answers by revoking the whole token family).
  - `InMemoryCacheManager`: atomic within one process; expired keys count as
    absent.
  - `HybridCacheManager`: uses Redis when available; falls back to in-memory
    when Redis is unavailable or errors with `fallbackOnRedisError` enabled
    (atomic only within one process while falling back).
  - `NoopCacheManager`: always `true`, matching the previous behaviour of the
    token store on a disabled cache.
  - The method is optional on `IUnifiedCacheManager`, so custom managers keep
    compiling; the token store still serializes in-process when it is missing.

## [0.18.0]

### Added
- `next/utils/csv-export`: `timeZone` option (IANA name, e.g. `'Asia/Seoul'`) on
  `CsvExportOptions`/`BatchExportOptions` for the filename date
  (`{filename}_{YYYY-MM-DD}.csv`). The date was always computed in UTC, so users
  ahead of UTC who downloaded between local midnight and the UTC date change got
  the previous day's date. Without the option the date is still UTC; an unknown
  time zone falls back to UTC and logs a warning.
- Build test `__tests__/build/pure-node-esm.test.ts`: every subpath outside
  `next/*` must import from plain Node.js ESM without Next.js. `next/*` subpaths
  import `next/server` without an extension, as Next.js expects, and are meant to
  run inside a Next.js app; the README now states this boundary.

### Fixed
- `core/cache`: the `cache` and `geoCache` constants were created by calling
  `getCacheManager()` at module evaluation. When the module was imported before
  `initializeCache()`, both stayed a no-op manager for the life of the process,
  so caching and `invalidateCache` silently did nothing even after
  initialization. They are now lazy objects that resolve the configured manager
  on every call; names, types and usage are unchanged, and they share storage
  with `getCacheManager()` for the same prefix. The "not initialized" warning is
  now logged once on first use instead of at import time.
- `core/cache`: `withCache()` called before `initializeCache()` threw
  `ConfigurationError` while computing the TTL and never ran the original
  function. It now logs the "not initialized" warning once and returns the
  original function's result without caching, matching `getCacheManager()`.

## [0.17.1]

### Fixed
- `core/auth/jwt/cookie`: `setTokenCookies`/`clearTokenCookies` silently fell
  back to `secure=false` and a `JWT_DEFAULTS`-derived `maxAge` (access 7d,
  refresh 30d) when called before `initializeAuth()`. An app configured with a
  1h access expiry could therefore issue week-long cookies with no signal
  anywhere. The fallback values are unchanged, but the first fallback in a
  process now logs a single `[Auth]` warning so the misordered initialization
  is visible.

## [0.17.0]

### Fixed
- `core/utils/ip-utils`: `isValidIP` rejected ordinary abbreviated IPv6 addresses.
  The IPv6 branch was a list of special cases — a fully expanded eight-group
  pattern, `::1`, anything starting with `::`, and a hardcoded Google DNS
  literal — so `2001:db8::1` and every other real-world abbreviated address
  returned false. Through `extractClientIp` that turned into a wrong answer
  rather than no answer: a Cloudflare `CF-Connecting-IP` carrying an IPv6
  address failed validation, execution fell through to `X-Forwarded-For`, and
  the proxy's own address was returned as the client. Every IPv6 visitor
  therefore collapsed onto one shared identifier, and a rate limiter keyed on
  it throttled them as a single client. IPv6 is now parsed instead of pattern
  matched: at most one `::`, 1-4 hex digits per group, exactly eight groups
  when unabbreviated and fewer when abbreviated, with IPv4-mapped tails
  (`::ffff:192.0.2.1`) counted as two groups. `isValidIP` also tests for `:`
  before `.` so those mapped forms no longer enter the IPv4 branch.
- `core/utils/ip-utils`: `isValidIP` accepted IPv4 octets that were not plain
  decimal numbers, because it validated them with `parseInt`, which stops at
  the first non-digit. `1abc.2.3.4` passed as valid, and `01.2.3.4` passed as a
  second spelling of `1.2.3.4` — two keys for one address wherever the result
  is used as a cache or counter key. Octets must now match
  `0|[1-9][0-9]{0,2}`, which also excludes leading `+`/`-` and surrounding
  whitespace.

### Added
- `core/utils/ip-utils`: `extractClientIp` takes an optional second argument,
  `{ trustedProxyHops }`, naming how many entries at the **end** of
  `X-Forwarded-For` were appended by trusted proxies. The header accumulates as
  `client, proxy1, proxy2`, so the last entry is the client only when exactly
  one proxy is in front of the app; behind two (a CDN and a platform edge, say)
  the last entry is the CDN. The hop count is subtracted from the end, and a
  chain shorter than the count yields `null` rather than reaching back into the
  part of the header the client controls. The default is 0, which is the
  previous behaviour, so existing single-argument calls are unaffected.

### Tests
- `__tests__/unit/utils/ip-utils`: the IPv6 cases covered `::1`, the hardcoded
  Google DNS address and one fully expanded address — each matching its own
  special case — so no test ever exercised the abbreviated form the
  implementation could not parse. The suite now covers abbreviated addresses,
  duplicate `::`, oversized and miscounted groups, non-decimal IPv4 octets, an
  IPv6 `CF-Connecting-IP`, and the hop-count argument including its
  out-of-range and default behaviour.

## [0.16.0]

### Changed
- `next/error/error-processor`: `handlePrismaError` now follows the shared Prisma
  mapping table instead of its own branch list. **`P2003` returns 400 (was 422)**
  and `P2011` returns 400 (was 500); `PrismaClientValidationError` returns 400
  (was 500). Status codes, error codes and messages all come from the table now,
  via the extracted `resolvePrismaError()` that `ErrorProcessor.process()` shares.
  The response shape `{ success, error: { code, message } }` is unchanged, and
  `details.prismaCode` is no longer attached. Anything branching on 422 for a
  foreign-key violation has to branch on 400.

### Added
- `core/auth`: `IRefreshTokenStore` gained the optional `markUsedIfUnused(jti, meta)`
  method — a compare-and-set that returns true when it recorded the use and false
  when the token was already consumed. Stores that do not implement it keep the
  previous `isUsed` → `markUsed` flow unchanged.

### Fixed
- `core/auth/token-refresh.service`: concurrent `refresh()` calls with the same
  refresh token all succeeded and each received a new token, because the user
  lookup and token signing awaited between the `isUsed` check and `markUsed`.
  Rotation now confirms consumption through `markUsedIfUnused`; a false result is
  treated as reuse, invalidating the family and rejecting with
  `TOKEN_REUSE_DETECTED`. `createCacheRefreshTokenStore` implements it with the
  cache's atomic `setIfNotExists` when available, and otherwise serializes
  exists → set per jti inside the store instance. Deployments running several
  instances should inject `setIfNotExists`; see the auth README.
- `core/cache/cache-wrapper`: `withCache` re-ran the original function when the
  fetch threw, or when `set` or the store log failed after a successful fetch,
  because one try block covered lookup, fetch and store. Only a failed cache
  lookup now degrades to a single execution; a fetch error propagates without a
  retry, and store failures are logged while the result already obtained is
  returned.
- `next/utils/csv-export`: `createSimpleCsvResponse` and
  `createStreamingCsvResponse` put the filename straight into
  `Content-Disposition`, so a non-ASCII name (`filename: '회원목록'`) or one
  containing a line break raised a TypeError while `NextResponse` was being
  constructed — HTTP header values must be a ByteString. Printable-ASCII names
  without quotes or backslashes keep the previous format; every other name now
  carries an ASCII fallback plus RFC 5987 `filename*=UTF-8''<percent-encoded>`.
  The streaming response computes its headers before the stream starts.

### Tests
- `__tests__/unit/utils/csv-export`: the suite duplicated the implementation
  inside the test file and never executed the source, and the copy had already
  drifted from it (`boolFormatter.korean` 'Yes' against the source's '예'). It
  now imports `csv-export.ts` and `csv-export-format.ts` and uses the real
  `next/server` module, covering response bytes (BOM), download headers, batch
  streaming, early termination and fetcher failure.
- `__tests__/integration/cache`: the previous suite asserted values it had put
  into its own mock Redis and Map without importing the toolkit at all. It now
  composes `initializeCache` → `cache-factory` → in-memory/hybrid managers →
  `withCache` → `cache-invalidation` as real modules, mocking only the logger.
- `__tests__/vitest.config.ts`: `exclude` overrides vitest's defaults, and it
  listed only `['node_modules', 'dist']`, so tests under `.claude/worktrees/`
  were collected as a second copy of the whole suite. It now spreads
  `configDefaults.exclude` and adds `**/.claude/**`.
- `__tests__/unit/utils/timezone`: `getUserTimezone` was asserted to contain a
  slash, which assumed every IANA identifier has the `Area/Location` shape.
  `UTC` is a valid identifier and has no slash, so the test passed on a machine
  set to `Asia/Seoul` and failed on a CI runner set to UTC — the first release
  workflow run hit exactly this. It now asserts the returned name is usable as a
  time zone instead of matching a shape.

### CI
- `.github/workflows/release.yml`: publishing moved to npm Trusted Publishing
  (OIDC). npm classic tokens were revoked, so the `NPM_TOKEN` path no longer
  works; pushing a `v*` tag now publishes with no stored secret and no token to
  rotate. The job refuses to publish when the tag and `package.json` version
  disagree, and does not use a dependency cache.

### Chore
- `package.json`: `packageManager` is pinned to npm, and other package managers'
  lockfiles are gitignored. `pnpm install` kept recreating `pnpm-lock.yaml` and
  installing the optional peer `argon2`, which broke the password-hasher test's
  premise. This does not affect projects installing this package as a dependency.

## [0.14.0]

### Security
- `core/system/environment`: `checkEnvironmentVariables()` no longer returns the
  first 20 characters of the JWT secret — `JWT_SECRET.value` is now `'***'`
  (same masking as `REDIS_REST_TOKEN`). Anything that surfaced `getSystemInfo()`
  (admin dashboards, `/api/system`) was leaking a usable prefix of the HMAC key.
- `core/cache/inmemory-cache-manager`: `set()` skips (with a warning) an item
  whose estimated size exceeds `maxMemoryMB`, and any item when `maxSize <= 0`.
  Previously the eviction loop could never free enough space and spun forever,
  freezing the event loop — a single oversized cached response could take the
  whole process down. The loop now also stops as soon as the cache is empty.
- `core/utils/input-validation`: `validateURL` SSRF guard now rejects
  IPv4-mapped IPv6 literals (`http://[::ffff:127.0.0.1]/`,
  `[::ffff:169.254.169.254]`, hex form `[::ffff:7f00:1]`), `localhost.` with a
  trailing dot, and the previously missing reserved ranges 100.64.0.0/10,
  192.0.0.0/24, 224.0.0.0/4 and above. `allowLocalhost: true` still permits all
  of them.
- `next/auth-handlers`: new `refreshTokenStore` option on `AuthHandlerOptions`.
  When set, the refresh handler runs rotation + reuse detection and attaches the
  **rotated** refresh token to the response (it previously re-attached the old
  one, and never wired the store), and the logout handler revokes the submitted
  refresh token's family via `revokeByToken` before clearing cookies (logout
  still succeeds if the token is expired or forged). Without the option the
  handlers behave exactly as before.
- `core/api-key/api-key.service`: `updateApiKey` now clamps `customRateLimit`
  and every `endpointLimits` value to the plan limit, matching `generateApiKey`.
  New optional 5th argument `plan`; when omitted the current stored `rateLimit`
  is used as the cap, so the update path can never raise a limit. Previously a
  user could PATCH their own key above the plan limit.
- deps: `npm audit fix` — `@aws-sdk/xml-builder` 3.972.16 → 3.972.40 drops the
  vulnerable `fast-xml-builder` (GHSA-5wm8-gmm8-39j9, high) and
  `fast-xml-parser` (GHSA-gh4j-gqv2-49f6, moderate). Production audit is clean.

## [0.12.0]

### Added
- `core/api-key/errors`: typed errors for the api-key core. `ApiKeyError`
  (extends `Error`, carries a stable `code`), `API_KEY_ERROR_CODES`
  (`API_KEY_NOT_FOUND` / `API_KEY_OWNERSHIP` / `API_KEY_PLAN_RESTRICTED` /
  `API_KEY_LIMIT_REACHED`) and the `isApiKeyError(error, code?)` guard.
  The guard checks `name` + `code` structurally (not `instanceof`) so it keeps
  working across duplicated package instances. Consumers should branch on the
  code instead of matching error message strings — messages are unchanged for
  backward compatibility, but they are no longer part of the contract.
- `core/api-key` README: module usage guide (ports wiring, key lifecycle,
  typed-error handling at the HTTP boundary, rotation / cache-resilience
  semantics, `next/oapi` middleware recipe), in English and Korean.

### Changed
- `core/api-key/api-key.service`: all five throw sites (`requireOwned` not-found /
  ownership, restricted-plan generate, key-limit on generate and regenerate) now
  throw `ApiKeyError` with the matching code. Messages are byte-identical to
  0.11.0, so message-based handling keeps working during migration.
- `regenerateApiKey`: rotating an **active** key without `keepOldKeyActive` no
  longer fails at the plan limit — the limit check now accounts for the old key
  being deactivated (a rotation leaves the net key count unchanged).
  Regenerating an inactive key, or rotating with `keepOldKeyActive: true`, still
  enforces the limit as before (both are a net +1).

### Fixed
- `regenerateApiKey`: the restricted-plan check now runs **before** the old key
  is deactivated. Previously a regenerate under a restricted plan (e.g. after a
  plan downgrade) deactivated the old key and then failed, leaving the user
  with no working key.
- `validateApiKey`: cache-store failures (read, write, and the expired-entry
  invalidation) are now treated as a cache miss instead of failing validation —
  previously a cache outage (e.g. Redis down) failed every API-key
  authentication even though the repository was healthy. Cache invalidation on
  `updateApiKey`/`deleteApiKey` still propagates failures so a revoke is never
  silently skipped.
- `ApiKeyError.code` is now `readonly`.

## [0.11.0]

### Added
- `next/proxy`: edge route guard for Next `middleware.ts` / `proxy.ts`.
  `createAuthProxy({ secret, isProtected, loginPath?, redirectParam?, cookieName?,
  algorithms? })` verifies the access-token cookie with `jose` (HS256) and returns
  a login redirect (unauthenticated / invalid), `NextResponse.next()` (valid), or
  `undefined` for unprotected paths so it composes with an existing proxy. Also
  `verifyAccessTokenEdge(token, { secret, algorithms? })` as the low-level
  primitive. **Edge-safe**: imports only `next/server` + `jose` + a pure
  cookie-name leaf — never `node:crypto` / winston (verified against the built
  `dist/next/proxy.js` import closure).
- `core/auth/services/cache-token-stores`: batteries-included token stores over
  `core/cache` (redis / inmemory / hybrid). `createCacheBlacklistChecker(cache)`
  for access revoke (structurally compatible with `IAccessTokenBlacklistChecker`,
  so it drops into `setAccessTokenBlacklistChecker`) and
  `createCacheRefreshTokenStore(cache)` implementing `IRefreshTokenStore`
  (rotation / reuse-detection / family revoke). Keys are namespaced and derived
  from a sha256 identifier (the raw token is never used as a key); TTLs align with
  token expiry.
- `core/auth/cookie-names`: pure constant leaf (`ACCESS_TOKEN_COOKIE` /
  `REFRESH_TOKEN_COOKIE`) exposing the cookie names as a single source that is safe
  to share across node and edge.
- `core/auth` README: a **recommended default recipe** section
  (initialize → handlers → revoke/rotation stores → edge guard → DB role re-fetch),
  in both the English and Korean module READMEs.

### Changed
- `initializeAuth`: warns when the resolved `accessTokenExpiry` exceeds 24h,
  nudging toward a short access (e.g. `15m`) + refresh rotation to maximize the
  revoke/expiry effect. The default constant (`JWT_DEFAULTS` = `7d`) is
  **unchanged** this release; shortening the default is reserved for the next
  major (1.0).

### Fixed
- `setTokenCookies` / `clearTokenCookies`: the `domain` option was accepted but
  never forwarded to `cookies.set(...)`, so subdomain-shared cookies
  (`Domain=.example.com`) were impossible. It is now applied (when provided) to
  both the access and refresh cookies, on both set and clear.
  **Compat note**: a consumer that previously passed `domain` expecting it to be
  ignored will now see it take effect (cookies scoped to the given domain).

## [0.10.0]

### Added
- `core/api-key`: framework- and DB-agnostic API key core. `ApiKeyService`
  (generate / validate / CRUD / regenerate / track-usage) wired through
  hexagonal ports (`IApiKeyRepository`, `IApiKeyCacheStore`,
  `IPlanConfigProvider`, `IUsageTracker`), plus pure building blocks:
  `key-generator` (`generateRawKey` / `hashKey` / `keyPreview`), `ip-whitelist`
  (single-IP + CIDR matching), and a `validateApiKeyRecord` FSM. `plan` is a
  plain `string` (no enum dependency); update / delete / regenerate all
  invalidate the validation cache.
- `next/oapi`: `createApiKeyAuth` (x-api-key auth middleware over the core
  service, with IP whitelist + usage checks), `buildOpenApiSpec` (auto-injects
  the `X-API-Key` securityScheme), and pure pagination / search / `requireParam`
  helpers.

### Changed
- `setTokenCookies`: cookie `maxAge` is now derived from the auth config's
  `accessTokenExpiry` / `refreshTokenExpiry` (injected at `initializeAuth`)
  instead of being hard-coded (was 15min access / 7d refresh), making the cookie
  lifetime a single source of truth with the JWT expiry. Falls back to
  `JWT_DEFAULTS` when uninitialized. Adds `durationToSeconds`
  (`@withwiz/toolkit/core/auth/duration`) and `CookieOptions.accessTokenMaxAge`
  / `refreshTokenMaxAge` overrides. (Also shipped standalone as the 0.9.3 patch.)

### Security & packaging (pre-release audit — 5 reviewers + harness Evaluator)
- `ip-whitelist`: validate CIDR mask range (0–32) and octet range (0–255),
  closing an IP-whitelist **fail-open** (e.g. a `/40` typo was treated as `/8`,
  `999.x` matched via `& 0xFF`).
- `ApiKeyService.getApiKey` / `getApiKeys` enforce ownership (admin override),
  preventing cross-user metadata access (IDOR).
- `validateApiKey` re-checks natural expiry on cache hits (avoids a stale-auth
  window where an expired key stays valid for the cache TTL).
- `generateApiKey` blocks restricted plans explicitly (single source of truth
  with `validateApiKeyRecord`, no longer relying on a `0` key limit).
- `createApiKeyAuth` wraps the flow in a top-level try/catch, degrading
  unexpected errors to a controlled `500`.
- `ApiKeyValidationResult.error` is now a string-literal union; `IUsageTracker.logUsage`
  is optional (the core/middleware never call it).
- **NodeNext/node16 compatibility**: per-file subpath exports + self-referential
  imports (matching `core/auth`) so every named export resolves for strict
  ESM consumers.

## [0.9.2]

### Chore
- Removed the stray `pnpm-workspace.yaml` from the repository (and purged it
  from git history). This package is npm-only; the file was never part of the
  published package and had no effect on consumers.

## [0.9.1]

### Performance
- `InMemoryCacheManager` now tracks LRU order through the entry `Map`'s
  insertion order instead of a parallel `accessOrder` array. Cache hits
  re-insert the entry and eviction pops the oldest key, making both paths
  O(1) and removing the previous O(n) `indexOf`/`splice` scans. Per-op
  debug logging in the hot path was also dropped.
- `HybridCacheManager.invalidate*` skips the `Promise.allSettled` wrapper
  when only one backend is active (the common memory-only path); the Redis
  branch remains independently error-guarded.

### Docs
- Added `docs/FEATURES.md`: a feature catalog for all source modules.

## [0.9.0]

### Added
- Raw SQL auth adapter (`@withwiz/toolkit/core/auth/adapters/sql`): built-in
  `SqlUserRepository`, `SqlOAuthAccountRepository`, `SqlEmailTokenRepository`
  implementing the `core/auth` repository interfaces over raw SQL. Supports
  PostgreSQL and MySQL via a driver-independent `QueryExecutor`, with
  overridable table/column names (snake_case defaults). The auth module can now
  run with Prisma or raw SQL.

## [0.8.0] - 2026-06-15

### Breaking — React layer removed (extracted to `@withwiz/ui`)

- The entire `react` tier — UI components (`react/components/ui/*`), hooks
  (`useDataTable` / `useDebounce` / `useExitIntent` / `useTimezone`),
  `react/error/error-display`, and browser-context utils
  (`react/utils/client-utils`, `react/utils/qr-code`) — was extracted to the
  standalone [`@withwiz/ui`](https://github.com/greeun) package and **removed**
  from this package.
- All `./react/*` subpaths were removed from `exports`. `@withwiz/ui` mirrors
  the same `react/*` namespace, so migration is a prefix swap:
  `@withwiz/toolkit/react/*` → `@withwiz/ui/react/*`.
- `@radix-ui/react-select` dropped from dependencies (only the react tier used it).
- `react` / `react-dom` peers are **retained** (still `optional`) — `next/error/ErrorBoundary`
  is a React component, so the `next` tier still needs React.
- The package is now three tiers: `core` / `next` / `prisma`.

```bash
# Migration codemod (macOS sed)
grep -rl '@withwiz/toolkit/react' src | xargs sed -i '' 's|@withwiz/toolkit/react|@withwiz/ui/react|g'
# then add @withwiz/ui to dependencies
```

### Added

- **tokenDelivery 모드** — 인증 토큰 전달 방식을 `'cookie' | 'header' | 'hybrid'` 중 선택 가능 (`AuthConfig.tokenDelivery`, `AuthHandlerOptions.tokenDelivery`). 우선순위: 핸들러 옵션 > 전역 config > `'hybrid'`(기존 동작, non-breaking).
  - `cookie`: 응답 body 에서 토큰 제거, HttpOnly 쿠키 전용. 미들웨어 헤더 폴백 비활성.
  - `header`: 쿠키 미설정, body/Authorization 헤더 전용. refresh 가 body `{ refreshToken }` 입력 지원 (신규).
  - `hybrid`: 기존 동작 + refresh 의 body 폴백 추가 (쿠키 우선, additive).
- 설계 문서: `docs/auth/2026-06-12-token-delivery-mode-design.md`

### Notes

- 기본값이 `'hybrid'` 이므로 기존 소비 프로젝트는 무수정 동작.
- OAuth callback 은 redirect 특성상 모드와 무관하게 쿠키 전달 — header 모드 앱은 hybrid 권장.

## [0.7.1] - 2026-06-11

### Fixed

- `next/utils` csv-export 의 date-fns optional peer 정합 수정.

## [0.7.0] - 2026-05-26

### Breaking — 프레임워크 티어 재구조화

`src/` 전체와 모든 npm subpath를 프레임워크 의존성에 따라 **4개 티어**로 분리:

```
core/   ← 프레임워크 독립 (pure TS, zero framework dep)
next/   ← Next.js 의존
react/  ← React 의존
prisma/ ← Prisma 어댑터
```

- **Hard cut**: 구 subpath에 대한 alias를 제공하지 않음 (deprecate 사이클 없음). 모든 소비 프로젝트는 import 경로를 일괄 치환해야 함.
- `core`는 어떤 프레임워크도 import하지 않음. `next`/`react`/`prisma`는 `core`만 import 가능하며 서로 import 불가. `./initialize`는 모든 티어를 조립하는 composition root 예외.
- `error` 배럴 **3-way 분할**: `core/error`(AppError·코드·i18n 메시지·`extractErrorInfo`) / `next/error`(error-handler·LocaleDetector·ErrorBoundary) / `react/error`(error-display).
- `utils` 배럴 **2-way 분할**: `core/utils`(sanitizer·type-guards 등 pure) / `next/utils`(api-helpers·cors·csv-export·error-processor) / `react/utils`(client-utils·qr-code).
- `extractErrorInfo`는 의존성 없는 순수 함수로, `react`에서 `core/error`로 강등 (티어 규칙 준수).

### Added

- **`peerDependenciesMeta`**: `next`/`react`/`react-dom`를 `optional`로 선언 → `core` 티어만 쓰는 소비자(백엔드·CLI)가 프레임워크 미설치 경고 없이 사용 가능.
- **`"type": "module"`**: ESM-only 출력에 맞춘 선언 (기존 누락으로 인한 bare-node `MODULE_TYPELESS_PACKAGE_JSON` 경고·reparse 오버헤드 제거).
- **`docs/FRAMEWORK_TIERS.md`** 신설: 티어 모델·규칙·티어별 모듈표·마이그레이션 매핑.
- OAuth provider `microsoft`/`meta` subpath 추가 (기존 누락분).
- **dev 스크립트**: `build:watch` (tsup --watch), `build:types:watch` (tsc --watch) 추가 — 소비처에서 link 사용 시 변경 감지 빌드 편의.

### Fixed

- **DataTable `ColumnDef`** 에 `minWidth` / `maxWidth` 정식 선언, `as any` 캐스트 제거. 컬럼 폭 제약을 타입 시스템 안으로 끌어들여 컴파일 타임 검증 가능.

### Migration

구 → 신 경로 일괄 치환. macOS는 `sed -i ''`, Linux는 `sed -i`. **순서 중요 — 구체적 패턴부터, core 광역 치환은 마지막**:

> ⚠️ **적용 범위 — 가장 흔한 누락**: `src/`뿐 아니라 `tests/`, `__tests__/`,
> 스크립트 등 **`@withwiz/toolkit`을 import하는 모든 디렉토리**가 대상입니다.
> 테스트 파일도 toolkit을 직접 import하므로, 테스트 디렉토리를 빼고 치환하면
> 옛 경로가 잔존해 0.7에서 모듈 해석 실패(빌드/테스트 깨짐)합니다. 아래 `find .`는
> 프로젝트 루트 전체를 잡으니 디렉토리를 임의로 좁히지 마세요.

```bash
# 프로젝트 루트에서. node_modules만 제외, 나머지(src/tests/...) 전부 포함
F=$(find . \( -name "*.ts" -o -name "*.tsx" \) -not -path "*/node_modules/*")

# 1. 티어 이동 (가장 구체적)
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/auth/adapters/prisma|@withwiz/toolkit/prisma/auth-adapter|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/auth/handlers|@withwiz/toolkit/next/auth-handlers|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/auth/handler-types|@withwiz/toolkit/next/auth-types|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/auth/core/|@withwiz/toolkit/core/auth/|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/middleware/cors-config|@withwiz/toolkit/core/cors|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/middleware|@withwiz/toolkit/next/middleware|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/error/error-handler|@withwiz/toolkit/next/error/error-handler|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/error/error-display|@withwiz/toolkit/react/error/error-display|g"
for m in api-helpers cors csv-export error-processor; do
  echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/utils/$m|@withwiz/toolkit/next/utils/$m|g"
done
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/utils/client/|@withwiz/toolkit/react/utils/|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/components/ui|@withwiz/toolkit/react/components/ui|g"
echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/hooks|@withwiz/toolkit/react/hooks|g"

# 2. core 광역 (마지막 — 위 1번이 모두 끝난 뒤). 개별 모듈로 풀어 sed 방언 차이 회피
for m in auth cache config constants error geolocation logger storage system types utils validators; do
  echo "$F" | xargs sed -i '' "s|@withwiz/toolkit/$m|@withwiz/toolkit/core/$m|g"
done
```

> 참고: macOS sed(BRE)는 `\|` alternation을 지원하지 않으므로 위처럼 `for` 루프로
> 풀어 쓰는 것이 sed 방언(BSD/GNU) 차이에 안전합니다. 또한 `zsh`에서는 `$F` 같은
> 변수가 단어 분리되지 않으니 `find ... -print0 | xargs -0 sed` 형태 권장.

- `./initialize`는 변경 없음 (composition root).
- **barrel 분할 주의**: 한 import 문에서 여러 티어 심볼을 함께 꺼내쓰던 코드는 sed로 자동 분리되지 않으므로 **수동 분리** 필요:
  ```ts
  // 구
  import { AppError, errorHandlerMiddleware } from '@withwiz/toolkit/error';
  // 신 (티어별 분리)
  import { AppError } from '@withwiz/toolkit/core/error';
  import { errorHandlerMiddleware } from '@withwiz/toolkit/next/error';
  ```
- 전체 매핑표·티어 규칙은 [`docs/FRAMEWORK_TIERS.md`](docs/FRAMEWORK_TIERS.md) 참조.
- 치환 후 **빌드 + 타입체크 + 소비처 자체 테스트 스위트**를 재실행해 검증할 것.
  특히 테스트 파일도 toolkit을 import하므로, 테스트 디렉토리 누락 시 단위
  테스트에서 옛 경로 import 실패가 발생합니다 (이를 통해 누락을 역으로 탐지 가능).
- 실소비처 검증 결과:
  - 소규모(Next 16, 부분 티어): sed + `tsc --noEmit` 클린 통과
  - 대규모(Next 16 + React 19 + Prisma 7, 823 소스 + 844 테스트, 4티어 전부):
    `src` + `tests` 완전 마이그레이션 후 Turbopack 프로덕션 빌드 컴파일 성공,
    단위 테스트 7576/7587 통과, **toolkit 0.7 관련 회귀 0건**
    (잔여 실패는 DB·`next/server` 등 소비처 인프라 의존으로 0.7 무관).

## [0.6.5] - 2026-05-15

### Removed
- **BREAKING**: `auth/types` 배럴에서 `handler-types` 재내보내기 제거 (`src/auth/types/index.ts`)
  - 기존: `auth/types/index.ts`가 마지막 줄 `export * from './handler-types'`로 `AuthHandlerOptions` / `AuthHandlerDependencies` / `AuthHandlerHooks` / `AuthHandlerUrls` / `AuthHandlerResult`를 `@withwiz/toolkit/auth/types`에서도 접근 가능하게 했음
  - 변경: `auth/types` 배럴은 이제 framework-독립적 타입만 노출. handler-types(Next.js `NextRequest` 의존)는 **별도 subpath `@withwiz/toolkit/auth/handler-types`로 분리**
  - 이유: `auth/types` 배럴은 core/JWT/OAuth/Password처럼 프레임워크-독립적 타입을 모은 진입점인데, Next.js `NextRequest`를 의존하는 handler-types를 transitive하게 끌어들이고 있어 비-Next 환경에서 타입 해석 실패 위험이 있었음. 0.7 티어 분할의 사전 정리.

### Added
- **`./auth/handler-types` subpath**: `package.json` exports에 `./dist/auth/types/handler-types.js`로 신규 추가

### Migration
- **`@withwiz/toolkit/auth/types`에서 `AuthHandlerOptions` 등을 import하던 소비 프로젝트**: 새 subpath로 교체:
  ```diff
  - import type { AuthHandlerOptions } from '@withwiz/toolkit/auth/types';
  + import type { AuthHandlerOptions } from '@withwiz/toolkit/auth/handler-types';
  ```
- 영향받는 타입: `AuthHandlerOptions`, `AuthHandlerDependencies`, `AuthHandlerHooks`, `AuthHandlerUrls`, `AuthHandlerResult`
- `JWTConfig` / `JWTPayload` / `TokenPair` / `OAuthConfig` / `PasswordConfig` 등 다른 타입은 그대로 `@withwiz/toolkit/auth/types`에서 import (변경 없음)
- 본 패키지의 모든 내부 사용처는 이미 `../types/handler-types` 상대 경로를 쓰고 있어 내부 동작 차이 없음.

## [0.6.4] - 2026-05-15

### Docs
- **`docs/MODULE_USAGE.md` §3.5 "Auth Database Adapter (Prisma)" 신설**
  - 그동안 export되어 있었지만 사용 가이드가 비어있던 `PrismaUserRepository` / `PrismaOAuthAccountRepository` / `PrismaEmailTokenRepository` 사용법을 문서화
  - 요구 Prisma 스키마(기본값 기준) 전체를 모델 정의로 명시
  - `PrismaAdapterConfig.userFields` / `tokenTables` 외부화 항목과 적용 범위 명확화
  - **원칙 명문화**: `userFields`는 **Prisma 모델 필드명** 기준이며 DB 컬럼 변형은 소비 프로젝트의 `@map`으로 처리
  - **⚠️ OAuth Account 스키마 가정 경고 섹션 추가**: `PrismaOAuthAccountRepository`가 NextAuth.js v4 Adapter 호환 스키마를 강제하는 구조적 가정(4개) 명시
    1. `Account.type` 필드 + `String` 타입 (값 `'oauth'` 리터럴)
    2. `Account ↔ AccountToken` 1:1 분리
    3. `AccountToken.expiresAt`는 `Int` (epoch seconds), `DateTime` 아님
    4. 복합 unique 인덱스명 `provider_providerAccountId` (Prisma 기본 명명 규칙)
  - 위 가정에 맞지 않는 스키마를 쓰는 프로젝트가 `OAuthAccountRepository` 인터페이스를 자체 구현해 주입하는 우회로 예시 포함

### Changed
- **JWT 기본값 단일 진실 원천화** — `constants/security.ts`의 `JWT_DEFAULTS`를 실제로 사용하도록 통일 (동작 변경 없음)
  - 기존: `'7d'` / `'30d'` / `'HS256'` 리터럴이 `auth/config.ts`, `auth/handlers/{login,me}.handler.ts`, `auth/services/{login,oauth-callback,token-refresh}.service.ts` 6개 파일에 inline 복사돼 있었고, `JWT_DEFAULTS` 상수는 선언만 되고 어디서도 import되지 않는 고아 상수였음
  - 변경: 6개 파일이 `JWT_DEFAULTS.DEFAULT_ACCESS_TOKEN_EXPIRES` / `DEFAULT_REFRESH_TOKEN_EXPIRES` / `ALGORITHM`을 import하여 사용
  - `auth/config.ts`의 `configWarn` 메시지도 템플릿 리터럴로 변경해 기본값 변경 시 메시지가 자동 동기화되도록 정리
  - 효과: 향후 JWT 기본 만료/알고리즘 정책 변경 시 `JWT_DEFAULTS` 한 곳만 수정하면 됨

### Fixed
- **Prisma 어댑터 `PrismaUserRepository.verifyEmail` 자기모순 수정** (`src/auth/adapters/prisma/index.ts:138`)
  - 동일 어댑터의 `create` / `update` / `mapToBaseUser`는 이미 `config.userFields.emailVerified`를 사용 중이었으나, `verifyEmail`만 리터럴 `emailVerified` 컬럼에 쓰고 있던 회귀를 해소
  - 변경 전: `data: { emailVerified: new Date() }` (리터럴)
  - 변경 후: `data: { [this.config.userFields.emailVerified]: new Date() }` (설정 기반)
  - 회귀 테스트 추가: `__tests__/unit/auth/prisma-adapter-config.test.ts` → `describe('verifyEmail — userFields.emailVerified 일관성')` 2건 (기본값/커스텀)

### Migration
- **기본 `userFields`(`emailVerified` 컬럼명 그대로) 를 쓰는 소비 프로젝트**: 동작 차이 없음. 별도 작업 불필요.
- **`PrismaAdapterConfig.userFields.emailVerified` 를 다른 Prisma 모델 필드명으로 오버라이드한 소비 프로젝트** (예: `'verifiedAt'`, `'isEmailVerified'` 등):
  - 이번 버전부터 `userRepository.verifyEmail(email)` 호출이 **오버라이드한 Prisma 모델 필드**에 쓰여집니다 (이전에는 항상 `emailVerified` 리터럴에 쓰여졌음).
  - 점검 권장 사항:
    1. 실제 Prisma 모델에 오버라이드한 필드(`verifiedAt` 등)만 존재하는지 확인 — 만약 `emailVerified` 필드가 함께 남아있었고 이메일 인증이 의도와 다르게 그쪽에 기록돼 왔다면, 이번 업데이트 후 정상 필드에 기록되기 시작합니다.
    2. 양쪽 필드 데이터가 어긋나 있던 경우 일회성 백필(backfill) 마이그레이션 필요 여부 검토.
    3. 이메일 인증 상태를 읽는 화면/로직이 동일한 `userFields.emailVerified` 설정값을 사용하고 있는지 재확인.

### Notes
- 본 패키지의 `userFields` 설정은 **Prisma 모델 필드명** 기준입니다. DB 컬럼명 변형은 소비 프로젝트의 Prisma 스키마에서 `@map`으로 처리하세요 (예: `verifiedAt DateTime? @map("verified_at")`).

## [0.6.3] - 2026-05-14

### Added
- **Microsoft OAuth Provider** (`@withwiz/toolkit/auth/core/oauth/providers/microsoft`)
  - Microsoft Entra v2.0 `common` 테넌트 기반 server-side authorization code flow
  - `id_token` 클레임 디코딩 방식으로 사용자 정보 추출 (Graph `/me` 호출 없음)
  - `iss` / `aud` / `exp` / `oid` 검증 — `oid` 누락 시 INVALID_RESPONSE (sub 폴백 안 함, 식별자 안정성 보장)
  - `email_verified === true`일 때만 `emailVerified: true` (보수적)
  - 인터페이스 우회: `OAuthTokenResponse.access_token` 필드에 id_token 담아 반환 (`MODULE_USAGE.md` 경고 참조)
- **Meta(Facebook) OAuth Provider** (`@withwiz/toolkit/auth/core/oauth/providers/meta`)
  - Graph API **v25.0** (`META_GRAPH_VERSION` 모듈 상수)
  - GET + query string 방식 token exchange (Meta 공식 권고)
  - `/me?fields=id,name,email,picture` 응답 매핑, `picture.data.url` 폴백 처리
  - `emailVerified`: Graph API가 이메일 검증 신호를 제공하지 않아 `email` 존재 시 `true` 처리 — Microsoft(`email_verified`)·Kakao(`is_email_verified`)와 달리 strict 검증 불가(provider 한계)
  - `exchangeCodeForToken`: HTTP 200 + `{ error }` 응답 대비 `access_token` 부재 시 `OAuthError(INVALID_RESPONSE)` (미검증 캐스팅 차단)
- **`OAUTH_PROVIDERS`** 상수에 `MICROSOFT: 'microsoft'`, `META: 'meta'` 추가
- **`OAuthManager`** 가 microsoft / meta 자동 등록
- **`OAUTH_PROVIDERS` lint 테스트** — 상수에 등록된 모든 provider가 OAuthManager에 자동 등록되어 있는지 회귀 검증

### Changed
- **Kakao OAuth Provider** 응답 처리 안전성 강화 (기능 변경 없음)
  - 토큰/사용자 응답에 file-local 타입(`KakaoTokenResponse`, `KakaoAccount`, `KakaoUserResponse`) 부여
  - HTTP 200 + `error` 필드 응답에서 `error_description` 포함 `OAuthError(TOKEN_EXCHANGE_FAILED)` 발생
  - `emailVerified`: `is_email_valid === true && is_email_verified === true` 둘 다 strict true일 때만 true
  - `data.id` 누락 시 `OAuthError(INVALID_RESPONSE)` (이전엔 `TypeError`)
- **`MODULE_USAGE.md`**에 Microsoft 어댑터의 id_token-in-access_token 시맨틱 경고 추가

### Spec
- `docs/superpowers/specs/2026-05-14-oauth-providers-design.md` (2 라운드 외부 평가자 검증 완료)

## [0.5.0] - 2026-04-28

### Removed
- **BREAKING**: 도메인 특화 캐시 카테고리/상수/타입을 패키지에서 제거. 본 패키지는 보편 카테고리(ANALYTICS, USER, GEOIP, SETTINGS, RATE_LIMIT)만 다루며, 도메인 카테고리는 각 프로젝트의 extension에서 자체 정의하세요.
  - `getCacheConfig` 도메인 헬퍼 제거: `link`, `alias`, `reservedWords`, `community`, `urlToken`, `apiKey`, `apiConfig`
  - `getCacheTTL` 도메인 헬퍼 제거: `reservedWords`, `alias`, `community`, `link`
  - `CACHE_TTL_DEFAULTS` 도메인 키 제거: `LINK`, `ALIAS`, `COMMUNITY`, `RESERVED_WORDS`
  - `CACHE_DURATION_DEFAULTS` 도메인 키 제거: `LINK`, `ALIAS`, `RESERVED_WORDS`, `COMMUNITY`, `URL_TOKEN`, `API_KEY`, `API_CONFIG`
  - `CACHE_ENV_VARS` 도메인 키 제거: `CACHE_TTL_LINK/ALIAS/COMMUNITY/RESERVED_WORDS`
  - `ICacheTTLConfig`, `ICacheEnv` 타입에서 도메인 필드 제거 (LINK, ALIAS, COMMUNITY, RESERVED_WORDS, URL_TOKEN, API_KEY, API_CONFIG)
- **BREAKING**: `cache/cache-keys-legacy.ts` 모듈 통째 제거 (기존 `@deprecated`이던 `cacheKeys` export)
- **BREAKING**: `constants/security.ts`의 `API_KEY = { LENGTH, PREFIX }` 상수 제거 — API 키 prefix는 도메인 종속이므로 소비 프로젝트가 자체 정의해야 함
- **BREAKING**: `constants/pagination.ts`의 `PAGE_SIZES`에서 도메인 키 제거: `LINKS`, `RESERVED_WORDS`, `NOTICES`, `TAGS`, `CLICK_HISTORY`. 보편 키만 유지: `USERS`, `ACTIVITY`, `SEARCH_RESULTS`
- **BREAKING**: `types/qr-code.ts` `IQRCodeStats.aliasClicks` → `clicks`로 일반화

### Changed
- 가이드 주석에서 특정 서비스 특화 표현을 "도메인 특화 (소비 프로젝트의 extension에 정의)"로 일반화
- `utils/README.md`에서 별칭(Alias) 검증 섹션 제거 (해당 코드는 본 패키지에 존재하지 않으며 도메인 특화)
- `utils/optimistic-lock.ts`의 docstring 예시를 `prisma.link` → `prisma.entity`로 일반화

### Migration
- 도메인 캐시 카테고리는 소비 프로젝트의 extension에서 자체 정의:
  ```ts
  // 예시 — extensions/<서비스>/cache-config.ts
  import { isCacheEnabled } from '@withwiz/toolkit/cache';
  import { ENV } from '@/lib/env';
  export const getDomainCacheConfig = {
    link: { enabled: () => ENV.CACHE.LINK.ENABLED && isCacheEnabled(),
            duration: () => ENV.CACHE.LINK.DURATION },
    // ...
  };
  ```
- `initializeCache({ categories })`에는 보편 카테고리만 전달하면 됩니다 (도메인 카테고리는 내부 ENV에서 자체 사용).
- `IQRCodeStats.aliasClicks`를 사용하던 코드는 `.clicks`로 변경.

## [0.4.0] - 2026-04-28

### Removed
- **BREAKING**: 도메인 특화 에러 코드/헬퍼/메시지를 패키지에서 제거. 본 패키지는 보편적 에러만 다루며, 확장 코드는 각 프로젝트/서비스의 extension 영역에서 처리합니다.
  - 코드 키 제거: `INVALID_ALIAS_FORMAT` (40008), `LINK_PASSWORD_REQUIRED` (40104), `LINK_PASSWORD_INCORRECT` (40105), `LINK_NOT_FOUND` (40403), `TAG_NOT_FOUND` (40408), `GROUP_NOT_FOUND` (40410), `ALIAS_ALREADY_EXISTS` (40907), `LINK_EXPIRED` (42204), `LINK_INACTIVE` (42205), `RESERVED_WORD_USED` (42208), `CANNOT_DELETE_OWN_ACCOUNT` (42210), `FAVORITE_NOT_FOUND` (40409), `ALREADY_FAVORITED` (42209)
  - `AppError` 헬퍼 제거: `invalidAlias`, `linkPasswordRequired`, `linkPasswordIncorrect`, `linkNotFound`, `tagNotFound`, `groupNotFound`, `aliasExists`, `linkExpired`, `linkInactive`, `reservedWord`, `cannotDeleteOwnAccount`, `favoriteNotFound`, `alreadyFavorited`
  - `ErrorResponse` 헬퍼 제거: 위 헬퍼 대응 항목 전부
  - i18n 메시지(`messages/en.ts`, `messages/ko.ts`, `friendly-messages.ts`)에서 해당 코드 항목 제거

### Migration
- 소비 프로젝트는 `AppError`를 직접 생성하거나, 자체 확장 클래스(예: `LinkAppError`)를 정의해 사용하세요.
- 보편 헬퍼(`notFound(message)`, `businessRule(message)`, `conflict(message)`, `unauthorized(message)`)로 대체 가능합니다.
- 예시: `throw AppError.linkNotFound()` → `throw LinkAppError.linkNotFound()` 또는 `throw AppError.notFound('Link not found')`

## [0.2.4] - 2026-03-28

### Added
- `classifyError()` 공통 에러 분류 함수 (`constants/error-codes.ts`)
  - DB, 네트워크, 캐시, 이메일, 파일업로드 등 패턴 기반 자동 분류
  - `AppError.from()`, `processError()`, 미들웨어에서 공유
- `AUTH_ERROR_CODE_MAP` — AuthError(JWT/OAuth/Password) → 5자리 에러코드 매핑
- `AppError.corsViolation()` 팩토리 메서드
- `ErrorResponse` 유틸리티에 누락된 팩토리 메서드 추가 (invalidInput, missingField, tagNotFound 등)
- `./error/messages` subpath export (package.json)
- `classifyError()` 및 AuthError 통합 테스트 29개

### Changed
- **BREAKING**: `LINK_PASSWORD_REQUIRED` 코드 42206→40104, `LINK_PASSWORD_INCORRECT` 코드 42207→40105 (422→401)
- `error-display.ts`: v1→v2 메시지 시스템으로 전환
- `error-display.ts`: `handleApiResponse()`에서 `throw new Error` → `throw new AppError`
- `JWTManager` 생성자: `throw new Error` → `throw new JWTError`
- `r2-storage.ts`: `throw new Error` → `AppError.serviceUnavailable()` (3곳)
- `AppError` 생성자에 5자리 코드 유효성 검증 추가 (10000~59999)
- `middleware/error-handler.ts`에서 AuthError를 `AUTH_ERROR_CODE_MAP` 기반으로 정밀 매핑
- 에러코드 번호 갭에 `Reserved:` 주석 문서화

### Fixed
- catch 블록에서 모든 에러가 500으로 뭉개지던 문제 — 식별 가능한 에러에 명시적 상태코드 사용
- JWTError/OAuthError가 500으로 fallback되던 문제
- `error-handler.ts`와 `middleware/error-handler.ts`에서 동일 AuthError의 응답 코드 불일치 수정
- `friendly-messages.ts` v1 deprecated 처리

## [0.1.1] - 2025-03-03

### Added
- New cache environment configuration module (`cache/cache-env.ts`)
- Batch processor for geolocation operations (`geolocation/batch-processor.ts`)
- Enhanced provider support for geolocation services
- Additional type exports for better TypeScript integration
- Comprehensive package.json exports for subpath imports

### Changed
- Updated package structure with additional entry points
- Improved cache manager factory pattern
- Enhanced error recovery mechanisms

### Fixed
- Cache invalidation edge cases
- Error handler response formatting

### Documentation
- Added test plan and progress tracking
- Enhanced README files in modules
- Improved API documentation

## [0.1.0] - 2025-02-XX

### Initial Release

#### Core Features
- **Authentication** (`auth/`)
  - JWT token management
  - Password hashing (bcryptjs)
  - OAuth2 support
  - Prisma adapter for user persistence
  - Email token generation

- **Caching** (`cache/`)
  - Multiple cache backends (In-memory, Redis, Hybrid, Noop)
  - Cache invalidation strategies
  - Factory pattern for cache manager selection
  - LRU cache with size limits

- **Error Handling** (`error/`)
  - Centralized error management
  - Recovery strategies (retry, circuit-breaker, degradation)
  - Multi-language error messages (EN, KO)
  - Error logging with Winston
  - Error display components for React

- **Geolocation** (`geolocation/`)
  - Multi-provider support (IP-API, ipapi.co, MaxMind, IPGeolocation)
  - Batch processing for bulk lookups
  - Geographic data aggregation

- **Utilities** (`utils/`)
  - Input sanitization
  - URL normalization
  - CSV export
  - IP utilities
  - Type guards
  - Timezone handling
  - Short code generation
  - QR code generation (client-side)

- **React Components** (`components/ui/`)
  - Data table with sorting and filtering
  - Pagination component
  - Badge, Button, Alert, Tooltip
  - Loading bar and skeletons
  - Timezone and domain displays
  - World map chart

- **React Hooks** (`hooks/`)
  - `useDataTable` - Table state management
  - `useDebounce` - Debounced values
  - `useExitIntent` - Detect user exit intent
  - `useTimezone` - Timezone detection

- **Next.js Middleware** (`middleware/`)
  - Authentication middleware
  - Rate limiting
  - CORS handling
  - Security headers
  - Request initialization
  - Error handling
  - Response logging
  - Middleware composition

- **Storage** (`storage/`)
  - Cloudflare R2 (S3-compatible) integration
  - File upload and retrieval

- **System Monitoring** (`system/`)
  - Health checks
  - CPU, Memory, Disk monitoring
  - Network diagnostics
  - Environment detection

- **Validators** (`validators/`)
  - Password strength validation

- **Logging** (`logger/`)
  - Winston-based structured logging

### Technical Details
- **TypeScript** v5 with strict mode
- **Build**: tsup (ESM) + tsc (type declarations)
- **Testing**: vitest with >80% coverage
- **Package**: Public npm package (@withwiz/toolkit)
- **Peer Dependencies**: Next.js 15, React 18+

---

## Release Guidelines

### Version Bumping
```bash
# Patch (0.1.1 -> 0.1.2)
npm version patch

# Minor (0.1.0 -> 0.2.0)
npm version minor

# Major (0.1.0 -> 1.0.0)
npm version major
```

### Pre-Release
```bash
# Alpha: 0.1.0-alpha.0
npm version prerelease --preid=alpha
```

### Publishing
```bash
npm publish
```
