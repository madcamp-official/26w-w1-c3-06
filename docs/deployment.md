# VM 단일 호스트 배포 가이드

이 문서는 Ubuntu 24.04 x86_64 VM 한 대에서 Docker Compose로 서비스를 배포하고, `systemd` 타이머 기반 자동 배포를 운영하는 절차를 다룬다.

## 운영 환경 전제 및 구성 요약

배포 대상 호스트와 네트워크 전제는 다음과 같다.

| 항목 | 기준 |
| --- | --- |
| 운영체제와 자원 | Ubuntu 24.04 x86_64, 4 vCPU, 3.8 GiB RAM, 스왑 없음 |
| 컨테이너 런타임 | Docker 29, Docker Compose v5 |
| Docker 실행 권한 | 일반 VM 사용자는 `docker` 그룹에 속하지 않으며 비밀번호 없는 `sudo`로 Docker 명령을 실행한다. `./deploy/backup.sh`와 `./deploy/auto-deploy.sh`는 `sudo` 없이 일반 사용자로 실행해 파일 소유자와 권한을 일반 사용자로 유지한다. 직접 `docker` 접근이 거부되면 스크립트가 내부에서 `sudo -n docker`를 사용한다. |
| 외부 진입 경로 | Cloudflare 터널이 HTTPS를 종단하고 HTTP 요청을 `http://127.0.0.1:8080`으로 전달한다. VM은 외부에서 직접 접속할 수 없으므로 자동 배포는 VM이 `origin/main`을 주기적으로 가져오는(pull) 방식으로 동작한다. |
| 공개 도메인 | 기본 주소는 `https://actor-challenge.madcamp-kaist.org`이다. `deploy/Caddyfile`은 도메인을 고정하지 않아 여러 도메인이 같은 원본을 공유할 수 있다. |

`deploy/compose.yaml`에 정의한 서비스, 네트워크, 볼륨, 메모리 상한은 다음과 같다.

| 서비스 | 역할 | 네트워크 | 바인딩 포트 | 볼륨 | 메모리 상한 |
| --- | --- | --- | --- | --- | --- |
| `web` | Caddy 정적 파일 서빙, `/deploy-status.json` 제공 및 `/api` 역프록시 | `edge` | `127.0.0.1:${WEB_PORT:-8080}:80` | `${DEPLOY_STATUS_DIR:-./status}:/srv/deploy-status:ro` | `256M` |
| `api` | Node.js Fastify API 서버 | `edge`, `backend` | 없음 | `media_data` | `768M` |
| `db` | PostgreSQL 16 데이터베이스 | `backend` (`internal: true`) | 없음 | `pg_data` | `1024M` |
| `media-init` | `/app/data/media` 소유권 `1000:1000` 초기화 후 종료 | `none` | 없음 | `media_data` | `64M` |

상시 실행 서비스의 메모리 상한 합계는 2048M이다. 스왑이 없는 3.8 GiB 호스트에서 운영체제, Docker 데몬, 이미지 빌드에 필요한 여유 메모리를 확보하기 위해 상한을 제한한다. `backend` 네트워크는 `internal: true`로 설정해 `db`가 외부 인터넷에 접근하지 못하도록 격리한다.

`deploy/web.Dockerfile`의 `builder` 단계는 `npm run build` 전에 `ENV VITE_API_MODE=server`와 `ENV VITE_SHARE_API=true`를 설정해 배포용 프론트엔드가 실제 서버 API 모드로 빌드되고 게임 기록 링크 및 사진 QR 공유 기능을 활성화하도록 한다. 이 변수들은 빌드 단계에만 적용하며 최종 `web` 런타임 이미지나 `deploy/compose.yaml`, 로컬 개발(`frontend/`)의 기본값에는 영향을 주지 않는다.

## 첫 배포 절차

1. VM에 저장소를 내려받고 `main` 브랜치로 이동한다.

