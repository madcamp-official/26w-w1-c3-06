# 백엔드 DB 스키마

이 문서는 `backend/migrations/001_initial.sql`부터 `backend/migrations/005_add_shared_photo_video.sql`까지 구현된 PostgreSQL 16 스키마와 설계 근거를 정리합니다.

## ERD

```mermaid
erDiagram
    devices ||--o{ games : "owns"
    games ||--|{ players : "has"
    games ||--o| game_shares : "shares"
    games ||--o{ shared_photos : "publishes"
    players ||--o{ performances : "records"

    devices {
        uuid id PK
        text token_hash UK
        timestamptz created_at
    }

    games {
        uuid id PK
        uuid device_id FK
        text line
        text_array emotions
        smallint player_count
        text status
        text scorer
        text consent_version
        timestamptz consented_at
        timestamptz created_at
        timestamptz completed_at
    }

    players {
        uuid id PK
        uuid game_id FK
        smallint position
        text name
        smallint total_score
        smallint final_rank
    }

    performances {
        uuid id PK
        uuid player_id FK
        smallint round_no
        text status
        smallint face_score
        smallint voice_score
        smallint acting_score
        smallint score
        text comment
        text video_path
        text video_mime
        text thumbnail_path
        text thumbnail_mime
        text model
        text prompt_version
        int scoring_duration_ms
        timestamptz created_at
        timestamptz scored_at
    }

    daily_scoring_usage {
        date usage_date PK
        int count
    }

    game_shares {
        uuid game_id PK,FK
        text token UK
        timestamptz created_at
    }

    shared_photos {
        uuid id PK
        uuid game_id FK
        text token UK
        text content_sha256
        text photo_path
        text photo_mime
        text video_path
        int video_byte_size
        int byte_size
        timestamptz created_at
    }
```

`daily_scoring_usage`는 게임 엔티티와 외래 키를 맺지 않는 독립 운영 테이블입니다. 마이그레이션 이력을 기록하는 `schema_migrations` 테이블은 `backend/src/db/migrate.ts`가 실행 시점에 자동 생성합니다.

## 테이블 명세

### `devices`

익명 브라우저(기기) 인증 주체를 저장합니다.

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `id` | `UUID` | `NOT NULL` | `gen_random_uuid()` | `PRIMARY KEY` | 내부 기기 식별자 |
| `token_hash` | `TEXT` | `NOT NULL` | 없음 | `UNIQUE`, `CHECK (token_hash ~ '^[0-9a-f]{64}$')` | 기기 Bearer 토큰의 SHA-256 hex 해시 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | `now()` | 없음 | 기기 발급 시각 |

### `games`

게임 한 판의 대사, 감정 4개, 동의 정보, 진행 상태를 저장합니다.

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `id` | `UUID` | `NOT NULL` | 없음 | `PRIMARY KEY` | 클라이언트가 생성한 게임 UUID |
| `device_id` | `UUID` | `NOT NULL` | 없음 | `REFERENCES devices(id) ON DELETE CASCADE` | 게임을 소유한 기기 ID |
| `line` | `TEXT` | `NOT NULL` | 없음 | `CHECK (line = btrim(line) AND char_length(line) BETWEEN 1 AND 200)` | 게임 대사 |
| `emotions` | `TEXT[]` | `NOT NULL` | 없음 | 1차원 배열, 하한 인덱스 1, 길이 4, 각 원소 `NOT NULL` 및 트림 후 1~40자, 4개 원소 상호 중복 불가 | 1~4라운드 감정 배열 |
| `player_count` | `SMALLINT` | `NOT NULL` | 없음 | `CHECK (player_count BETWEEN 2 AND 4)` (`games_player_count_check`, `002_allow_two_players.sql`에서 3~4에서 변경) | 참가 배우 수 |
| `status` | `TEXT` | `NOT NULL` | `'playing'` | `CHECK (status IN ('playing', 'completed'))` | 게임 진행 상태 |
| `scorer` | `TEXT` | `NOT NULL` | 없음 | `CHECK (scorer IN ('mock', 'gemini'))` | 게임 생성 시 적용된 채점기 종류 |
| `consent_version` | `TEXT` | `NOT NULL` | 없음 | `CHECK (consent_version = btrim(consent_version) AND char_length(consent_version) BETWEEN 1 AND 32)` | 이용 동의 약관 버전 |
| `consented_at` | `TIMESTAMPTZ` | `NOT NULL` | `now()` | 없음 | 동의 시각 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | `now()` | 없음 | 게임 생성 시각 |
| `completed_at` | `TIMESTAMPTZ` | `NULL` | 없음 | 테이블 제약 참조 | 4라운드 채점 완료 시각 |

