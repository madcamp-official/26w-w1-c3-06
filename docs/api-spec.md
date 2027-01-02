# 백엔드 API 명세

이 문서는 `backend/`에 구현된 HTTP API 계약과 동작 규칙을 정리합니다. 프론트엔드 연동 시 공유 요청 및 응답 타입과 Zod 스키마는 [`backend/src/contracts.ts`](../backend/src/contracts.ts)를 기준 정의로 참고하세요.

## 공통 규칙

### 기본 경로와 형식

- 모든 API 경로는 `/api` 접두사를 사용합니다.
- 영상 및 사진 업로드(`multipart/form-data`)와 미디어 스트리밍(바이너리)을 제외한 모든 요청과 응답 본문은 UTF-8 JSON(`application/json`)입니다.
- JSON 요청 본문 크기는 최대 16 KiB(`16384` bytes)이며 초과 시 `413 PAYLOAD_TOO_LARGE`를 반환합니다. 멀티파트 업로드 제한(영상 10 MiB, 공유 사진 5 MiB, 썸네일 1 MiB)과는 별개로 적용됩니다.
- 모든 UUID 필드는 RFC 4122/9562 형식(`crypto.randomUUID()` 또는 PostgreSQL `gen_random_uuid()` 생성 값)이어야 합니다.
- 문자열 길이 제한은 PostgreSQL `char_length`와 동일하게 유니코드 코드 포인트 수를 기준으로 검증합니다(`name` 1~16, `line` 1~200, `emotions[]` 1~40, `consentVersion` 1~32, `comment` 0~35).
- 모든 시각 필드는 UTC 오프셋을 포함한 ISO 8601 문자열(예: `"2026-04-16T06:30:00.000Z"`)로 직렬화됩니다.

### 에러 응답 형식