```bash
git clone https://github.com/madcamp-official/26w-w1-c3-06.git ~/actor-challenge
cd ~/actor-challenge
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
| `WEB_IMAGE_TAG` | 선택 | `latest` | `web` 이미지 태그 (`auto-deploy.sh`가 자동 관리) |
| `API_IMAGE_TAG` | 선택 | `latest` | `api` 이미지 태그 (`auto-deploy.sh`가 자동 관리) |
| `DEPLOY_STATUS_DIR` | 선택 | `./status` | `/deploy-status.json`을 저장하고 `web`에 읽기 전용 마운트할 호스트 경로 |
| `WEB_PORT` | 선택 | `8080` | `127.0.0.1`에 바인딩할 호스트 포트 |
| `POSTGRES_USER` | 선택 | `actor_party` | PostgreSQL 사용자 이름 |
| `POSTGRES_DB` | 선택 | `actor_party` | PostgreSQL 데이터베이스 이름 |
| `POSTGRES_PASSWORD` | 필수 | 없음 | `openssl rand -hex 24` 출력값 |
| `MEDIA_URL_SECRET` | 필수 | 없음 | 32자 이상, `openssl rand -hex 32` 출력값 |
| `SCORER` | 선택 | `mock` | 채점기 구현체 (`mock` 또는 `gemini`) |
| `GEMINI_API_KEY` | 조건부 필수 | 없음 | `SCORER=gemini`일 때 필수인 Gemini API 키 |
| `GEMINI_MODEL` | 선택 | `gemini-4-hydrogen` | `SCORER=gemini`일 때 사용할 Gemini 모델 ID |
| `GEMINI_SAMPLES` | 선택 | `1` | `SCORER=gemini`일 때 연기 1건당 동시 채점 샘플 수 (`1` 또는 `3`) |
| `PUBLIC_LEADERBOARD_INCLUDE_MOCK` | 선택 | `false` | 모의 채점 결과 공개 여부 (`true` 또는 `false`) |
| `DAILY_SCORING_LIMIT` | 선택 | `500` | UTC 일일 최대 채점 횟수 (1 이상 정수) |

5. 이미지를 빌드하고 스택을 백그라운드로 실행한다.

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

## 자동 배포 (`deploy/auto-deploy.sh`)

> [!CAUTION]
> `main` 브랜치에 커밋을 머지할 수 있는 사람은 VM에서 실행되는 애플리케이션 코드와 배포 스크립트(`deploy/auto-deploy.sh`, `deploy/compose.yaml`, `backend/`, `frontend/`)를 바꿀 수 있다. GitHub 저장소에서 `main` 브랜치 직접 push를 막고 PR 리뷰와 머지 권한을 운영 담당자로 제한한다.

### 동작 방식

`deploy/auto-deploy.sh`는 빌드나 실행에 실패해도 기존 버전이 계속 서비스되도록 다음 순서로 동작한다.

1. **중복 실행 방지와 프로젝트 격리**: `STATE_DIR` 안의 잠금 파일에 `flock`을 건다. 이전 배포가 실행 중이면 출력 없이 정상 종료(`0`)한다. 이어서 `STATE_DIR/binding.env`와 실행 중인 Docker 프로젝트의 `working_dir` 라벨을 확인해 경로나 `COMPOSE_PROJECT_NAME`을 잘못 지정했을 때 운영 환경을 건드리지 않고 중단한다.
2. **중단 복구**: 이전 실행이 교체 도중 강제 종료되거나 VM이 재부팅되어 `tx.env`가 남아 있으면 먼저 일관된 상태로 회복한다. 새 버전 컨테이너가 이미 떠서 헬스체크를 통과한 상태면 상태를 확정하고, 절반만 반영된 상태면 이전 커밋과 `rollback.env`로 자동 되돌린다.
3. **변경 확인과 재시도 제한**: `origin/main`을 fetch한다. 네트워크 문제로 fetch만 실패한 경우는 실패 횟수에 포함하지 않는다. 대상 커밋이 마지막 배포 성공 커밋과 같으면 아무 출력 없이 정상 종료한다. 같은 커밋이 반복 실패하면 대기 시간(기본 300초, 900초)을 늘려 최대 3번까지만 시도하고, 새 커밋이 머지되면 즉시 다시 시도한다.
4. **작업 트리 검사**: 현재 브랜치가 `DEPLOY_BRANCH`(`main`)인지, 추적 파일에 로컬 수정이 없는지, 대상 커밋이 fast-forward인지 확인한다. 하나라도 어긋나면 배포하지 않고 오류로 기록한다.
5. **임시 worktree 검증과 순차 빌드**: 실행 중인 체크아웃을 건드리지 않도록 `STATE_DIR/worktree`에 대상 커밋을 detached worktree로 연다. `deploy/*.sh`의 `bash -n`과 `docker compose config -q`를 검사하며, `compose config`의 표준 출력은 비밀 값이 포함되므로 즉시 버린다. 이미지 태그는 커밋 해시가 아니라 각 이미지의 입력 내용 해시로 정한다.
   - `api`: `backend/` 트리
   - `web`: `frontend/` 트리, `deploy/web.Dockerfile`, `deploy/web.Dockerfile.dockerignore`, `deploy/Caddyfile`
   내용이 같은 이미지는 다시 빌드하지 않고 컨테이너도 재시작하지 않는다. 프론트엔드만 바뀐 머지는 `web`만 다시 빌드하고 교체하므로 `api`가 끊기지 않는다. 문서만 바뀐 머지는 체크아웃만 fast-forward하고 컨테이너와 DB를 건드리지 않는다. 스왑 없는 3.8 GiB 메모리 제약을 고려해 `web`과 `api`는 동시에 빌드하지 않고 순차적으로 빌드한다. 빌드가 끝나거나 실패하면 worktree를 즉시 정리한다.
6. **배포 직전 DB 백업**: 컨테이너가 바뀌는 배포라면 교체 직전에 `deploy/backup.sh`로 DB를 백업한다. 백업이 실패하면 체크아웃과 컨테이너를 건드리지 않고 배포를 중단한다.
7. **원자적 교체와 헬스체크**: 롤백 스냅샷(`tx.env`, `rollback.env`)을 기록한 뒤 체크아웃을 fast-forward하고, `WEB_IMAGE_TAG`와 `API_IMAGE_TAG`를 `deploy/.env`에 원자적으로 기록한다(`600` 권한과 기존 값 유지). 이어서 `up -d --no-build --wait`로 컨테이너를 교체하고 `http://127.0.0.1:${WEB_PORT}/`와 `/api/health`를 확인한다.
8. **자동 되돌리기**: 교체나 헬스체크가 실패하면 이전 커밋, 이전 `deploy/.env`, 이전 이미지로 되돌린 뒤 헬스체크를 다시 확인한다. 태그 기능이 없는 이전 `deploy/compose.yaml`(`:latest`)에서 올라오는 첫 배포에서도 되돌리기가 동작한다. DB는 그사이 저장된 기록이 사라질 수 있으므로 자동으로 복원하지 않는다.
9. **정리**: 배포가 끝나면 실행 중인 이미지와 직전 롤백 이미지를 유지한 채 이 프로젝트의 오래된 이미지(`*-web`, `*-api`)와 `BUILD_CACHE_MAX_SPACE`(기본 `2GB`)를 넘는 빌드 캐시만 정리한다. 다른 프로젝트의 이미지와 볼륨은 지우지 않으며 `down -v`와 `volume prune`을 사용하지 않는다.

### 환경 변수 재정의

시험용 환경에서 운영에 영향을 주지 않고 전체 흐름을 검증할 때 아래 환경 변수를 바꿀 수 있다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `REPO_DIR` | 스크립트 상위 디렉터리 | git 저장소 루트 경로 |
| `COMPOSE_FILE` | `${REPO_DIR}/deploy/compose.yaml` | Compose 파일 경로 (`REPO_DIR` 내부) |
| `ENV_FILE` | `${REPO_DIR}/deploy/.env` | 환경 변수 파일 경로 |
| `STATE_DIR` | `${HOME}/.local/state/actor-challenge-deploy/${PROJECT_NAME}` | 잠금, 상태, 트랜잭션, 임시 worktree 디렉터리 (`700`) |
| `DEPLOY_STATUS_DIR` | `ENV_FILE`의 `DEPLOY_STATUS_DIR` 또는 `deploy/status` | `/deploy-status.json` 출력 디렉터리 |
| `BACKUP_DIR` | `${HOME}/backups/${PROJECT_NAME}` | `backup.sh` 백업 디렉터리 |
| `DEPLOY_REMOTE` | `origin` | 원격 저장소 이름 |
| `DEPLOY_BRANCH` | `main` | 추적할 브랜치 이름 |
| `MAX_ATTEMPTS` | `3` | 같은 커밋 최대 시도 횟수 |
| `RETRY_BACKOFF_SECONDS` | `300,900` | 실패 후 재시도 대기 간격(초, 쉼표 구분) |
| `BUILD_CACHE_MAX_SPACE` | `2GB` | 빌드 캐시 유지 상한 |

### systemd 설치 절차

`deploy/systemd/`의 유닛 파일에는 계정명과 경로가 고정되어 있지 않다. 설치할 때 현재 VM의 일반 계정과 저장소 절대 경로로 치환해 `/etc/systemd/system/`에 배치한다. `NoNewPrivileges`는 `sudo -n docker`를 막으므로 설정하지 않는다.

```bash
DEPLOY_USER="$(id -un)"
REPO_DIR="$(pwd -P)"

sed \
  -e "s|__DEPLOY_USER__|${DEPLOY_USER}|g" \
  -e "s|__REPO_DIR__|${REPO_DIR}|g" \
  deploy/systemd/actor-challenge-deploy.service \
  | sudo tee /etc/systemd/system/actor-challenge-deploy.service >/dev/null

sudo cp deploy/systemd/actor-challenge-deploy.timer /etc/systemd/system/actor-challenge-deploy.timer
sudo systemctl daemon-reload
sudo systemctl enable --now actor-challenge-deploy.timer
```

타이머 설정은 다음과 같다.

- `OnUnitInactiveSec=90s`: 이전 실행이 끝난 시점부터 90초 뒤에 다음 실행을 시작한다.
- `OnBootSec=90s` 및 `WantedBy=timers.target`: VM 재부팅 뒤에도 로그인 없이 자동으로 재개한다.
- `TimeoutStartSec=20m`: 3.8 GiB VM에서 프론트엔드와 백엔드를 순차 빌드해도 중간에 끊기지 않는다.

### 배포 상태와 로그 확인

1. **공개 배포 상태 확인 (`/deploy-status.json`)**

프론트엔드 개발자나 운영자는 VM에 접속하지 않고도 브라우저나 `curl`로 반영 여부를 확인할 수 있다.

```bash
curl -fsS http://127.0.0.1:8080/deploy-status.json
```

응답 예시는 다음과 같다.

```json
{
  "status": "deployed",
  "deployedCommit": "0123456789abcdef0123456789abcdef01234567",
  "lastAttemptedCommit": "0123456789abcdef0123456789abcdef01234567",
  "updatedAt": "2027-01-01T08:00:00Z",
  "lastDeployedAt": "2027-01-01T08:00:00Z"
}
```

- `status` 값은 `building`, `deploying`, `deployed`, `failed`, `degraded` 중 하나다.
- 오류 원문, 파일 경로, 비밀 값은 기록하지 않는다.
- 파일은 `deploy/status/deploy-status.json`에 원자적으로 갱신되며 저장소에 추적되지 않는다. Caddy가 디렉터리를 읽기 전용 바인드 마운트로 서빙하므로 상태가 바뀔 때 컨테이너를 재시작하지 않는다.
- 응답 헤더는 `Cache-Control: no-cache, no-store, must-revalidate`를 포함하며, 상태 파일이 아직 없으면 `index.html`이 아닌 HTTP `404`를 반환한다.

2. **GitHub Actions와 Deployments에서 확인**

`main`에 커밋이 머지되면 `.github/workflows/deploy-status.yml` (`Deploy Status`) 워크플로가 자동 실행된다. 워크플로는 VM에 접속하지 않고 공개 주소(`https://actor-challenge.madcamp-kaist.org/deploy-status.json`)만 약 10초 간격으로 읽으며 `contents: read` 권한만 사용한다.

- **확인 위치**: GitHub 저장소의 **Actions** 탭, `main` 커밋 옆 체크 표시, 저장소 **Deployments (`production`)** 메뉴에서 진행 단계와 결과를 확인할 수 있다.
- **단계 표시**: `VM이 커밋을 확인할 때까지 대기`, `이미지 빌드`, `컨테이너 교체와 상태 확인` 3단계로 구분되며, 문서만 바뀐 커밋처럼 중간 단계가 짧아 생략돼도 정상 통과한다. 실행이 끝나면 Job Summary에 상태, 이번 커밋, 배포된 커밋, 시각, 게임 주소 표가 남는다.
- **연속 머지 처리**: 새 커밋이 연달아 머지되면 이전 실행은 자동 취소된다. 더 새로운 커밋이 먼저 시도되어 이번 커밋을 건너뛴 경우에도 실패로 표시하지 않고 건너뛰었다는 안내를 남긴다.
- **실패 구분과 재시도 갱신**: `failed`는 기존 버전이 계속 서비스 중인 실패다. VM이 같은 커밋을 최대 3회까지 자동 재시도하므로, 이후 재시도에서 성공했다면 실패한 워크플로를 **Re-run**해 표시를 갱신한다. `degraded`는 자동 되돌리기까지 실패한 상태이므로 즉시 VM 컨테이너와 로그를 점검한다.
- **시간 초과**: 전체 제한 시간은 25분이다. 초과하면 마지막으로 읽은 상태와 함께 VM의 `actor-challenge-deploy.timer` 점검을 안내하며 실패한다.

3. **타이머와 실행 로그 확인**

```bash
systemctl list-timers actor-challenge-deploy.timer
systemctl status actor-challenge-deploy.service --no-pager
journalctl -u actor-challenge-deploy.service -n 100 --no-pager
```

실시간으로 배포 과정을 보려면 `-f`를 붙인다.

```bash
journalctl -u actor-challenge-deploy.service -f
```

### 자동 배포 일시 중지와 재개

작업 중 자동 배포를 멈추려면 타이머를 중지하고, 이미 실행 중인 배포가 끝날 때까지 기다린다.

```bash
sudo systemctl stop actor-challenge-deploy.timer
systemctl is-active actor-challenge-deploy.service || true
```

`systemctl is-active` 출력이 `inactive` 또는 `failed`가 될 때까지 기다린 뒤 수동 작업을 진행한다. 작업이 끝나면 타이머를 다시 시작한다.

```bash
sudo systemctl start actor-challenge-deploy.timer
```

재부팅 후에도 계속 꺼 두려면 `disable --now`, 다시 영구 활성화하려면 `enable --now`를 사용한다.

### 자동 배포가 실패했을 때 할 일

1. `/deploy-status.json`에서 `status`, `deployedCommit`, `lastAttemptedCommit`을 확인한다.
   - `status`가 `failed`이고 `deployedCommit`이 이전 커밋이면 기존 버전이 정상 서비스 중이다.
   - `status`가 `degraded`이면 자동 되돌리기까지 실패한 상태다. 즉시 타이머를 중지하고 컨테이너와 로그를 점검한다.
2. `journalctl -u actor-challenge-deploy.service -n 200 --no-pager`에서 실패 단계(git, `bash -n`, `compose config`, 이미지 빌드, DB 백업, `up -d --wait`, 헬스체크)를 확인한다.
3. 코드나 설정 문제라면 수정 커밋을 `main`에 머지한다. 새 커밋이 감지되면 이전 커밋의 재시도 제한을 초기화하고 즉시 배포한다.
4. 일시적 장애(외부 레지스트리 오류 등)나 로컬 정리 뒤에 같은 커밋을 바로 다시 시도하려면 일반 계정으로 `--retry`를 실행한다.

```bash
./deploy/auto-deploy.sh --retry
```

5. `degraded` 상태가 이어지면 타이머를 중지한 뒤 아래 "되돌리기 (롤백)"의 긴급 수동 절차로 복구한다.

### 환경 변수(`deploy/.env`)만 변경해 반영하기

코드 커밋은 그대로 두고 VM의 `deploy/.env` 값만 수정했을 때는 `docker compose`를 직접 실행하지 말고 일반 계정으로 `--apply-env`를 사용한다.

```bash
./deploy/auto-deploy.sh --apply-env
```

- 자동 배포 타이머와 같은 `flock` 잠금을 공유하므로 동시 실행 충돌을 막는다. 타이머가 배포 중이면 오류 메시지를 출력하고 종료하므로, 배포가 끝난 뒤 다시 실행한다.
- 원격 fetch, 커밋 변경, 이미지 빌드, DB 백업 없이 현재 커밋과 현재 이미지 그대로 `compose config -q` 검증 뒤 `up -d --no-build --wait`와 헬스체크(`/`, `/api/health`)를 실행한다. 환경 변수가 바뀐 서비스만 재시작된다.
- 검증·실행·헬스체크 중 하나라도 실패하면 마지막으로 정상 동작한 `.env`(`STATE_DIR/last-good.env`)로 자동 되돌리고 컨테이너를 복구한다. 이때 사용자가 수정한 파일은 덮어써 잃지 않도록 `deploy/.env.failed.<UTC시각>`(권한 `600`, `.gitignore` 제외 대상)으로 별도 보존하고 경로를 출력한다.
- 이후 일반 자동 배포가 `WEB_IMAGE_TAG`와 `API_IMAGE_TAG`를 갱신할 때도 `deploy/.env`의 다른 값은 그대로 유지된다.

## 운영용과 시험용 분리 실행

같은 VM에서 운영 환경과 시험 환경을 동시에 실행하려면 `COMPOSE_PROJECT_NAME`, `WEB_PORT`, `DEPLOY_STATUS_DIR`이 다른 별도 환경 변수 파일과 별도 체크아웃을 사용한다. `deploy/compose.yaml`은 고정 컨테이너명과 고정 볼륨명을 두지 않으므로 프로젝트 이름만 바꾸면 컨테이너, 네트워크, 볼륨이 분리된다.

1. 시험용 환경 변수 파일을 만들고 권한을 제한한다.

```bash
cp deploy/.env.example deploy/.env.staging
chmod 600 deploy/.env.staging
```

2. `deploy/.env.staging`에 운영용과 겹치지 않는 값을 입력한다.

- `COMPOSE_PROJECT_NAME=actor-challenge-staging`
- `WEB_PORT=8081`
- `DEPLOY_STATUS_DIR=./status-staging`
- `POSTGRES_PASSWORD`, `MEDIA_URL_SECRET`은 운영용과 별도로 새로 생성한다.

3. 별도 환경 변수 파일로 시험 스택을 실행한다.

```bash
mkdir -p deploy/status-staging
sudo docker compose --env-file deploy/.env.staging -f deploy/compose.yaml up -d --build
```

시험용 별도 저장소에서 자동 배포 전체 흐름을 시험할 때는 `REPO_DIR`, `ENV_FILE`, `STATE_DIR`, `DEPLOY_BRANCH`, `RETRY_BACKOFF_SECONDS`를 명시해 운영 상태 폴더와 완전히 분리한다.

```bash
REPO_DIR="${HOME}/actor-challenge-staging" \
ENV_FILE="${HOME}/actor-challenge-staging/deploy/.env.staging" \
STATE_DIR="${HOME}/.local/state/actor-challenge-deploy/actor-challenge-staging" \
DEPLOY_BRANCH=feature/auto-deploy \
RETRY_BACKOFF_SECONDS="10,20" \
"${HOME}/actor-challenge-staging/deploy/auto-deploy.sh"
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

4. 루트, SPA 경로, 없는 에셋 경로, `/deploy-status.json`의 캐시 헤더와 보안 헤더를 확인한다.

```bash
curl -i http://127.0.0.1:8080/
curl -i http://127.0.0.1:8080/play
curl -i http://127.0.0.1:8080/assets/missing.js
curl -i http://127.0.0.1:8080/deploy-status.json
```

확인 항목은 다음과 같다.

- `/`와 `/play`는 `200 OK`와 `Cache-Control: no-cache, no-store, must-revalidate`를 반환한다.
- `/deploy-status.json`은 상태 파일이 있을 때 `200 OK` JSON과 `Cache-Control: no-cache, no-store, must-revalidate`를 반환하고, 파일이 없을 때는 `index.html`이 아닌 `404 Not Found`와 `Cache-Control: no-cache, no-store, must-revalidate`를 반환한다.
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

## 수동 배포 절차

> [!WARNING]
> 자동 배포 타이머가 켜진 상태에서 기존 수동 명령(`git pull`, `git checkout`, `sudo docker compose ... up -d --build`)을 바로 실행하면 다음 충돌이 생긴다.
> - **동시 실행 경합**: 타이머가 실행한 `auto-deploy.sh`와 수동 명령이 같은 체크아웃과 컨테이너를 동시에 변경한다.
> - **자동 덮어쓰기와 브랜치 오류**: 수동으로 이전 커밋을 체크아웃하거나 파일을 수정하면 90초 뒤 타이머가 `origin/main`으로 덮어쓰거나, detached HEAD 및 추적 파일 수정 감지로 자동 배포가 실패 상태에 빠진다.
> - **롤백 태그 덮어쓰기**: `deploy/.env`에 `WEB_IMAGE_TAG`와 `API_IMAGE_TAG`가 남아 있는 상태에서 `up -d --build`를 실행하면 기존 해시 태그 이미지가 덮어쓰여 자동 롤백 기준 이미지가 손상된다.

### 권장 수동 배포 (자동 배포와 호환)

평소에는 `main`에 머지하면 90초 안에 자동 반영된다. 90초를 기다리지 않고 지금 바로 배포하려면 일반 계정으로 `auto-deploy.sh`를 직접 실행한다(`flock`이 타이머와 충돌을 막는다).

```bash
./deploy/auto-deploy.sh --retry
```

### 타이머를 멈추고 직접 수동 배포해야 할 때

1. 자동 배포 타이머를 중지하고 실행 중인 배포가 끝날 때까지 기다린다.

```bash
sudo systemctl stop actor-challenge-deploy.timer
systemctl is-active actor-challenge-deploy.service || true
```

2. 변경을 반영하기 전에 데이터베이스를 백업한다. 스키마 변경이나 큰 업데이트라면 영상 볼륨도 함께 백업한다.

```bash
./deploy/backup.sh
```

3. 최신 커밋을 내려받는다.

```bash
git pull --ff-only
```

4. `deploy/.env`에서 `WEB_IMAGE_TAG`와 `API_IMAGE_TAG` 값을 비워 `:latest` 태그로 빌드되도록 한 뒤 컨테이너를 교체한다(기존 해시 태그 이미지 보존).

```bash
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

5. 상태 확인 절차를 실행해 `ps`, `/api/health`, 정적 페이지 응답을 점검한다.
6. 자동 배포를 다시 켜려면 타이머를 시작한다. 다음 주기에 `auto-deploy.sh`가 현재 `origin/main` 커밋에 맞는 내용 기반 태그를 기록하고 상태를 맞춘다.

```bash
sudo systemctl start actor-challenge-deploy.timer
```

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
0 3 * * * /path/to/actor-challenge/deploy/backup.sh >> "$HOME/backups/actor-challenge/backup.log" 2>&1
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

자동 배포 타이머가 켜져 있다면 복원 중 컨테이너가 재시작되지 않도록 먼저 `sudo systemctl stop actor-challenge-deploy.timer`로 중지한다. `<DB_BACKUP_FILE>`은 복원할 `db-*.sql.gz` 경로로, `<MEDIA_BACKUP_FILE>`은 복원할 `media-*.tar.gz` 경로로 바꿔 실행한다.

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

5. 상태 확인 절차를 실행하고 웹 화면에서 기존 게임 기록과 영상 재생이 정상인지 점검한다. 완료 후 필요하면 자동 배포 타이머를 다시 시작한다.

## 되돌리기 (롤백)

배포한 버전에 문제가 있으면 먼저 `backend/migrations/`에 새 SQL 마이그레이션이 포함되었는지 확인한다. 마이그레이션은 단방향으로 실행되므로 스키마가 바뀐 상태에서 코드만 이전 버전으로 되돌리면 `api`가 실패할 수 있다.

### 표준 되돌리기 (자동 배포 유지, 권장)

스키마 변경이 없었다면 VM에서 체크아웃을 직접 되돌리지 말고 `main` 브랜치에 `git revert` 커밋을 머지한다. 자동 배포가 새 `revert` 커밋을 감지해 백업, 빌드, 교체, 상태 갱신을 정상 절차대로 수행한다.

### 긴급 수동 되돌리기 (VM 직접 조작)

즉시 되돌려야 하거나 `degraded` 상태라면 자동 배포 타이머를 먼저 멈춘 뒤 작업한다.

1. 자동 배포 타이머를 중지하고 실행 중인 배포 종료를 기다린다.

```bash
sudo systemctl stop actor-challenge-deploy.timer
systemctl is-active actor-challenge-deploy.service || true
```

2. 스키마 변경이 포함된 배포를 되돌려야 한다면 위 "데이터베이스와 영상 복원 절차"에 따라 배포 직전 백업한 데이터베이스와 영상 볼륨을 먼저 복원한다.
3. 이전 커밋을 체크아웃하고 `deploy/.env`의 `WEB_IMAGE_TAG`와 `API_IMAGE_TAG`를 비운 뒤 다시 빌드해 실행한다.

```bash
git checkout <이전_커밋_SHA>
sudo docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
```

4. 상태 확인 절차로 서비스 정상 동작을 점검한다.
5. `main` 브랜치에 `git revert` 커밋이 머지되면 VM 체크아웃을 다시 `main` 브랜치로 되돌린 뒤 자동 배포 타이머를 재개한다.

```bash
git checkout main
git pull --ff-only
sudo systemctl start actor-challenge-deploy.timer
```