테이블 제약조건은 다음과 같습니다.

- `CHECK ((status = 'playing' AND completed_at IS NULL) OR (status = 'completed' AND completed_at IS NOT NULL))`

### `players`

게임에 참가한 배우와 최종 집계 결과를 저장합니다.

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `id` | `UUID` | `NOT NULL` | 없음 | `PRIMARY KEY` | 클라이언트가 생성한 배우 UUID |
| `game_id` | `UUID` | `NOT NULL` | 없음 | `REFERENCES games(id) ON DELETE CASCADE` | 소속 게임 ID |
| `position` | `SMALLINT` | `NOT NULL` | 없음 | `CHECK (position BETWEEN 0 AND 3)` | 게임 내 참가 순서 (0부터 시작) |
| `name` | `TEXT` | `NOT NULL` | 없음 | `CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 16)` | 배우 이름 |
| `total_score` | `SMALLINT` | `NULL` | 없음 | `CHECK (total_score BETWEEN 0 AND 400)` | 4라운드 합산 총점 (게임 완료 시 기록) |
| `final_rank` | `SMALLINT` | `NULL` | 없음 | `CHECK (final_rank BETWEEN 1 AND 4)` | 게임 내 최종 순위 (동점 시 공동 순위) |

테이블 제약조건은 다음과 같습니다.

- `UNIQUE (game_id, position)`
- `CHECK ((total_score IS NULL) = (final_rank IS NULL))`

### `performances`

배우 한 명의 라운드 1회 연기 기록과 채점 결과를 저장합니다.

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `id` | `UUID` | `NOT NULL` | `gen_random_uuid()` | `PRIMARY KEY` | 연기 기록 ID |
| `player_id` | `UUID` | `NOT NULL` | 없음 | `REFERENCES players(id) ON DELETE CASCADE` | 소속 배우 ID |
| `round_no` | `SMALLINT` | `NOT NULL` | 없음 | `CHECK (round_no BETWEEN 1 AND 4)` | 라운드 번호 (1~4) |
| `status` | `TEXT` | `NOT NULL` | `'pending'` | `CHECK (status IN ('pending', 'scoring', 'scored', 'failed'))` | 채점 처리 상태 |
| `face_score` | `SMALLINT` | `NULL` | 없음 | `CHECK (face_score BETWEEN 0 AND 50)` | 표정 점수 (0~50) |
| `voice_score` | `SMALLINT` | `NULL` | 없음 | `CHECK (voice_score BETWEEN 0 AND 30)` | 목소리 점수 (0~30) |
| `acting_score` | `SMALLINT` | `NULL` | 없음 | `CHECK (acting_score BETWEEN 0 AND 20)` | 종합 연기력 점수 (0~20) |
| `score` | `SMALLINT` | `NULL` | `GENERATED ALWAYS AS (face_score + voice_score + acting_score) STORED` | 없음 | 라운드 합계 점수 (0~100) |
| `comment` | `TEXT` | `NULL` | 없음 | `CHECK (comment IS NULL OR char_length(comment) <= 35)` | AI 한줄평 또는 누락 안내 문구 |
| `video_path` | `TEXT` | `NULL` | 없음 | 테이블 제약 참조 | `MEDIA_DIR` 기준 영상 상대 경로 |
| `video_mime` | `TEXT` | `NULL` | 없음 | `CHECK (video_mime IS NULL OR video_mime IN ('video/webm', 'video/mp4'))` | 검증된 영상 MIME 타입 |
| `thumbnail_path` | `TEXT` | `NULL` | 없음 | 테이블 제약 참조 | `MEDIA_DIR` 기준 썸네일 상대 경로 |
| `thumbnail_mime` | `TEXT` | `NULL` | 없음 | `CHECK (thumbnail_mime IS NULL OR thumbnail_mime IN ('image/jpeg', 'image/webp'))` | 검증된 썸네일 MIME 타입 |
| `model` | `TEXT` | `NULL` | 없음 | 없음 | 채점 모델 식별자 (예: `mock-v1`) |
| `prompt_version` | `TEXT` | `NULL` | 없음 | 없음 | 채점 프롬프트 버전 (예: `v1`) |
| `scoring_duration_ms` | `INT` | `NULL` | 없음 | `CHECK (scoring_duration_ms IS NULL OR scoring_duration_ms >= 0)` | 채점 소요 시간 (ms) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | `now()` | 없음 | 레코드 생성 시각 |
| `scored_at` | `TIMESTAMPTZ` | `NULL` | 없음 | 테이블 제약 참조 | 채점 완료 시각 |