모든 4xx, 5xx 에러 응답은 아래 JSON 구조를 따릅니다.

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "line: Must contain at least 1 character(s)"
  }
}
```

| HTTP 상태 | `error.code` | 발생 조건 |
|---|---|---|
| `400` | `VALIDATION_ERROR` | 경로, 쿼리, JSON 본문, 멀티파트 필드 검증 실패 또는 빈 파일 업로드 |
| `401` | `UNAUTHORIZED` | `Authorization` 헤더 누락, 형식 오류, 등록되지 않은 기기 토큰 |
| `403` | `FORBIDDEN` | 서명된 미디어 URL의 서명 불일치 또는 만료 |
| `404` | `NOT_FOUND` | 존재하지 않는 경로 또는 리소스, 타 기기 소유 리소스 접근 |
| `409` | `CONFLICT` | 동일 `gameId`에 다른 파라미터 재전송, 이미 사용된 `playerId`, 영상이 있는 라운드에 `/missing` 호출, 게임당 공유 사진 20장 상한 초과 |
| `413` | `PAYLOAD_TOO_LARGE` | JSON 본문 16 KiB 초과, 영상 10 MiB 초과, 공유 사진 5 MiB 초과, 또는 썸네일 1 MiB 초과 |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | 허용되지 않은 `Content-Type`, MIME 타입, 또는 파일 매직 바이트 불일치 |
| `416` | `RANGE_NOT_SATISFIABLE` | 파일 크기를 벗어난 `Range` 헤더 요청 |
| `429` | `RATE_LIMITED` | IP 또는 기기별 요청 빈도 제한 초과 (`Retry-After` 초 단위 헤더 포함) |
| `429` | `QUOTA_EXCEEDED` | 일일 채점 한도(`DAILY_SCORING_LIMIT`) 초과 |
| `500` | `INTERNAL_ERROR` | 처리되지 않은 서버 내부 오류 |
| `503` | `SERVICE_UNAVAILABLE` | 헬스 체크 시 PostgreSQL 연결 실패 |

스키마 검증 실패(`400 VALIDATION_ERROR`)의 `error.message`는 최대 5개 항목과 최대 500자(유니코드 코드 포인트 기준)로 제한합니다. 5개를 초과하면 남은 항목 수를 덧붙이고, 500자를 초과하면 끝을 `...`으로 잘라냅니다.

### 인증과 타 기기 리소스 격리

- 인증이 필요한 엔드포인트는 `Authorization: Bearer <token>` 헤더를 요구합니다. `Bearer` 접두사는 대소문자를 구분하지 않습니다.
- 서버는 수신한 토큰의 SHA-256 해시를 계산해 `devices.token_hash`와 대조합니다.
- 다른 기기가 소유한 `gameId`, `playerId`, `performanceId`에 접근하면 리소스 존재 여부를 노출하지 않기 위해 `403` 대신 `404 NOT_FOUND`를 반환합니다. 단, `POST /api/games`에서 이미 다른 기기가 사용 중인 `id`를 보내면 `409 CONFLICT`를 반환합니다.

### 요청 빈도 제한 (Rate Limit)

메모리 내 고정 15분 윈도우 버킷을 적용합니다. 한도를 초과하면 `429 RATE_LIMITED`와 함께 남은 대기 시간(초)을 `Retry-After` 헤더로 반환합니다. IP 식별은 기본적으로 Fastify의 `request.ip`(`TRUST_PROXY` 설정 반영)를 사용합니다. `TRUST_CF_CONNECTING_IP=true`일 때는 단일 `CF-Connecting-IP` 헤더가 유효한 IPv4 또는 IPv6 주소인 경우 그 값을 사용하고, 헤더가 없거나 비어 있거나 복수 값이거나 IP 형식이 아니면 `request.ip`로 폴백합니다. `TRUST_CF_CONNECTING_IP=false`(기본값)에서는 `CF-Connecting-IP` 헤더를 무시합니다.

| 범위 키 | 대상 엔드포인트 | 제한 (15분당) |
|---|---|---|
| `devices:ip` | `POST /api/devices` | IP당 200회 |
| `games:ip` | `POST /api/games` | IP당 300회 |
| `games:device` | `POST /api/games` | 기기당 30회 |
| `uploads:ip` | `PUT .../rounds/:round`, `PUT .../rounds/:round/missing` | IP당 4000회 |
| `uploads:device` | `PUT .../rounds/:round`, `PUT .../rounds/:round/missing` | 기기당 120회 |
| `rescore:ip` | `POST /api/games/:gameId/rescore` | IP당 300회 |
| `rescore:device` | `POST /api/games/:gameId/rescore` | 기기당 30회 |
| `shares:ip` | `POST /api/games/:gameId/share` | IP당 600회 |
| `shares:device` | `POST /api/games/:gameId/share` | 기기당 60회 |
| `photos:ip` | `POST /api/games/:gameId/photos` | IP당 2000회 |
| `photos:device` | `POST /api/games/:gameId/photos` | 기기당 120회 |

상태 폴링에 쓰는 `GET /api/games/:gameId`는 빈도 제한에서 제외됩니다. `GET /api/health`, `GET /api/leaderboard`, 서명 URL 발급, 서명 미디어 스트리밍, 공유 조회(`GET /api/shared/...`), `DELETE /api/games/:gameId`도 빈도 제한을 적용하지 않습니다.

### 일일 채점 한도 (Daily Quota)

- `DAILY_SCORING_LIMIT` 환경변수(기본값 `500`)로 UTC 날짜(`(now() AT TIME ZONE 'UTC')::date`) 기준 서버 전체 채점 횟수를 제한합니다.
- 영상 업로드(`PUT .../rounds/:round`)는 멀티파트 본문을 읽기 전에 현재 사용량을 먼저 확인합니다. 한도에 도달했으면 영상 바이트를 읽지 않고 즉시 `429 QUOTA_EXCEEDED`를 반환합니다.
- 실제 예약은 DB 트랜잭션 안에서 `daily_scoring_usage` 테이블을 원자적으로 증가시켜 처리합니다.
- `PUT .../rounds/:round/missing`은 채점을 실행하지 않으므로 한도를 차감하지 않습니다.
- `DELETE /api/games/:gameId`로 게임을 삭제해도 당일 사용한 할당량은 복구되지 않습니다.

### 채점 점수 계산

- `SCORER` 환경변수로 채점기(`"mock"` 기본값 또는 `"gemini"`)를 선택합니다. `SCORER=gemini`일 때만 `GEMINI_API_KEY`가 필수이며, `GEMINI_MODEL`(기본값 `gemini-4-hydrogen`)과 `promptVersion="gemini-v2"`를 사용합니다.
- `GEMINI_SAMPLES` 환경변수(`"1"` 기본값 또는 `"3"`)로 연기 1건당 Gemini 동시 채점 샘플 수를 설정할 수 있습니다. `GEMINI_SAMPLES=3`이면 동일 영상을 최대 3회 동시에 채점하고, 점수를 평균 내지 않고 총점 기준 중앙값(일부만 성공해 2건이 수신된 경우 낮은 쪽 중앙값, 1건만 성공한 경우 해당 결과)의 점수와 한줄평을 통째로 채택합니다. 시도 제한 시간 만료 전(기본 27초 시점)까지 수신된 성공 결과가 있으면 남은 요청을 중단하고 해당 결과를 우선 사용합니다.
- 채점기가 반환하는 원점수 `face`, `voice`, `acting`은 `0` 이상 `10` 이하의 유한한 실수여야 합니다.
- 각 항목은 가중치를 먼저 곱한 뒤 반올림(`Math.round(raw * weight)`)합니다. `faceScore = Math.round(face * 5)`(0~50), `voiceScore = Math.round(voice * 3)`(0~30), `actingScore = Math.round(acting * 2)`(0~20)이며 합계 `score`는 세 점수의 합(0~100)입니다.
- 한줄평(`comment`)은 앞뒤 공백을 제거한 뒤 최대 35개의 유니코드 코드 포인트로 자릅니다.
- `SCORER=gemini`는 시도당 30초 제한 시간을 적용하며, HTTP `429`와 `5xx`, 형식 오류·빈 응답·스키마 불일치 JSON 응답, 그리고 `MAX_TOKENS`/`MALFORMED_RESPONSE`/`OTHER`/`RECITATION` 종료 사유는 약 1초 대기 후 1회 재시도합니다. 반면 `400`/`401`/`403` 및 안전 차단(`SAFETY`, `PROHIBITED_CONTENT`, `BLOCKLIST`, `SPII`, `promptFeedback.blockReason`), 후보 없음, 비정상 API 봉투 응답은 재시도하지 않고 `failed` 처리합니다.

### 로그 마스킹 정책

Fastify Pino 로거는 `req.headers.authorization`, `req.headers.referer`, `req.headers["x-goog-api-key"]`, `*.apiKey`, `*.geminiApiKey`, `*.token`, `*.sig`, `*.signature`, `token`, `sig` 경로를 `[REDACTED]`로 치환합니다. 요청 직렬화기(serializer)도 URL 쿼리의 `sig=<value>`를 `sig=[REDACTED]`로 치환하고 `/api/shared/games/<token>`, `/api/shared/photos/<token>`, `/game/<token>`, `/photo/<token>` 경로의 토큰 세그먼트를 `[REDACTED]`로 가린 뒤 기록합니다. `deploy/Caddyfile`의 접근 로그 역시 `request>uri`와 `request>headers>Referer`에서 쿼리 문자열을 제거하고 같은 경로의 토큰을 `[REDACTED]`로 가립니다.

## 엔드포인트 요약

| Method | Path | 인증 | 설명 |
|---|---|---|---|
| `GET` | `/api/health` | 없음 | 서버 및 PostgreSQL 상태 확인 |
| `POST` | `/api/devices` | 없음 | 익명 기기 등록 및 Bearer 토큰 발급 |
| `POST` | `/api/games` | Bearer | 게임 및 배우 2~4명 생성 (멱등) |
| `PUT` | `/api/games/:gameId/players/:playerId/rounds/:round` | Bearer | 라운드 영상(필수) 및 썸네일(선택) 업로드 후 비동기 채점 등록 |
| `PUT` | `/api/games/:gameId/players/:playerId/rounds/:round/missing` | Bearer | 녹화 실패 라운드를 0점 완료 처리 |
| `GET` | `/api/games/:gameId` | Bearer | 게임 상세 및 채점 상태 폴링 조회 |
| `POST` | `/api/games/:gameId/rescore` | Bearer | `failed` 상태 연기 기록 일괄 재채점 요청 |
| `GET` | `/api/performances/:performanceId/video` | Bearer | 영상 스트리밍용 10분 서명 URL 발급 |
| `GET` | `/api/performances/:performanceId/thumbnail` | Bearer | 썸네일 조회용 10분 서명 URL 발급 |
| `GET` | `/api/media/performances/:performanceId/video` | HMAC 서명 | 서명된 영상 스트리밍 (`Range` 지원) |
| `GET` | `/api/media/performances/:performanceId/thumbnail` | HMAC 서명 | 서명된 썸네일 바이너리 조회 (`Range` 지원) |
| `GET` | `/api/leaderboard` | `scope`별 상이 | 이 기기(`device`) 또는 전체(`all`) 리더보드 조회 |
| `POST` | `/api/games/:gameId/share` | Bearer | 게임 공유 링크 토큰 발급 (멱등) |
| `GET` | `/api/shared/games/:token` | 없음 | 공유 토큰으로 게임 상세 및 공유 영상 경로 조회 |
| `GET` | `/api/shared/games/:token/performances/:performanceId/video` | 없음 | 공유 토큰에 속한 연기 영상 스트리밍 (`Range` 지원) |
| `POST` | `/api/games/:gameId/photos` | Bearer | 공유 사진과 선택 MP4 업로드 및 토큰 발급 (사진 SHA-256 중복 제거) |
| `GET` | `/api/shared/photos/:token` | 없음 | 공유 토큰으로 GIF 또는 JPEG 사진 조회 |
| `GET`, `HEAD` | `/api/shared/photos/:token/video` | 없음 | 공유 영상 스트리밍 또는 첨부 여부 확인 |
| `DELETE` | `/api/games/:gameId` | Bearer | 게임 기록과 저장된 미디어 파일 영구 삭제 |

## 엔드포인트 상세

### `GET /api/health`

서버 프로세스와 PostgreSQL 연결(`SELECT 1`)을 확인합니다.

- 인증: 없음
- 상태 코드: `200 OK`, `503 Service Unavailable`

응답 예시 (`200 OK`):

```json
{
  "status": "ok",
  "db": "ok"
}
```

### `POST /api/devices`

새 익명 기기를 생성하고 32바이트 무작위 base64url 토큰을 1회 반환합니다. 서버는 원문 토큰을 저장하지 않으므로 클라이언트가 보관해야 합니다.

- 인증: 없음
- 요청 본문: 없음
- 상태 코드: `201 Created`, `429 Too Many Requests` (`RATE_LIMITED`)

응답 예시 (`201 Created`):

```json
{
  "token": "k9p3QxR7mN2vL8wZ1cB4fH6jT0yU5dA9eS3gK1mP8qW"
}
```

### `POST /api/games`

게임 1판과 참가 배우 2~4명을 생성합니다. 클라이언트가 생성한 `id`와 `players[].id`를 그대로 저장해 네트워크 재시도 시 멱등성을 보장합니다.

- 인증: `Authorization: Bearer <token>`
- 상태 코드: `201 Created`, `200 OK` (동일 기기의 동일 파라미터 재전송), `400 Bad Request`, `401 Unauthorized`, `409 Conflict`, `413 Payload Too Large`, `429 Too Many Requests`

요청 본문 필드(문자열 길이는 유니코드 코드 포인트 기준):

- `id`: 게임 RFC 4122/9562 UUID
- `line`: 트림 후 1~200자 문자열
- `emotions`: 서로 다른 감정 문자열 정확히 4개 (각 트림 후 1~40자)
- `players`: 2~4명의 배우 배열. 각 원소는 `{ "id": "<RFC 4122/9562 uuid>", "name": "<트림 후 1~16자>" }`. `players[].id`는 서로 달라야 하며 `name`은 중복을 허용합니다. 배열 인덱스가 `position`(0~3)이 됩니다.
- `consentVersion`: 트림 후 1~32자 약관 버전 문자열

요청 예시:

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "line": "지금 나한테 거짓말하는 거야?",
  "emotions": ["분노", "수줍음", "공포", "기쁨"],
  "players": [
    { "id": "11111111-1111-4111-8111-111111111111", "name": "수빈" },
    { "id": "22222222-2222-4222-8222-222222222222", "name": "정우" },
    { "id": "33333333-3333-4333-8333-333333333333", "name": "민수" }
  ],
  "consentVersion": "v1"
}
```

