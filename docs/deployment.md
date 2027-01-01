# VM 단일 호스트 배포 가이드

이 문서는 Ubuntu 24.04 x86_64 VM 한 대에서 Docker Compose로 서비스를 배포하고 운영하는 절차를 다룬다.

## 운영 환경 전제 및 구성 요약

배포 대상 호스트와 네트워크 전제는 다음과 같다.

| 항목 | 기준 |
| --- | --- |
| 운영체제와 자원 | Ubuntu 24.04 x86_64, 4 vCPU, 3.8 GiB RAM, 스왑 없음 |
| 컨테이너 런타임 | Docker 29, Docker Compose v5 |
| Docker 실행 권한 | 일반 VM 사용자는 `docker` 그룹에 속하지 않으며 비밀번호 없는 `sudo`로 Docker 명령을 실행한다. `./deploy/backup.sh`는 cron을 포함해 `sudo` 없이 일반 사용자로 실행해 백업 파일을 일반 사용자 소유 `600` 권한으로 유지한다. 직접 `docker` 접근이 거부되면 스크립트가 내부에서 `sudo -n docker`를 사용한다. |
| 외부 진입 경로 | Cloudflare 터널이 HTTPS를 종단하고 HTTP 요청을 `http://127.0.0.1:8080`으로 전달한다. VM에서는 TLS 인증서를 발급하지 않는다. |
| 공개 도메인 | 기본 주소는 `https://actor-challenge.madcamp-kaist.org`이다. `deploy/Caddyfile`은 도메인을 고정하지 않아 여러 도메인이 같은 원본을 공유할 수 있다. |

`deploy/compose.yaml`에 정의한 서비스, 네트워크, 볼륨, 메모리 상한은 다음과 같다.

| 서비스 | 역할 | 네트워크 | 바인딩 포트 | 볼륨 | 메모리 상한 |
| --- | --- | --- | --- | --- | --- |
| `web` | Caddy 정적 파일 서빙 및 `/api` 역프록시 | `edge` | `127.0.0.1:${WEB_PORT:-8080}:80` | 없음 | `256M` |
| `api` | Node.js Fastify API 서버 | `edge`, `backend` | 없음 | `media_data` | `768M` |
| `db` | PostgreSQL 16 데이터베이스 | `backend` (`internal: true`) | 없음 | `pg_data` | `1024M` |
| `media-init` | `/app/data/media` 소유권 `1000:1000` 초기화 후 종료 | `none` | 없음 | `media_data` | `64M` |

상시 실행 서비스의 메모리 상한 합계는 2048M이다. 스왑이 없는 3.8 GiB 호스트에서 운영체제, Docker 데몬, 이미지 빌드에 필요한 여유 메모리를 확보하기 위해 상한을 제한한다. `backend` 네트워크는 `internal: true`로 설정해 `db`가 외부 인터넷에 접근하지 못하도록 격리한다.

## 첫 배포 절차

1. VM에 저장소를 내려받고 배포할 브랜치로 이동한다.

```bash
git clone https://github.com/madcamp-official/26w-w1-c3-06.git
cd 26w-w1-c3-06
```

2. 예제 환경 변수 파일을 복사하고 소유자만 읽을 수 있도록 권한을 제한한다.

```bash
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
```

3. 데이터베이스 비밀번호와 미디어 서명 키를 16진수 문자열로 생성한다. `POSTGRES_PASSWORD`는 `DATABASE_URL`에 그대로 결합하므로 URL 예약 문자가 없는 16진수 값을 사용한다.

```bash
openssl rand -hex 24
openssl rand -hex 32
```

4. `deploy/.env`를 열어 필수 값을 입력한다. 첫 번째 출력값은 `POSTGRES_PASSWORD`에, 두 번째 출력값은 `MEDIA_URL_SECRET`에 넣는다. 기본값을 사용할 선택 변수는 비워 두거나 지운다.

