# @withwiz/toolkit

[English](README.md) | **한국어**

Shared utility library for [withwiz](https://github.com/greeun) projects — 인증, 캐싱, 에러 처리, 미들웨어, 지오로케이션, 로깅 등 프로덕션 수준의 모듈 모음.

## Features

- **Composition root** — 단일 `initialize()`로 모든 티어 설정을 한 번에 조립
- **Framework tiers** — `core` / `next` / `prisma` 3개 티어로 의존성 분리 (0.8+)
- **Auth** — JWT, password hashing, OAuth helpers (Google / GitHub / Kakao / Microsoft / Meta), state-cookie CSRF 바인딩, Prisma adapter
- **Cache** — Redis / in-memory / hybrid / noop 백엔드, factory, invalidation, defaults
- **Constants** — Error codes, messages, pagination, security constants
- **Error** — Typed `AppError`, framework-aware error handler (core · next)
- **Geolocation** — GeoIP lookup, batch processing, provider factory
- **Logger** — Winston-based structured logger with daily rotation
- **Middleware** — Auth, rate-limiting, CORS, security middleware wrappers (Next.js)
- **Storage** — Cloudflare R2 (AWS S3-compatible) storage
- **System** — Health check, system monitoring
- **Types** — Shared TypeScript types (API, DB, env, GeoIP, user, i18n, QR)
- **Utils** — Sanitizer, type-guards, CSV export, URL normalizer, timezone, IP utils, ...
- **Validators** — Password strength validator

## Installation

```bash
npm install @withwiz/toolkit
# or
pnpm add @withwiz/toolkit
# or
yarn add @withwiz/toolkit
```

### Peer dependencies (optional)

`next` / `react` / `react-dom` 은 **optional** peer입니다 — 사용하는 티어가 요구하는 peer만 설치하세요.

```bash
# next 티어를 쓸 때
# (React 도 필요 — next/error/ErrorBoundary 가 React 컴포넌트)
npm install next react react-dom

# core 티어만 쓰는 백엔드 / CLI
# (별도 peer 설치 불필요)
```

> **React 컴포넌트 분리 (0.8).** `react` 티어(UI 컴포넌트, hooks, `error-display`)는
> 독립 패키지 [`@withwiz/ui`](https://github.com/greeun) 로 추출되었습니다.
> `@withwiz/toolkit/react/*` → `@withwiz/ui/react/*` 로 import 경로를 치환하세요.

## Quick start

```ts
// Auth — JWT
import { signToken, verifyToken } from '@withwiz/toolkit/core/auth/jwt'

const token = await signToken({ userId: 'u_123' })
const payload = await verifyToken(token)
```

```ts
// Cache — Redis wrapper
import { withCache } from '@withwiz/toolkit/core/cache'

const data = await withCache('my-key', async () => fetchData(), 3600)
```

```ts
// Error — typed error class
import { AppError } from '@withwiz/toolkit/core/error'

throw new AppError('NOT_FOUND', 'Resource not found', 404)
```

```ts
// Logger
import { logInfo, logError } from '@withwiz/toolkit/core/logger/logger'

logInfo('Server started', { port: 3000 })
logError('Something went wrong', { error })
```

```ts
// Geolocation
import { getGeoLocation } from '@withwiz/toolkit/core/geolocation'

const geo = await getGeoLocation('8.8.8.8')
// { country: 'US', city: 'Mountain View', ... }
```

```ts
// Utils
import { sanitizeInput } from '@withwiz/toolkit/core/utils/sanitizer'
import { formatNumber }  from '@withwiz/toolkit/core/utils/format-number'
import { normalizeUrl }  from '@withwiz/toolkit/core/utils/url-normalizer'
```

### 토큰 전달 모드 (tokenDelivery)

인증 토큰 전달 방식을 초기화 시 선택할 수 있습니다. 기본값은 `'hybrid'`(쿠키 + 헤더 동시 지원, 기존 동작)입니다.

```typescript
import { initialize } from '@withwiz/toolkit/initialize';

initialize({
  auth: {
    jwtSecret: process.env.JWT_SECRET!,
    tokenDelivery: 'cookie', // 'cookie' | 'header' | 'hybrid' (기본)
  },
});
```

핸들러별로 덮어쓸 수도 있습니다 (옵션 > 전역 > `'hybrid'` 순):

```typescript
createAuthHandlers({ ...options, tokenDelivery: 'header' });
```

| 모드 | 토큰 위치 | 특징 |
|---|---|---|
| `cookie` | HttpOnly 쿠키 전용 | 응답 body 에서 토큰 제거 — XSS 노출 면 최소. 브라우저 앱 권장 |
| `header` | `Authorization: Bearer` + body | refresh 는 body `{ refreshToken }` 으로 전달. 클라이언트 저장소는 XSS 에 상대적으로 취약 — 비브라우저 클라이언트용 |
| `hybrid` | 둘 다 | 기존 동작. 쿠키 우선, 헤더/body 폴백 |

**제약**: OAuth callback 은 redirect 응답이라 모드와 무관하게 쿠키로만 토큰을 전달합니다. OAuth 를 쓰는 앱은 `'cookie'` 또는 `'hybrid'` 를 사용하세요.

### 인증 계약 (0.21, 0.22 부터 표준 오류 기본)

`createAuthHandlers` 는 `signup`(가입 + 자동 로그인)도 돌려주고, 다음 옵션을 받는다.

```typescript
createAuthHandlers({
  ...options,
  errorFormat: 'standard',      // 0.22 부터 기본 | 'legacy'(0.21 기본, 1.0 에서 제거)
  passwordPolicy: { requireUppercase: true },     // 또는 (password, { purpose, locale }) => ({ ok } | { ok: false, message })
  signup: { autoLogin: true },  // 기본 true
});
```

- **오류 응답**: 0.22 부터는 `errorFormat` 을 지정하지 않으면 표준 형태로 응답한다.
  `{ success: false, error: { code, key, message, userMessage: { title, description, action }, requestId?, details? } }`
  분기는 `key` 로 하고, 화면에는 `userMessage.description` 을 표시하며, 필드 오류는 `details.fieldErrors` 에 있다.
  legacy 의 문자열 `code` 값이 standard 의 `key` 가 되므로 분기 문자열은 바뀌지 않는다.
  `errorFormat: 'legacy'` 를 명시하면 1.0 전까지 0.20 의 문자열형(`{ success: false, error: "…", code? }`)을 쓸 수 있다.
- **어댑터**: `buildErrorResponse(key, opts)` 는 표준 오류를 만들고, `withStandardErrors(handler)` 는 라우트(인증
  디스패치 라우트 등)의 문자열형 실패 응답을 표준 형태로 다시 쓰며, `readApiError(body)`(`core/error`)는
  클라이언트에서 두 형태를 모두 읽는다.
- **비밀번호 정책**은 register·signup·reset-password 에 적용된다. 72바이트 제한은 항상 적용되고, 정책이 없으면
  이전처럼 최소 8자다.
- **토큰만 있는 링크**: 이메일 토큰 저장소가 선택 메서드 `findEmailByToken(hashedToken, type)` 을 구현하면(기본
  Prisma·SQL 어댑터는 구현한다) reset-password·verify-email 이 `email` 없이 토큰만 받아도 처리한다.
- **가입 훅**은 두 번째 인자 `ctx`(`{ body, request }`)로 원본 요청 본문을 받는다.

### TOTP 2단계 인증 (0.30, 선택)

`createAuthHandlers` 에 `mfa: { enabled, issuer, encryptionKeys, repository: new PrismaMfaRepository(prisma), attemptStore }`
와 `urls.mfaChallenge` 를 주면 비밀번호 로그인과 OAuth 콜백에 TOTP(+ 1회용 복구 코드) 단계가 붙는다. MFA 를 켠 사용자는
코드 확인 전까지 access·refresh 토큰 대신 5분짜리 `mfa_pending` 토큰만 받는다. 디스패치 라우트에 `mfa/*` 6개
(`mfaVerify`·`mfaStatus`·`mfaSetup`·`mfaEnable`·`mfaDisable`·`mfaRecoveryCodes`)를 추가한다. `mfa` 가 없으면 꺼지고
응답은 0.29 와 같다. 인스턴스가 여럿이면 `attemptStore` 는 공유 캐시여야 한다. 설정 예시와 스키마는
[`CHANGELOG.md`](CHANGELOG.md) 0.30.0 항목, 설계는 [`docs/auth/2026-11-08-mfa-totp-design.md`](docs/auth/2026-11-08-mfa-totp-design.md) 를 본다.

## Module reference

0.7부터 모든 subpath는 프레임워크 의존성에 따라 티어로 분리됩니다
(0.8부터 `core` / `next` / `prisma` 3개 — `react` 티어는 `@withwiz/ui` 로 이동).
자세한 티어 모델·규칙·마이그레이션 매핑은 [`docs/FRAMEWORK_TIERS.md`](docs/FRAMEWORK_TIERS.md)
및 [`CHANGELOG.md`](CHANGELOG.md) 의 0.7.0 / 0.8.0 항목을 참조하세요.

### Composition root

| Subpath | Description |
|---|---|
| `/initialize` | 모든 티어 설정을 단일 객체로 조립하는 통합 진입점 |

### `core` — 프레임워크 독립 (pure TS)

`next/*` 밖의 모든 서브패스는 Next.js 없이 순수 Node.js ESM 에서 import 할 수 있다(`__tests__/build/pure-node-esm.test.ts` 가 확인한다).

| Subpath | Description |
|---|---|
| `/core/auth` | Full auth (JWT + password + OAuth + services + email + types) |
| `/core/auth/jwt` | JWT sign / verify |
| `/core/auth/password` | bcrypt helpers |
| `/core/auth/oauth` | OAuth utilities (Google / GitHub / Kakao / Microsoft / Meta) |
| `/core/auth/oauth/providers/{google,github,kakao,microsoft,meta}` | Individual OAuth providers |
| `/core/auth/services` | Login / token-refresh / oauth-callback services |
| `/core/auth/email` | Email token generation |
| `/core/auth/types` | Framework-independent auth types |
| `/core/cache` | Cache facade (get / set / delete / withCache) |
| `/core/cache/cache-factory` | Cache backend factory (Redis / in-memory / hybrid / noop) |
| `/core/cache/cache-invalidation` | Pattern-based cache invalidation |
| `/core/config` | Config registry |
| `/core/constants/{error-codes,messages,pagination,security}` | Shared constants |
| `/core/cors` | Framework-independent CORS config |
| `/core/error` | `AppError`, error codes, i18n messages, `extractErrorInfo` |
| `/core/geolocation` | GeoIP lookup, batch processor, provider factory |
| `/core/jobs` | Background jobs in a long-running server process: `runExclusive` (overlap guard, timeout, optional lock), `startJob` (timer with jitter and backoff), `installShutdown` / `onShutdown` (finish work before exit), `getJobsStatus` |
| `/core/logger/logger` | Winston-based structured logger |
| `/core/logger/env` | `resolveLoggerConfig` / `resolveLogLevel` — logger settings for `initializeLogger()` from `LOG_*` env (edge safe) |
| `/core/logger/log-sanitizer` | Mask emails, IPs, tokens and secrets before logging (`sanitizeLogData`, `maskEmail`, ...) |
| `/core/rate-limit/in-memory-rate-limit-store` | In-memory fixed-window rate limit store (single instance / fallback) |
| `/core/rate-limit/redis-rate-limiter` | `createRedisRateLimiter` — Redis fixed-window limiter (Lua `INCR` + `PEXPIRE`) that keeps limiting in memory while Redis is absent or failing, then retries Redis |
| `/core/security` | Non-public IP classification, string-based SSRF check (`isSSRFSafe`, `isInternalIP`), dangerous URL scheme check, block reason codes with ko/en/ja messages |
| `/core/security/json-ld` | `serializeJsonLd` — JSON for `<script type="application/ld+json">` with `<`, `>`, `&`, U+2028, U+2029 escaped (also exported from `/core/security`) |
| `/core/security/safe-fetch` | Server-side `fetch` that re-checks resolved IPs and every redirect hop (Node.js only, `node:dns`) |
| `/core/storage` | Cloudflare R2 / S3-compatible storage |
| `/core/storage/node-web-stream` | `nodeToWebStream` — Node `Readable` to a web `ReadableStream` that survives an aborted response |
| `/core/system` | Health check, system monitoring |
| `/core/types/{api,database,env,geoip,i18n,qr-code,user}` | Shared TypeScript types |
| `/core/utils` | `sanitizer`, `type-guards`, `format-number`, `ip-utils`, `timezone`, ... |
| `/core/validators` | Password strength validator |

### `next` — Next.js 의존

`next/*` 서브패스는 Next.js 관례대로 `next/server` 를 확장자 없이 import 하며, Next.js 앱(라우트 핸들러, middleware·proxy) 안에서 실행하는 용도다. `next` 패키지에는 `exports` 맵이 없어 순수 Node.js ESM 은 이 서브패스를 해석하지 못하므로, 독립 스크립트에서는 `core/*` 를 쓴다.

| Subpath | Description |
|---|---|
| `/next/middleware` | Auth · rate-limit · CORS · security · wrappers |
| `/next/middleware/in-memory-rate-limiter` | `createInMemoryRateLimiter` — an `IRateLimiter` for `setRateLimitAdapter` |
| `/next/middleware/redis-rate-limiter` | `createMiddlewareRateLimiter` — wraps a `createRedisRateLimiter` limiter as an `IRateLimiter` for `setRateLimitAdapter` |
| `/next/auth-handlers` | Route handlers (login / signup / register / refresh / oauth callback / me / reset / verify) |
| `/next/auth-types` | Handler types (`NextRequest` signatures) |
| `/next/error` | `error-handler` (NextResponse), `LocaleDetector`, `ErrorBoundary` |
| `/next/utils` | `api-helpers`, `cors`, `csv-export`, `error-processor` |

### `react` — `@withwiz/ui` 로 이동 (0.8)

React 티어(UI 컴포넌트, hooks, `error-display`, 브라우저 컨텍스트 utils)는 독립 패키지
[`@withwiz/ui`](https://github.com/greeun) 로 추출되었습니다.
import 경로 치환: `@withwiz/toolkit/react/*` → `@withwiz/ui/react/*`.

### `prisma` — Prisma 의존

| Subpath | Description |
|---|---|
| `/prisma/auth-adapter` | `UserRepository` / `OAuthAccountRepository` / `EmailTokenRepository` Prisma 구현체 |
| `/prisma/log` | `resolvePrismaLogConfig` / `prismaLogDefinitions` / `attachPrismaLogging` — Prisma 로그 이벤트를 toolkit logger(또는 주입한 logger)로 보내고, 느린 쿼리 경고와 파일 기록을 `PRISMA_LOG_*` env로 설정 (Node.js 전용) |
| `/prisma/probe` | `probeDatabase` / `listMigrationDirs` — 부팅 시 DB 1회 점검(왕복 시간·서버 버전·미적용 마이그레이션)과 시작 배너용 `pingLine` / `serverLine` / `migrationsLine(probe, { locale })`(기본 `en`, `ko`) (Node.js 전용) |

시작 배너와 함께 쓰기 (`/prisma/probe` + `/core/utils/startup-banner`):

```ts
import { printStartupBanner } from '@withwiz/toolkit/core/utils/startup-banner';
import { listMigrationDirs, probeDatabase, pingLine, serverLine, migrationsLine } from '@withwiz/toolkit/prisma/probe';

const probe = await probeDatabase(prisma, await listMigrationDirs()); // 실패해도 던지지 않는다
printStartupBanner({ title: '🚀 My Service', sections: [
  { emoji: '🗄️', title: 'Database', lines: [
    ['Ping', pingLine(probe)], ['Server', serverLine(probe)], ['Migrations', migrationsLine(probe, { locale: 'en' })], // locale: 'en' (default) | 'ko'
  ]},
]});
```

## Requirements

- Node.js >= 18
- TypeScript >= 5

### Optional peers

`next` / `react` / `react-dom` 은 `optional` peer dependency입니다.
사용하는 티어가 요구하는 peer만 설치하세요:

- `core` 티어만 쓰는 백엔드 / CLI: peer 불필요
- `next` 티어: Next.js >= 15, 그리고 React >= 18 / React-DOM >= 18 (`next/error/ErrorBoundary` 가 React 컴포넌트)
- `prisma` 티어: Prisma 호환 클라이언트 (덕 타이핑)
- Prisma 어댑터의 `EmailTokenRepository` 등 일부 모듈: `date-fns >= 3` (optional)
- 이메일 전송: `nodemailer >= 6` (optional)

## Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Run tests
npm test

# Watch mode
npm run test:watch

# Coverage
npm run test:coverage
```

## License

MIT © [withwiz](https://github.com/greeun)