응답 예시 (`201 Created` 또는 멱등 재시도 `200 OK`):

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "playing",
  "line": "지금 나한테 거짓말하는 거야?",
  "emotions": ["분노", "수줍음", "공포", "기쁨"],
  "scorer": "mock",
  "consentVersion": "v1",
  "consentedAt": "2026-04-16T06:20:00.000Z",
  "createdAt": "2026-04-16T06:20:00.000Z",
  "completedAt": null,
  "players": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "position": 0,
      "name": "수빈",
      "totalScore": null,
      "finalRank": null
    },
    {
      "id": "22222222-2222-4222-8222-222222222222",
      "position": 1,
      "name": "정우",
      "totalScore": null,
      "finalRank": null
    },
    {
      "id": "33333333-3333-4333-8333-333333333333",
      "position": 2,
      "name": "민수",
      "totalScore": null,
      "finalRank": null
    }
  ]
}
```

충돌 규칙 (`409 CONFLICT`):

- 동일 `id`가 이미 존재하지만 다른 기기 소유인 경우
- 동일 `id`가 같은 기기 소유이지만 `line`, `emotions`, `consentVersion`, 또는 `players`의 ID, 이름, 순서 중 하나라도 다른 경우
- `players[].id`가 다른 게임에서 이미 사용 중인 경우

### `PUT /api/games/:gameId/players/:playerId/rounds/:round`

특정 배우의 라운드 영상과 선택적 썸네일을 업로드하고 비동기 채점 큐에 등록합니다.

- 인증: `Authorization: Bearer <token>`
- 요청 형식: `multipart/form-data`
- 경로 파라미터:
  - `gameId`: UUID
  - `playerId`: UUID
  - `round`: 정수 `1`~`4`
- 멀티파트 파일 필드 (최대 파일 2개, 일반 필드 10개):
  - `video` (필수): 최대 10 MiB (`10485760` bytes). 선언 MIME 타입과 파일 앞 64바이트 매직 바이트가 모두 일치해야 합니다.
    - `video/webm`: EBML 헤더(`1A 45 DF A3`)와 앞 64바이트 내 `webm` 시그니처
    - `video/mp4`: 오프셋 4..8에 `ftyp` 박스 시그니처
  - `thumbnail` (선택): 최대 1 MiB (`1048576` bytes). 선언 MIME 타입과 매직 바이트가 일치해야 합니다.
    - `image/jpeg`: `FF D8 FF`
    - `image/webp`: `RIFF....WEBP`
- 파일 저장 및 임시 파일 정리:
  - 멀티파트 파일은 전체 본문을 메모리에 적재하지 않고 `<MEDIA_DIR>/.tmp/<uuid>.part`로 스트리밍 저장합니다.
  - 앞 64바이트로 매직 바이트를 검증한 뒤 DB 트랜잭션 안에서 `<MEDIA_DIR>/games/<gameId>/...`로 원자적으로 이동(`rename`)합니다.
  - 검증 실패, 용량 초과, 또는 업로드 중 연결 끊김이 발생하면 임시 파일을 즉시 삭제합니다.
  - 서버 시작 시 `app.listen()` 이전에 `<MEDIA_DIR>/.tmp` 안의 잔여 임시 파일을 정리합니다. 같은 시점에 `<MEDIA_DIR>/games/<UUID>` 중 `games` 테이블에 없는 고아 디렉터리도 삭제하며, DB에 존재하는 게임 디렉터리와 UUID 형식이 아닌 항목은 유지합니다.
- 상태 코드:
  - `202 Accepted`: 새 연기 레코드 생성 및 채점 큐 등록 완료
  - `200 OK`: 해당 `(playerId, round)` 레코드가 이미 존재할 때 기존 레코드 반환 (멱등)
  - `400 Bad Request`: 잘못된 경로 파라미터, `video` 누락, 중복 파일 파트, 허용되지 않은 파일 필드명, 빈 파일
  - `401 Unauthorized`: 인증 실패
  - `404 Not Found`: 게임 또는 배우를 찾을 수 없거나 타 기기 소유
  - `413 Payload Too Large`: 영상 10 MiB 초과 또는 썸네일 1 MiB 초과
  - `415 Unsupported Media Type`: `multipart/form-data` 아님, 미지원 MIME, 또는 매직 바이트 불일치
  - `429 Too Many Requests`: `RATE_LIMITED` 또는 `QUOTA_EXCEEDED` (일일 한도 초과 시 업로드 본문을 읽기 전에 거절)

응답 예시 (`202 Accepted`):

```json
{
  "id": "a7b8c9d0-1111-4222-8333-444444444444",
  "playerId": "11111111-1111-4111-8111-111111111111",
  "roundNo": 1,
  "status": "pending",
  "faceScore": null,
  "voiceScore": null,
  "actingScore": null,
  "score": null,
  "comment": null,
  "hasVideo": true,
  "hasThumbnail": true,
  "model": null,
  "promptVersion": null,
  "scoringDurationMs": null,
  "createdAt": "2026-04-16T06:21:05.000Z",
  "scoredAt": null
}
```

### `PUT /api/games/:gameId/players/:playerId/rounds/:round/missing`

브라우저 녹화 실패로 영상 파일이 없는 라운드를 0점 완료 상태로 기록합니다. 해당 기록으로 게임의 모든 연기(`playerCount * 4`)가 `scored` 상태가 되면 같은 트랜잭션 안에서 게임 최종 순위와 `completed` 상태를 확정합니다.

- 인증: `Authorization: Bearer <token>`
- 경로 파라미터: `gameId` (UUID), `playerId` (UUID), `round` (`1`~`4`)
- 요청 본문: 없음
- 고정 저장 값: `status = "scored"`, `faceScore = 0`, `voiceScore = 0`, `actingScore = 0`, `score = 0`, `comment = "이 장면의 점수를 계산하지 못했어요."`, `hasVideo = false`, `hasThumbnail = false`, `scoringDurationMs = 0`
- 상태 코드:
  - `200 OK`: 누락 기록 생성 완료 또는 이미 영상 없는 기록이 존재할 때 기존 레코드 반환 (멱등)
  - `400 Bad Request`, `401 Unauthorized`, `404 Not Found`, `429 Too Many Requests` (`RATE_LIMITED`)
  - `409 Conflict`: 해당 라운드에 영상이 업로드된 연기 레코드가 이미 존재함

응답 예시 (`200 OK`):

```json
{
  "id": "b8c9d0e1-2222-4333-8444-555555555555",
  "playerId": "22222222-2222-4222-8222-222222222222",
  "roundNo": 2,
  "status": "scored",
  "faceScore": 0,
  "voiceScore": 0,
  "actingScore": 0,
  "score": 0,
  "comment": "이 장면의 점수를 계산하지 못했어요.",
  "hasVideo": false,
  "hasThumbnail": false,
  "model": null,
  "promptVersion": null,
  "scoringDurationMs": 0,
  "createdAt": "2026-04-16T06:22:10.000Z",
  "scoredAt": "2026-04-16T06:22:10.000Z"
}
```

### `GET /api/games/:gameId`

게임 메타데이터, 참가 배우 목록(`position ASC`), 각 배우의 연기 기록(`roundNo ASC`)을 반환합니다. 프론트엔드 채점 대기 폴링에 사용하며 요청 빈도 제한에서 제외됩니다.

- 인증: `Authorization: Bearer <token>`
- 경로 파라미터: `gameId` (UUID)
- 상태 코드: `200 OK`, `400 Bad Request`, `401 Unauthorized`, `404 Not Found`

응답 예시 (`200 OK`):

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "playing",
  "line": "지금 나한테 거짓말하는 거야?",
  "emotions": ["분노", "수줍음", "공포", "기쁨"],
  "scorer": "mock",
  "consentVersion": "v1",
  "consentedAt": "2026-04-16T06:20:00.000Z",
  "createdAt": "2026-04-16T06:20:00.000Z",
  "completedAt": null,
  "players": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "position": 0,
      "name": "수빈",
      "totalScore": null,
      "finalRank": null,
      "performances": [
        {
          "id": "a7b8c9d0-1111-4222-8333-444444444444",
          "playerId": "11111111-1111-4111-8111-111111111111",
          "roundNo": 1,
          "status": "scored",
          "faceScore": 45,
          "voiceScore": 24,
          "actingScore": 18,
          "score": 87,
          "comment": "눈빛과 억양에서 감정이 진하게 전해졌어요.",
          "hasVideo": true,
          "hasThumbnail": true,
          "model": "mock-v1",
          "promptVersion": "v1",
          "scoringDurationMs": 2840,
          "createdAt": "2026-04-16T06:21:05.000Z",
          "scoredAt": "2026-04-16T06:21:08.000Z"
        },
        {
          "id": "c9d0e1f2-3333-4444-8555-666666666666",
          "playerId": "11111111-1111-4111-8111-111111111111",
          "roundNo": 2,
          "status": "scoring",
          "faceScore": null,
          "voiceScore": null,
          "actingScore": null,
          "score": null,
          "comment": null,
          "hasVideo": true,
          "hasThumbnail": false,
          "model": null,
          "promptVersion": null,
          "scoringDurationMs": null,
          "createdAt": "2026-04-16T06:22:01.000Z",
          "scoredAt": null
        }
      ]
    },
    {
      "id": "22222222-2222-4222-8222-222222222222",
      "position": 1,
      "name": "정우",
      "totalScore": null,
      "finalRank": null,
      "performances": []
    },
    {
      "id": "33333333-3333-4333-8333-333333333333",
      "position": 2,
      "name": "민수",
      "totalScore": null,
      "finalRank": null,
      "performances": []
    }
  ]
}
```