테이블 제약조건은 다음과 같습니다.

- `UNIQUE (player_id, round_no)`
- `CHECK ((video_path IS NULL) = (video_mime IS NULL))`
- `CHECK ((thumbnail_path IS NULL) = (thumbnail_mime IS NULL))`
- `CHECK (status <> 'scored' OR (face_score IS NOT NULL AND voice_score IS NOT NULL AND acting_score IS NOT NULL AND comment IS NOT NULL AND scored_at IS NOT NULL))`
- `CHECK (status = 'scored' OR (face_score IS NULL AND voice_score IS NULL AND acting_score IS NULL AND scored_at IS NULL))`
- `CHECK (status NOT IN ('pending', 'scoring') OR video_path IS NOT NULL)`

### `daily_scoring_usage`

UTC 날짜별 채점 요청 누적 횟수를 관리하는 운영 테이블입니다.

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `usage_date` | `DATE` | `NOT NULL` | 없음 | `PRIMARY KEY` | UTC 기준 날짜 (`(now() AT TIME ZONE 'UTC')::date`) |
| `count` | `INT` | `NOT NULL` | `0` | `CHECK (count >= 0)` | 해당 날짜에 예약된 채점 실행 횟수 |

### `game_shares`

외부 공유가 활성화된 게임의 공유 링크 토큰을 게임당 1개 저장합니다 (`003_share_links_and_photos.sql`).

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `game_id` | `UUID` | `NOT NULL` | 없음 | `PRIMARY KEY`, `REFERENCES games(id) ON DELETE CASCADE` | 공유된 게임 ID (게임당 1개) |
| `token` | `TEXT` | `NOT NULL` | 없음 | `UNIQUE`, `CHECK (token ~ '^[A-Za-z0-9_-]{43}$')` | `randomBytes(32)` base64url 공유 토큰 |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | `now()` | 없음 | 공유 토큰 최초 생성 시각 |

### `shared_photos`

게임별로 업로드된 QR 공유용 GIF 및 JPEG 사진의 메타데이터와 토큰을 저장합니다. 003에서 테이블을 도입했고, 004에서 기존 JPEG 레코드를 보존하면서 GIF를 허용합니다. 005에서 사진과 같은 토큰으로 MP4를 제공할 수 있도록 선택 열 두 개를 추가합니다.