| 변수 | 필수 여부 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `COMPOSE_PROJECT_NAME` | 선택 | `actor-challenge` | Compose 프로젝트 이름 |
| `WEB_PORT` | 선택 | `8080` | `127.0.0.1`에 바인딩할 호스트 포트 |
| `POSTGRES_USER` | 선택 | `actor_party` | PostgreSQL 사용자 이름 |
| `POSTGRES_DB` | 선택 | `actor_party` | PostgreSQL 데이터베이스 이름 |
| `POSTGRES_PASSWORD` | 필수 | 없음 | `openssl rand -hex 24` 출력값 |
| `MEDIA_URL_SECRET` | 필수 | 없음 | 32자 이상, `openssl rand -hex 32` 출력값 |
| `SCORER` | 선택 | `mock` | 채점기 구현체 (`mock` 또는 `gemini`) |
| `GEMINI_API_KEY` | 조건부 필수 | 없음 | `SCORER=gemini`일 때 필수인 Gemini API 키 |
| `GEMINI_MODEL` | 선택 | `gemini-4-hydrogen` | `SCORER=gemini`일 때 사용할 Gemini 모델 ID |
| `PUBLIC_LEADERBOARD_INCLUDE_MOCK` | 선택 | `false` | 모의 채점 결과 공개 여부 (`true` 또는 `false`) |
| `DAILY_SCORING_LIMIT` | 선택 | `500` | UTC 일일 최대 채점 횟수 (1 이상 정수) |

5. 이미지를 빌드하고 스택을 백그라운드로 실행한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

## 운영용과 시험용 분리 실행

같은 VM에서 운영 환경과 시험 환경을 동시에 실행하려면 `COMPOSE_PROJECT_NAME`과 `WEB_PORT`가 다른 별도 환경 변수 파일을 사용한다. `deploy/compose.yaml`은 고정 컨테이너명과 고정 볼륨명을 두지 않으므로 프로젝트 이름만 바꾸면 컨테이너, 네트워크, 볼륨이 완전히 분리된다.

1. 시험용 환경 변수 파일을 만들고 권한을 제한한다.

```bash
cp deploy/.env.example deploy/.env.staging
chmod 600 deploy/.env.staging
```

2. `deploy/.env.staging`에 운영용과 겹치지 않는 값을 입력한다.

- `COMPOSE_PROJECT_NAME=actor-challenge-staging`
- `WEB_PORT=8081`
- `POSTGRES_PASSWORD`, `MEDIA_URL_SECRET`은 운영용과 별도로 새로 생성한다.

3. 별도 환경 변수 파일로 시험 스택을 실행한다.

```bash
sudo docker compose --env-file deploy/.env.staging -f deploy/compose.yaml up -d --build
```

운영용과 시험용을 함께 띄울 때는 3.8 GiB 호스트 메모리 한도를 고려한다.

## 상태 확인

1. 모든 상시 컨테이너가 `healthy` 상태인지 확인한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml ps
```

`web`, `api`, `db`는 `Up (healthy)` 상태여야 하며 `media-init`는 정상 종료(`Exited (0)`) 상태가 정상이다.

2. API 헬스체크 응답을 확인한다.

```bash
curl -fsS http://127.0.0.1:8080/api/health
```

`{"status":"ok","db":"ok"}`가 반환되어야 한다.

3. 없는 API 경로가 `index.html`이 아닌 백엔드 JSON 404를 반환하는지 확인한다.

```bash
curl -i http://127.0.0.1:8080/api/not-found
```

HTTP 상태 코드 `404`와 `application/json` 본문이 반환되어야 한다.

4. 루트, SPA 경로, 없는 에셋 경로의 캐시 헤더와 보안 헤더를 확인한다.

```bash
curl -i http://127.0.0.1:8080/
curl -i http://127.0.0.1:8080/play
curl -i http://127.0.0.1:8080/assets/missing.js
```

확인 항목은 다음과 같다.

- `/`와 `/play`는 `200 OK`와 `Cache-Control: no-cache, no-store, must-revalidate`를 반환한다.
- 모든 응답에 `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` 헤더가 포함되고 `Server` 헤더는 제거된다.
- `/assets/missing.js`의 `404` 응답에도 위 보안 헤더가 포함되며 `Server` 헤더, `immutable` 캐시 헤더, `index.html` 본문은 포함되지 않는다.
- 빌드된 `/assets/` 아래 실제 파일은 `Cache-Control: public, max-age=31536000, immutable`을 반환한다.
- 요청 본문 16MB 초과(`413`)나 `api` 연결 실패(`502`)처럼 Caddy가 직접 생성한 `/api` 오류 응답도 `docs/api-spec.md` 형식의 JSON(`{"error":{"code":...,"message":...}}`)과 `Content-Type: application/json; charset=utf-8`, 보안 헤더를 반환한다.

5. `CF-Connecting-IP` 헤더가 프록시를 거쳐 `api`까지 전달되고, 접근 로그에 쿼리 문자열이 남지 않는지 확인한다. `api`는 `TRUST_CF_CONNECTING_IP=true` 설정으로 이 헤더를 IP 기준 속도 제한에 사용한다.

```bash
curl -fsS -H 'CF-Connecting-IP: 203.0.113.10' 'http://127.0.0.1:8080/api/health?sig=test-secret'
```

정상 응답 뒤 아래 로그 확인 명령으로 `web` 접근 로그의 `request.uri`가 쿼리 문자열 없이 `/api/health`로만 기록되었는지 점검한다.

## 로그 확인

모든 서비스는 `json-file` 로그 드라이버로 파일당 최대 `10m`, 최대 3개 파일로 회전한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml logs -f --tail=100
```