### `POST /api/games/:gameId/rescore`

게임 내에서 영상이 저장되어 있고 상태가 `failed`인 모든 연기 기록을 `pending`으로 되돌려 비동기 채점 큐에 다시 등록합니다. 일일 채점 할당량은 재시도 대상 개수만큼 한 번에 예약합니다.

- 인증: `Authorization: Bearer <token>`
- 경로 파라미터: `gameId` (UUID)
- 요청 본문: 없음
- 상태 코드:
  - `202 Accepted`: 1건 이상 재채점 큐에 등록됨
  - `200 OK`: 재채점할 `failed` 연기 기록이 없음 (`queuedCount: 0`)
  - `400 Bad Request`, `401 Unauthorized`, `404 Not Found`
  - `429 Too Many Requests`: `RATE_LIMITED` 또는 `QUOTA_EXCEEDED`

응답 예시 (`202 Accepted`):

```json
{
  "queuedCount": 2,
  "performanceIds": [
    "d0e1f2a3-4444-4555-8666-777777777777",
    "e1f2a3b4-5555-4666-8777-888888888888"
  ]
}
```

응답 예시 (`200 OK`, 실패 건 없음):

```json
{
  "queuedCount": 0,
  "performanceIds": []
}
```

### `GET /api/performances/:performanceId/video` 및 `GET /api/performances/:performanceId/thumbnail`