| 컬럼 | 타입 | NULL | 기본값 | 제약조건 | 설명 |
|---|---|---|---|---|---|
| `id` | `UUID` | `NOT NULL` | `gen_random_uuid()` | `PRIMARY KEY` | 공유 사진 ID |
| `game_id` | `UUID` | `NOT NULL` | 없음 | `REFERENCES games(id) ON DELETE CASCADE` | 소속 게임 ID |
| `token` | `TEXT` | `NOT NULL` | 없음 | `UNIQUE`, `CHECK (token ~ '^[A-Za-z0-9_-]{43}$')` | `randomBytes(32)` base64url 공유 토큰 |
| `content_sha256` | `TEXT` | `NOT NULL` | 없음 | `CHECK (content_sha256 ~ '^[0-9a-f]{64}$')` | 사진 파일 본문의 SHA-256 hex 해시 |
| `photo_path` | `TEXT` | `NOT NULL` | 없음 | `CHECK (photo_path = btrim(photo_path) AND char_length(photo_path) > 0)` | `MEDIA_DIR` 기준 사진 상대 경로 (`games/<gameId>/photos/<id>.<gif 또는 jpg>`) |
| `photo_mime` | `TEXT` | `NOT NULL` | 없음 | `CHECK (photo_mime IN ('image/jpeg', 'image/gif'))` | 검증된 사진 MIME 타입 |
| `byte_size` | `INT` | `NOT NULL` | 없음 | `CHECK (byte_size BETWEEN 1 AND 5242880)` | 사진 바이트 크기 (최대 5 MiB) |
| `video_path` | `TEXT` | `NULL` | 없음 | 첨부 시 공백을 제거한 비어 있지 않은 경로 | `MEDIA_DIR` 기준 MP4 상대 경로 (`games/<gameId>/photos/<id>.mp4`) |
| `video_byte_size` | `INT` | `NULL` | 없음 | 첨부 시 1~10,485,760바이트 | MP4 파일 크기 (최대 10 MiB) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL` | `now()` | 없음 | 사진 업로드 시각 |

영상 경로와 크기는 함께 채웁니다. 005 적용 시 기존 JPEG와 GIF에는 두 값이 모두 `NULL`로 추가됩니다.

테이블 제약조건은 다음과 같습니다.

- `UNIQUE (game_id, content_sha256)` (같은 게임 내 동일 내용 사진 중복 저장 방지 및 `game_id` 기준 개수 조회 지원)

## 인덱스 목록

기본 키와 `UNIQUE` 제약이 자동으로 만드는 인덱스 외에 아래 5개 인덱스를 정의합니다.

| 인덱스 이름 | 테이블 | 정의 | 지원 쿼리 패턴 |
|---|---|---|---|
| `idx_games_device_created` | `games` | `(device_id, created_at DESC)` | 기기별 게임 목록 조회와 소유권 필터링 |
| `idx_games_completed_leaderboard` | `games` | `(completed_at ASC, id) WHERE status = 'completed'` | 완료된 게임 대상 리더보드 조인과 동점 시 `completed_at ASC` 정렬 |
| `idx_games_completed_public` | `games` | `(completed_at ASC, id) WHERE status = 'completed' AND scorer <> 'mock'` | `PUBLIC_LEADERBOARD_INCLUDE_MOCK=false`일 때 전체 리더보드에서 mock 게임 제외 |
| `idx_players_leaderboard` | `players` | `(total_score DESC, game_id) WHERE total_score IS NOT NULL` | 완료된 배우의 총점 내림차순 리더보드 정렬 |
| `idx_performances_pending_recovery` | `performances` | `(created_at ASC) WHERE status IN ('pending', 'scoring')` | 서버 재시작 시 `ScoringQueue.recoverPending()`의 미완료 작업 복구 |

## README 초기 Supabase 스키마와의 차이

`README.md`의 초기 DB 설계는 Supabase와 브라우저 직접 연동 전제를 기준으로 작성되었습니다. 현재 구현(`backend/migrations/001_initial.sql`, `002_allow_two_players.sql`, `003_share_links_and_photos.sql`, `004_allow_gif_shared_photos.sql`, `005_add_shared_photo_video.sql`)은 단일 VM PostgreSQL과 Fastify API 서버 구조에 맞게 다음과 같이 변경되었습니다.

| 항목 | README 초기 스키마 (Supabase) | 현재 백엔드 스키마 (`001`~`005`) |
|---|---|---|
| 기기 인증 | `games.client_id UUID` 평문 헤더(`X-Client-Id`) 기반 | `devices` 테이블 분리, SHA-256 `token_hash` 저장, `games.device_id` FK |
| 접근 제어 | Supabase RLS (`ENABLE ROW LEVEL SECURITY`) | RLS 제거, Fastify API에서 `device_id` 조건으로 격리 |
| 배우 고유성 | `UNIQUE (game_id, name)` | `UNIQUE (game_id, position)`과 `name` 1~16자 제한 |
| 연기 순서 | `performances.play_order` 컬럼 저장 | 컬럼 제거 (`players.position`과 `round_no`로 계산) |
| ID 생성 방식 | `games.id`, `players.id` 모두 서버 `DEFAULT gen_random_uuid()` | 클라이언트가 생성한 UUID를 수신해 `POST /api/games` 재시도 멱등성 보장 |
| 게임 메타데이터 | `line`, `emotions`, `status`, 시각 컬럼만 보유 | `player_count`, `scorer`, `consent_version`, `consented_at`, 감정 4개 중복 금지 및 `completed_at` 일관성 제약 추가 |
| 연기 상태 및 미디어 | `status` 3종(`pending`, `scored`, `failed`), `video_path`만 보유 | `scoring` 상태 추가, `video_mime`, `thumbnail_path`, `thumbnail_mime`, `model`, `prompt_version`, `scoring_duration_ms`, `created_at`, `scored_at` 및 상태 불변식 제약 추가 |
| 운영 테이블 | 없음 | 일일 할당량 관리용 `daily_scoring_usage`, 마이그레이션 추적용 `schema_migrations`, 게임 및 사진 공유용 `game_shares`·`shared_photos` 추가 |

## 설계 근거

### `devices.token_hash`에 원문 토큰을 저장하지 않는 이유

`POST /api/devices`는 32바이트 무작위 토큰을 base64url 문자열로 발급한 뒤 SHA-256 hex 해시(`token_hash`)만 `devices`에 저장합니다. 데이터베이스 백업이나 조회 로그가 노출되어도 원문 Bearer 토큰을 복원할 수 없으며, 인증 시 `token_hash`의 `UNIQUE` 인덱스로 상수 시간 내에 기기를 찾습니다.

### `devices.token_hash`와 달리 공유 토큰 원문을 저장하는 이유

`POST /api/devices`는 기기 Bearer 토큰을 1회만 반환하므로 `devices.token_hash`에 SHA-256 해시만 저장합니다. 반면 `POST /api/games/:gameId/share`와 `POST /api/games/:gameId/photos`는 같은 게임이나 같은 사진(SHA-256)을 다시 요청할 때 동일한 공유 URL을 재반환해야 하므로 `game_shares.token`과 `shared_photos.token`에 32바이트 무작위 base64url 토큰 원문을 저장합니다. 대신 이 토큰이 접근 로그에 남지 않도록 Fastify 로거와 `deploy/Caddyfile` 모두에서 경로 토큰을 `[REDACTED]`로 가립니다.

### `play_order` 컬럼을 제외한 이유

각 라운드의 연기 순서는 `frontend/src/game/machine.ts`의 `orderForRound(actors, round)`가 배우 목록을 라운드 번호만큼 순환 회전해 결정합니다. `players.position`(0~3)과 `performances.round_no`(1~4)가 이미 DB에 있으므로 `play_order`를 별도 저장하면 중복 데이터와 불일치 위험만 생깁니다.

### `UNIQUE (game_id, name)`을 `UNIQUE (game_id, position)`으로 바꾼 이유

`frontend/src/screens/Home.tsx`는 참가자 이름 입력 시 비어 있지 않은지와 `maxLength={16}`만 검사하며 동명이인을 허용합니다. DB에 `UNIQUE (game_id, name)`을 두면 프론트엔드가 허용한 입력이 게임 생성 단계에서 거부됩니다. 대신 게임 내 순서인 `UNIQUE (game_id, position)`을 고유 키로 두고 `name` 길이를 프론트엔드와 같은 최대 16자로 맞췄습니다.

### RLS를 생략한 이유

초기 설계는 Supabase 클라이언트에서 DB를 직접 호출할 가능성을 고려해 RLS를 넣었습니다. 현재 아키텍처는 VM 내부 PostgreSQL에 Fastify 백엔드만 접속하므로 RLS 정책을 중복 관리할 필요가 없습니다. 모든 소유권 검증은 API 라우트 쿼리의 `games.device_id = $2` 조건으로 강제합니다.

### `score`를 `GENERATED ALWAYS AS ... STORED` 컬럼으로 둔 이유

`score`는 항상 `face_score + voice_score + acting_score`와 같아야 합니다. 애플리케이션 코드가 합계를 별도 계산해 저장하면 부분 업데이트나 수동 수정 시 합계 불일치가 생길 수 있습니다. `STORED` 생성 컬럼으로 정의하면 PostgreSQL이 쓰기 시점에 합계를 보장하고, `ORDER BY pf.score DESC` 같은 리더보드 최고 연기 조회에서도 즉시 읽을 수 있습니다.

### `daily_scoring_usage`를 별도 테이블로 분리한 이유

일일 채점 한도를 `performances` 행 개수로 계산하면 사용자가 게임을 삭제(`DELETE /api/games/:gameId`)할 때 당일 사용량이 줄어들어 한도를 우회할 수 있습니다. 별도 테이블 `daily_scoring_usage`를 두면 게임 삭제가 일일 할당량을 되돌리지 않습니다. 또한 `reserveDailyScoringQuota`가 `INSERT ... ON CONFLICT (usage_date) DO UPDATE SET count = count + EXCLUDED.count WHERE count + EXCLUDED.count <= $2` 한 문장으로 동작하므로, 동시 업로드나 재채점 요청이 몰려도 한도를 초과하지 않고 원자적으로 할당량을 예약합니다.

### 동시 업로드, 최종 집계, 삭제를 위한 잠금 순서

동시 요청 간 교착 상태와 고아 레코드를 막기 위해 쓰기 트랜잭션은 부모 테이블 `games`에서 시작해 `players`, `performances` 순으로 잠금을 잡습니다.

- 영상 업로드(`PUT .../rounds/:round`): `games` 행에 `FOR SHARE` 잠금을 잡은 뒤 `performances`를 삽입하고 `daily_scoring_usage` 할당량을 예약합니다. 같은 게임의 다른 라운드 업로드는 병렬로 진행할 수 있고, 동시에 들어온 게임 삭제는 업로드 트랜잭션이 끝날 때까지 대기합니다.
- 누락 라운드 기록(`PUT .../rounds/:round/missing`): `games` 행에 `FOR UPDATE` 잠금을 잡고 `performances` 삽입 후 `finalizeGameIfReady`를 호출합니다.
- 재채점 요청(`POST /api/games/:gameId/rescore`): `games` 행에 `FOR UPDATE` 잠금을 잡은 뒤 실패한 `performances`를 조회해 할당량을 예약하고 `pending`으로 되돌립니다.
- 채점 결과 저장 및 게임 완료(`ScoringQueue.persistScored`, `finalizeGameIfReady`): `games` 행에 `FOR UPDATE` 잠금을 잡은 뒤 `performances`를 `scored`로 갱신합니다. 모든 연기(`player_count * 4`)가 `scored`에 도달하면 같은 트랜잭션 안에서 `players.total_score`와 `players.final_rank`를 계산하고 `games.status`를 `'completed'`로 바꿉니다.
- 공유 링크 발급(`POST /api/games/:gameId/share`): `games` 행에 `FOR SHARE` 잠금을 잡은 뒤 `INSERT INTO game_shares ... ON CONFLICT (game_id) DO NOTHING`으로 동시 요청에서도 게임당 단 하나의 토큰만 발급하고 같은 토큰을 반환합니다.
- 공유 사진 업로드(`POST /api/games/:gameId/photos`): 임시 파일로 스트리밍하며 SHA-256을 계산한 뒤 트랜잭션 안에서 `games` 행에 `FOR UPDATE` 잠금을 잡습니다. 같은 게임의 동시 사진 업로드와 삭제를 직렬화하여 SHA-256 중복 확인, 20장 상한 검사, 최초 영상 첨부, 디스크 커밋(`rename`)을 원자적으로 처리합니다. 첨부 영상은 같은 게임 폴더에 두어 게임 삭제 시 사진과 함께 정리합니다.
- 게임 삭제(`DELETE /api/games/:gameId`): `scoringQueue.cancelGame`으로 대기 및 진행 중인 채점을 중단한 뒤 `DELETE FROM games`로 행 잠금을 획득해 `ON DELETE CASCADE`로 `players`, `performances`, `game_shares`, `shared_photos`를 함께 지우고 미디어 디렉터리를 정리합니다. DB 커밋 뒤 디스크 정리 전에 장애가 나더라도 다음 서버 시작 시 `games` 테이블에 없는 `<MEDIA_DIR>/games/<UUID>` 디렉터리를 삭제합니다. UUID 형식이 아닌 항목은 유지합니다.

### 마이그레이션 전략

`backend/src/db/migrate.ts`의 `runMigrations(pool)`은 다음 순서로 스키마를 적용합니다.

1. 세션 단위 PostgreSQL advisory lock(`pg_advisory_lock(842190371)`)을 획득해 다중 프로세스가 동시에 마이그레이션을 실행하지 못하게 막습니다.
2. `schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())` 테이블을 없으면 생성합니다.
3. `backend/migrations/*.sql` 파일을 ASCII 이름 오름차순으로 정렬해 아직 적용되지 않은 파일만 읽습니다.
4. 각 SQL 파일과 `schema_migrations` 삽입을 파일 단위 트랜잭션(`BEGIN` ... `COMMIT`)으로 실행하고, 실패 시 `ROLLBACK`합니다.
5. `finally` 블록에서 advisory lock을 해제합니다.

서버 시작 진입점(`backend/src/server.ts`)은 `app.listen()`을 호출하기 전에 `runMigrations(pool)`을 자동 실행합니다. 독립 CLI 명령 `npm run migrate`로도 같은 함수를 실행할 수 있습니다.