특정 서비스만 보려면 끝에 `web`, `api`, `db` 중 하나를 붙인다. `web`의 JSON 접근 로그는 `request>uri`와 `request>headers>Referer`에서 쿼리 문자열을 제거하고 `request>headers>Authorization` 헤더를 삭제해 기록한다.

## 업데이트 절차

1. 변경을 반영하기 전에 데이터베이스를 백업한다. 스키마 변경이나 큰 업데이트라면 영상 볼륨도 함께 백업한다.

```bash
./deploy/backup.sh
```

2. 최신 커밋을 내려받는다.

```bash
git pull --ff-only
```

3. 변경된 이미지를 다시 빌드하고 컨테이너를 교체한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

4. 상태 확인 절차를 다시 실행해 `ps`, `/api/health`, 정적 페이지 응답을 점검한다.

## 백업과 복원

### 데이터베이스 백업

`deploy/backup.sh`는 일반 사용자 권한으로 `sudo` 없이 실행한다. 스크립트는 직접 `docker` 접근이 되지 않으면 비밀번호 없는 `sudo -n docker`를 자동으로 사용해 실행 중인 `db` 컨테이너에서 `pg_dump` 논리 덤프를 생성하고 gzip으로 압축한다. 백업 디렉터리(`700`)와 덤프 파일(`600`)은 스크립트를 실행한 일반 사용자 소유로 생성된다. 압축 파일 무결성을 `gzip -t`로 검사한 뒤 최종 파일로 이동하며, 이동이 성공한 뒤에만 보관 기간이 지난 백업을 삭제한다.

```bash
./deploy/backup.sh
```

성공하면 생성된 파일 경로를 표준 출력으로 출력한다. 기본값과 재정의 가능한 환경 변수는 다음과 같다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `ENV_FILE` | `deploy/.env` | Compose에 전달할 환경 변수 파일 경로 |
| `COMPOSE_FILE` | `deploy/compose.yaml` | Compose 설정 파일 경로 |
| `BACKUP_DIR` | `${HOME}/backups/actor-challenge` | 백업 저장 디렉터리 (권한 `700`, 파일 권한 `600`) |
| `RETENTION_DAYS` | `7` | 백업 보관 일수 |

매일 UTC 03:00에 자동 백업을 실행하려면 먼저 `./deploy/backup.sh`를 한 번 수동 실행해 백업 디렉터리를 만든 뒤 `crontab -e`에 다음 항목을 추가한다. 저장소 절대 경로는 VM의 실제 경로로 바꾼다.

```cron
0 3 * * * /path/to/26w-w1-c3-06/deploy/backup.sh >> "$HOME/backups/actor-challenge/backup.log" 2>&1
```

시험용 환경을 별도로 백업하려면 `ENV_FILE`과 `BACKUP_DIR`을 지정해 실행한다.

```bash
ENV_FILE=deploy/.env.staging BACKUP_DIR="${HOME}/backups/actor-challenge-staging" ./deploy/backup.sh
```

### 영상 볼륨 백업

`deploy/backup.sh`는 데이터베이스만 백업하고 영상 파일은 복사하지 않는다. 업로드된 영상과 썸네일은 `<COMPOSE_PROJECT_NAME>_media_data` 볼륨(기본값 `actor-challenge_media_data`)에 저장된다. 아래 명령은 `sudo docker run`의 표준 출력을 일반 사용자 셸로 리디렉션해 임시 파일에 저장하므로 아카이브 소유자와 권한(`600`)을 일반 사용자로 유지한다. `gzip -t` 검증이 끝난 뒤에만 최종 파일명으로 이동하므로 실패해도 불완전한 백업 파일이 남지 않는다.