소유 기기가 인증 헤더로 요청하면 HTML `<video>`와 `<img>` 태그에서 직접 사용할 수 있는 10분(600초) 유효기간의 서명된 미디어 URL을 발급합니다.

- 인증: `Authorization: Bearer <token>`
- 경로 파라미터: `performanceId` (UUID)
- 상태 코드: `200 OK`, `400 Bad Request`, `401 Unauthorized`, `404 Not Found` (타 기기 소유 또는 해당 미디어 없음)

영상 서명 URL 응답 예시 (`200 OK`):

```json
{
  "url": "/api/media/performances/a7b8c9d0-1111-4222-8333-444444444444/video?exp=1776321060&sig=k2xR9mP4vL1nQ8wZ3cB6fH0jT5yU7dA2eS4gK8mN1qW",
  "expiresAt": "2026-04-16T06:31:00.000Z"
}
```

썸네일 서명 URL 응답 예시 (`200 OK`):

```json
{
  "url": "/api/media/performances/a7b8c9d0-1111-4222-8333-444444444444/thumbnail?exp=1776321060&sig=m4zT1pR6xN3qS0yB5eD8hJ2lV7aW9fC4gU6iM0oP3sY",
  "expiresAt": "2026-04-16T06:31:00.000Z"
}
```

### `GET /api/media/performances/:performanceId/video` 및 `GET /api/media/performances/:performanceId/thumbnail`

발급된 HMAC-SHA256 서명을 검증한 뒤 영상 또는 썸네일 바이트 스트림을 반환합니다. `<video>` 태그의 탐색(seeking)을 위해 HTTP `Range` 요청을 지원합니다.

- 인증: Bearer 헤더 불필요. 쿼리 파라미터 `exp`(만료 Unix 초)와 `sig`(HMAC-SHA256 base64url)로 검증합니다. 서명은 `<kind>:<performanceId>:<exp>`에 바인딩되므로 영상 서명으로 썸네일을 조회하거나 다른 `performanceId`에 재사용할 수 없습니다.
- 요청 헤더 (선택): `Range: bytes=<start>-<end>`, `Range: bytes=<start>-`, `Range: bytes=-<suffix>`
- 공통 응답 헤더:
  - `Cache-Control: private`
  - `X-Content-Type-Options: nosniff`
  - `Accept-Ranges: bytes`
- 상태 코드:
  - `200 OK`: `Range` 헤더가 없을 때 전체 파일 스트리밍 (`Content-Type`, `Content-Length` 포함)
  - `206 Partial Content`: 유효한 `Range` 요청 (`Content-Type`, `Content-Range: bytes <start>-<end>/<total>`, `Content-Length` 포함)
  - `400 Bad Request`: 잘못된 `performanceId` UUID
  - `403 Forbidden`: 서명 누락, 서명 불일치, 또는 만료 (`FORBIDDEN`)
  - `404 Not Found`: 레코드 또는 디스크 파일이 없음
  - `416 Range Not Satisfiable`: 유효하지 않거나 범위를 벗어난 `Range` 헤더 (`Content-Range: bytes */<total>` 및 `RANGE_NOT_SATISFIABLE` JSON 본문 반환)

부분 응답 헤더 예시 (`206 Partial Content`):

```http
HTTP/1.1 206 Partial Content
Cache-Control: private
X-Content-Type-Options: nosniff
Accept-Ranges: bytes
Content-Type: video/webm
Content-Range: bytes 0-65535/524288
Content-Length: 65536
```

### `GET /api/leaderboard`

완료된 게임(`status = 'completed'`)의 배우별 종합 점수 순위를 반환합니다.

- 쿼리 파라미터:
  - `scope` (필수): `"device"` 또는 `"all"`
  - `limit` (선택): 정수 `1`~`100`, 기본값 `50`
- 인증:
  - `scope=device`: `Authorization: Bearer <token>` 필수
  - `scope=all`: 인증 불필요
- 순위 및 정렬 규칙:
  - `rank`는 PostgreSQL `RANK() OVER (ORDER BY p.total_score DESC)`로 계산해 동점 시 `1, 1, 3` 방식의 공동 순위를 부여합니다.
  - 행 정렬 순서는 `total_score DESC`, `completed_at ASC`, `position ASC`, `player_id ASC`입니다.
- `PUBLIC_LEADERBOARD_INCLUDE_MOCK` 동작:
  - 기본값(`false`)에서는 `scope=all` 조회 시 `games.scorer <> 'mock'` 조건을 적용해 mock 채점 게임을 제외합니다.
  - `true`로 설정하면 `scope=all`에도 mock 채점 게임이 포함됩니다.
  - `scope=device`는 환경변수와 무관하게 해당 기기가 완료한 게임을 모두 반환합니다.
- 상태 코드: `200 OK`, `400 Bad Request`, `401 Unauthorized` (`scope=device` 인증 실패)

`scope=device` 응답 예시 (`200 OK`):

```json
{
  "scope": "device",
  "items": [
    {
      "rank": 1,
      "gameId": "550e8400-e29b-41d4-a716-446655440000",
      "playerId": "11111111-1111-4111-8111-111111111111",
      "name": "수빈",
      "totalScore": 356,
      "line": "지금 나한테 거짓말하는 거야?",
      "completedAt": "2026-04-16T06:25:12.000Z",
      "bestPerformanceId": "a7b8c9d0-1111-4222-8333-444444444444",
      "bestEmotion": "분노"
    },
    {
      "rank": 1,
      "gameId": "550e8400-e29b-41d4-a716-446655440000",
      "playerId": "22222222-2222-4222-8222-222222222222",
      "name": "정우",
      "totalScore": 356,
      "line": "지금 나한테 거짓말하는 거야?",
      "completedAt": "2026-04-16T06:25:12.000Z",
      "bestPerformanceId": "f2a3b4c5-6666-4777-8888-999999999999",
      "bestEmotion": "기쁨"
    },
    {
      "rank": 3,
      "gameId": "550e8400-e29b-41d4-a716-446655440000",
      "playerId": "33333333-3333-4333-8333-333333333333",
      "name": "민수",
      "totalScore": 318,
      "line": "지금 나한테 거짓말하는 거야?",
      "completedAt": "2026-04-16T06:25:12.000Z",
      "bestPerformanceId": "03b4c5d6-7777-4888-8999-aaaaaaaaaaaa",
      "bestEmotion": "공포"
    }
  ]
}
```

`scope=all` 응답 예시 (`200 OK`, 5개 공개 필드만 엄격 반환):

```json
{
  "scope": "all",
  "items": [
    {
      "rank": 1,
      "name": "수빈",
      "totalScore": 356,
      "line": "지금 나한테 거짓말하는 거야?",
      "completedAt": "2026-04-16T06:25:12.000Z"
    },
    {
      "rank": 1,
      "name": "정우",
      "totalScore": 356,
      "line": "지금 나한테 거짓말하는 거야?",
      "completedAt": "2026-04-16T06:25:12.000Z"
    },
    {
      "rank": 3,
      "name": "민수",
      "totalScore": 318,
      "line": "지금 나한테 거짓말하는 거야?",
      "completedAt": "2026-04-16T06:25:12.000Z"
    }
  ]
}
```

`scope=all` 항목은 `rank`, `name`, `totalScore`, `line`, `completedAt` 5개 키만 포함하며 `gameId`, `playerId`, `bestPerformanceId`, `bestEmotion` 및 기기 식별 정보는 절대 포함하지 않습니다.

### `POST /api/games/:gameId/share`

게임을 외부 공유 가능 상태로 등록하고 32바이트 무작위 base64url(43자) 공유 토큰을 반환합니다. 같은 게임에 다시 요청하거나 동시에 여러 번 요청해도 같은 토큰을 반환합니다.

- 인증: `Authorization: Bearer <token>`
- 경로 파라미터: `gameId` (UUID)
- 요청 본문: 없음
- 상태 코드:
  - `201 Created`: 해당 게임의 공유 토큰을 처음 생성함
  - `200 OK`: 이미 발급된 공유 토큰을 그대로 반환함
  - `400 Bad Request`: 잘못된 `gameId` UUID
  - `401 Unauthorized`: 인증 실패
  - `404 Not Found`: 게임이 없거나 타 기기 소유
  - `429 Too Many Requests`: `RATE_LIMITED` (`shares:ip`, `shares:device`)