```bash
(
	set -euo pipefail
	umask 077
	BACKUP_DIR="${HOME}/backups/actor-challenge"
	VOLUME_NAME="actor-challenge_media_data"
	mkdir -p "${BACKUP_DIR}"
	chmod 700 "${BACKUP_DIR}"
	TMP_FILE="$(mktemp "${BACKUP_DIR}/.media-backup.XXXXXX.tmp")"
	trap 'rm -f "${TMP_FILE}"' EXIT
	sudo docker run --rm \
		-v "${VOLUME_NAME}:/source:ro" \
		alpine:3.21 \
		tar -czf - -C /source . > "${TMP_FILE}"
	gzip -t "${TMP_FILE}"
	chmod 600 "${TMP_FILE}"
	FINAL_FILE="${BACKUP_DIR}/media-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
	mv "${TMP_FILE}" "${FINAL_FILE}"
	printf '%s\n' "${FINAL_FILE}"
)
```

### 복원 전 경고

> [!WARNING]
> `backend/src/server.ts`는 서버 시작 시 `games` 테이블에 존재하지 않는 `<MEDIA_DIR>/games/<UUID>` 디렉터리를 자동으로 삭제한다.
> 빈 데이터베이스에 기존 영상 볼륨을 연결한 상태로 `api`를 켜면 기존 영상 파일이 즉시 삭제된다.
> 복원할 때는 반드시 `api`를 중지한 상태에서 데이터베이스를 먼저 복원하고, 이어서 영상 볼륨을 복원한 뒤 마지막에 `api`를 시작한다.

### 데이터베이스와 영상 복원 절차

`<DB_BACKUP_FILE>`은 복원할 `db-*.sql.gz` 경로로, `<MEDIA_BACKUP_FILE>`은 복원할 `media-*.tar.gz` 경로로 바꿔 실행한다.

1. `web`과 `api` 컨테이너를 중지한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml stop web api
```

2. `db` 컨테이너만 실행 중인지 확인하고 기존 스키마를 초기화한 뒤 SQL 백업을 복원한다. `gunzip`은 일반 사용자 소유 덤프 파일을 `sudo` 없이 읽어 `sudo docker compose`로 전달한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d db
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml exec -T db \
	sh -c 'exec psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"'
gunzip -c "<DB_BACKUP_FILE>" | sudo docker compose --env-file deploy/.env -f deploy/compose.yaml exec -T db \
	sh -c 'exec psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

3. 영상 볼륨의 기존 파일을 비우고 백업 아카이브를 일반 사용자 권한으로 표준 입력에 연결해 복원한 뒤 소유권을 UID/GID `1000:1000`으로 맞춘다. `VOLUME_NAME`은 `COMPOSE_PROJECT_NAME`에 맞춰 조정한다.

```bash
VOLUME_NAME="actor-challenge_media_data"
sudo docker run --rm -i \
	-v "${VOLUME_NAME}:/target" \
	alpine:3.21 \
	sh -c 'find /target -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + && tar -xzf - -C /target && chown -R 1000:1000 /target' \
	< "<MEDIA_BACKUP_FILE>"
```

4. 전체 스택을 시작한다. `db`와 `media-init` 준비가 끝나면 `api`와 `web`이 순서대로 기동한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d
```

5. 상태 확인 절차를 실행하고 웹 화면에서 기존 게임 기록과 영상 재생이 정상인지 점검한다.

## 되돌리기 (롤백)

배포한 버전에 문제가 있으면 직전 정상 커밋으로 되돌린다.

1. `backend/migrations/`에 새 SQL 마이그레이션이 포함되었는지 먼저 확인한다. 마이그레이션은 단방향으로 실행되므로 스키마가 바뀐 상태에서 코드만 이전 버전으로 되돌리면 `api`가 실패할 수 있다.
2. 스키마 변경이 없었다면 이전 커밋을 체크아웃하고 다시 빌드해 실행한다.

```bash
git checkout <이전_커밋_SHA>
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

3. 스키마 변경이 포함된 배포를 되돌려야 한다면 위 복원 절차에 따라 배포 전 백업한 데이터베이스와 영상 볼륨을 먼저 복원한 뒤, 이전 커밋을 체크아웃해 `up -d --build`로 기동한다.
4. 상태 확인 절차로 서비스 정상 동작을 점검한다.