응답 예시 (`201 Created` 또는 `200 OK`):

```json
{
  "token": "k9p3QxR7mN2vL8wZ1cB4fH6jT0yU5dA9eS3gK1mP8qW"
}
```

### `GET /api/shared/games/:token`

공유 토큰으로 게임 상세, 참가 배우, 연기 기록을 인증 없이 조회합니다. 응답 구조는 `GET /api/games/:gameId`와 동일하며, 각 `performances[]` 항목에 인증 없이 재생할 수 있는 `videoUrl`(영상이 없으면 `null`)을 추가합니다. 기기 식별자는 포함하지 않습니다.

- 인증: 없음
- 경로 파라미터: `token` (43자 base64url 공유 토큰)
- 공통 응답 헤더: `Cache-Control: no-store`
- 상태 코드:
  - `200 OK`: 공유 게임 상세 반환
  - `404 Not Found`: 토큰 형식이 잘못되었거나 해당 토큰이 존재하지 않음(게임 삭제 포함)

응답 예시 (`200 OK`):

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "completed",
  "line": "지금 나한테 거짓말하는 거야?",
  "emotions": ["분노", "수줍음", "공포", "기쁨"],
  "scorer": "mock",
  "consentVersion": "v1",
  "consentedAt": "2026-04-16T06:20:00.000Z",
  "createdAt": "2026-04-16T06:20:00.000Z",
  "completedAt": "2026-04-16T06:25:12.000Z",
  "players": [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "position": 0,
      "name": "수빈",
      "totalScore": 356,
      "finalRank": 1,
      "performances": [
        {
          "id": "a7b8c9d0-1111-4222-8333-444444444444",
          "playerId": "11111111-1111-4111-8111-111111111111",
          "roundNo": 1,
          "status": "scored",
          "faceScore": 45,
          "voiceScore": 24,
          "actingScore": 18,
          "score": 87,
          "comment": "눈빛과 억양에서 감정이 진하게 전해졌어요.",
          "hasVideo": true,
          "hasThumbnail": true,
          "model": "mock-v1",
          "promptVersion": "v1",
          "scoringDurationMs": 2840,
          "createdAt": "2026-04-16T06:21:05.000Z",
          "scoredAt": "2026-04-16T06:21:08.000Z",
          "videoUrl": "/api/shared/games/k9p3QxR7mN2vL8wZ1cB4fH6jT0yU5dA9eS3gK1mP8qW/performances/a7b8c9d0-1111-4222-8333-444444444444/video"
        },
        {
          "id": "b8c9d0e1-2222-4333-8444-555555555555",
          "playerId": "11111111-1111-4111-8111-111111111111",
          "roundNo": 2,
          "status": "scored",
          "faceScore": 0,
          "voiceScore": 0,
          "actingScore": 0,
          "score": 0,
          "comment": "이 장면의 점수를 계산하지 못했어요.",
          "hasVideo": false,
          "hasThumbnail": false,
          "model": null,
          "promptVersion": null,
          "scoringDurationMs": 0,
          "createdAt": "2026-04-16T06:22:10.000Z",
          "scoredAt": "2026-04-16T06:22:10.000Z",
          "videoUrl": null
        }
      ]
    }
  ]
}
```

### `GET /api/shared/games/:token/performances/:performanceId/video`

공유 토큰이 가리키는 게임에 속한 연기 영상을 인증 없이 스트리밍합니다. 요청할 때마다 DB에서 `token`이 가리키는 게임의 연기인지 확인하므로 공유하지 않은 게임의 영상이나 다른 게임의 영상은 열 수 없습니다. 10분 만료 서명 URL 대신 공유 토큰을 검증하므로 공유 페이지를 오래 열어 두어도 재생되며, 게임을 삭제하면 즉시 `404`가 됩니다.

- 인증: 없음
- 경로 파라미터: `token` (43자 base64url 공유 토큰), `performanceId` (UUID)
- 요청 헤더 (선택): `Range: bytes=<start>-<end>`, `Range: bytes=<start>-`, `Range: bytes=-<suffix>`
- 공통 응답 헤더:
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - `Accept-Ranges: bytes`
- 상태 코드:
  - `200 OK`: 전체 영상 스트리밍
  - `206 Partial Content`: 유효한 `Range` 요청
  - `400 Bad Request`: 잘못된 `performanceId` UUID
  - `404 Not Found`: 잘못되었거나 없는 토큰, 해당 게임에 속하지 않은 연기, 영상 없음, 또는 게임 삭제됨
  - `416 Range Not Satisfiable`: 유효하지 않거나 범위를 벗어난 `Range` 헤더 (`Content-Range: bytes */<total>`)

### `POST /api/games/:gameId/photos`

QR 코드로 공유할 GIF 또는 JPEG 사진 1장과 선택 MP4 영상을 업로드하고 32바이트 무작위 base64url(43자) 공유 토큰을 반환합니다. 사진과 영상은 각각 `<MEDIA_DIR>/games/<gameId>/photos/<photoId>.<gif 또는 jpg>`, `<MEDIA_DIR>/games/<gameId>/photos/<photoId>.mp4`에 저장합니다.

- 인증: `Authorization: Bearer <token>`
- 요청 형식: `multipart/form-data`
- 경로 파라미터: `gameId` (UUID)
- 멀티파트 파일 필드:
  - `photo` (필수, 1개): 최대 5 MiB(`5242880` bytes). 선언 MIME 타입에 맞는 파일 시그니처가 필요합니다.
    - `image/gif`: 파일 앞 6바이트가 `GIF87a` 또는 `GIF89a`
    - `image/jpeg`: 파일 앞 3바이트가 `FF D8 FF`
  - `video` (선택, 최대 1개): 최대 10 MiB(`10485760` bytes). 선언 MIME 타입은 `video/mp4`이며, MP4의 `ftyp` 시그니처가 필요합니다.
  - 파일 본문의 합은 최대 15 MiB입니다. Caddy는 multipart 헤더를 포함한 전체 요청 본문에 16 MB 상한을 적용합니다.
- 중복 제거와 상한:
  - 스트리밍 단계에서 사진 본문의 SHA-256 해시를 계산합니다. 같은 게임에 같은 사진을 다시 올리면 기존 토큰을 반환합니다. 기존 사진에 영상이 없고 요청에 영상이 있으면 같은 토큰에 영상을 추가합니다. 먼저 첨부된 영상이 있으면 계속 제공하며, 영상 첨부는 사진 장수에 포함하지 않습니다.
  - 게임당 서로 다른 공유 사진은 최대 20장까지 저장할 수 있으며 초과 시 `409 CONFLICT`를 반환합니다.
  - DB 트랜잭션에서 `games` 행에 `FOR UPDATE` 잠금을 잡아 동시 업로드에서도 중복 제거와 20장 상한을 지키며, 업로드 도중 게임이 삭제되면 임시 파일과 커밋 파일이 남지 않습니다.
- 상태 코드:
  - `201 Created`: 새 사진 저장 및 토큰 발급
  - `200 OK`: 같은 게임에 동일 SHA-256 사진이 이미 있어 기존 토큰 반환
  - `400 Bad Request`: 잘못된 `gameId`, `photo` 누락, 중복 파일 파트, 허용되지 않은 파일 필드명, 빈 파일
  - `401 Unauthorized`: 인증 실패
  - `404 Not Found`: 게임이 없거나 타 기기 소유
  - `409 Conflict`: 게임당 공유 사진 20장 상한 초과
  - `413 Payload Too Large`: 사진 5 MiB, 영상 10 MiB 또는 전체 요청 본문 상한 초과
  - `415 Unsupported Media Type`: `multipart/form-data` 아님, 필드에 허용되지 않는 MIME 타입, 또는 선언 MIME 타입과 파일 시그니처 불일치
  - `429 Too Many Requests`: `RATE_LIMITED` (`photos:ip`, `photos:device`)

응답 예시 (`201 Created` 또는 `200 OK`):

```json
{
  "token": "m4zT1pR6xN3qS0yB5eD8hJ2lV7aW9fC4gU6iM0oP3sY"
}
```

### `GET /api/shared/photos/:token`

공유 토큰으로 업로드된 GIF 또는 JPEG 사진을 인증 없이 반환합니다. 기존 JPEG 공유 토큰도 계속 사용할 수 있습니다.

- 인증: 없음
- 경로 파라미터: `token` (43자 base64url 공유 토큰)
- 공통 응답 헤더:
  - `Content-Type: image/gif` 또는 `image/jpeg`
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - `Accept-Ranges: bytes`
- 상태 코드:
  - `200 OK`: 전체 사진 바이너리 반환
  - `206 Partial Content`: 유효한 `Range` 요청
  - `404 Not Found`: 토큰 형식이 잘못되었거나 없는 토큰(게임 삭제 포함)
  - `416 Range Not Satisfiable`: 유효하지 않거나 범위를 벗어난 `Range` 헤더

### `GET /api/shared/photos/:token/video`, `HEAD /api/shared/photos/:token/video`

사진과 같은 토큰으로 첨부 MP4를 인증 없이 조회합니다. `HEAD`를 사용하면 영상 본문을 내려받지 않고 첨부 여부를 확인할 수 있습니다. 접근 로그는 사진 경로와 같은 방식으로 토큰 세그먼트를 가립니다.

- 응답 헤더 `Cache-Control: no-store`를 설정합니다. 영상 응답에는 `Content-Type: video/mp4`, `Accept-Ranges: bytes`, `X-Content-Type-Options: nosniff`가 포함됩니다.
- `200 OK`는 MP4 전체를 반환합니다. `HEAD` 응답에는 본문이 없습니다.
- `206 Partial Content`는 유효한 `Range` 요청에 해당하는 범위를 반환합니다.
- `404 Not Found`는 토큰이 유효하지 않거나 영상이 첨부되지 않은 경우에 반환합니다.
- `416 Range Not Satisfiable`는 바이트 범위가 유효하지 않거나 파일 크기를 벗어난 경우에 반환합니다.

### `DELETE /api/games/:gameId`

게임 1판의 DB 레코드(`games`, `players`, `performances`, `game_shares`, `shared_photos`)와 디스크 미디어 디렉터리(`<MEDIA_DIR>/games/<gameId>`)를 삭제합니다.

- 인증: `Authorization: Bearer <token>`
- 경로 파라미터: `gameId` (UUID)
- 요청 본문: 없음
- 상태 코드: `204 No Content`, `400 Bad Request`, `401 Unauthorized`, `404 Not Found`
- 동시성 안전성:
  - 삭제 전 `ScoringQueue.cancelGame(gameId)`를 호출해 대기 중인 작업을 큐에서 제거하고 진행 중인 채점의 `AbortController`를 중단합니다.
  - `DELETE FROM games`는 진행 중인 업로드나 공유 토큰 발급의 `FOR SHARE` 잠금, 채점 저장이나 사진 업로드의 `FOR UPDATE` 잠금이 끝난 뒤 실행되며, `ON DELETE CASCADE`로 하위 `players`, `performances`, `game_shares`, `shared_photos`를 함께 삭제합니다.
  - DB 삭제 이후 `<MEDIA_DIR>/games/<gameId>`(영상, 썸네일, `photos/` 공유 사진 포함)를 제거하며, 디스크 제거가 중단되더라도 다음 서버 시작 시 `games` 테이블에 없는 `<MEDIA_DIR>/games/<UUID>` 디렉터리를 자동 정리합니다. UUID 형식이 아닌 항목은 건드리지 않습니다.
  - 삭제 후에도 `daily_scoring_usage`의 당일 카운트는 감소하지 않습니다.
