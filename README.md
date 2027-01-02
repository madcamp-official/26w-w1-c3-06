# 26w-w1-c3-06

## 공통과제 I : 웹 기반 프로젝트 (2인 1팀)

**목적:** 공통 과제를 함께 수행하며 웹 개발의 전체 흐름을 빠르게 익히고 협업에 적응하기

**결과물:** 기획부터 배포까지 완료된 웹 서비스와 관련 문서 일체

---

## 팀원

| 이름 | 학교 | GitHub | 역할 |
|---|---|---|---|
| 이수빈 | 이화여자대학교 | sarasoobin | 기획 |
| 이정우 | GIST | crown-3 | 디자인 |

---

## 기획안

### 누가 배우가 될 상인가?

- **주제:** 같은 대사를 네 가지 감정으로 연기하고, AI가 매긴 점수로 겨루는 웹 파티 게임
- **목적:** 릴스에서 유행한 '한 대사를 여러 감정으로 말하기' 챌린지에 점수와 순위를 더해, 회식이나 모임에서 컴퓨터 한 대로 바로 즐길 수 있게 한다.
- **핵심 기능:**
  - **대사·감정 뽑기:** 슬롯머신으로 대사 1개와 감정 4개를 결정
  - **자동 진행과 녹화:** 순서 안내부터 녹화까지 버튼 없이 진행
  - **AI 채점:** 표정과 목소리를 함께 분석해 점수와 한줄평 제공
  - **결과 발표:** 라운드마다 영상과 등수를 공개하고, 마지막에 종합 1위와 최고의 연기 발표
  - **리더보드:** 이 컴퓨터의 기록과 전체 사용자의 기록을 점수순으로 비교
- **예상 사용자:** 친구, 동아리, 팀처럼 한자리에 모인 2~4명의 그룹
- **팀원별 역할:** 이수빈(기획), 이정우(디자인)
<!-- TODO: 개발 담당 나누기 -->

### 게임 규칙

1. 참가자 모두 녹화·AI 분석·저장·공개에 동의하고, 배우 2~4명의 이름을 입력한다.
2. 슬롯머신을 돌려 대사 1개와 감정 4개를 뽑는다. 5초 동안 준비하면 게임이 자동으로 시작된다.
3. 감정 하나가 한 라운드이며, 모두 4라운드를 진행한다.
4. 라운드마다 한 명씩 대사 길이에 따라 3~5초간 연기한다. 연기하기 전에 자리를 바꾸고 준비하는 시간은 첫 배우를 포함해 3초다.
5. 라운드가 바뀌면 연기 순서가 한 명씩 밀린다.
6. 라운드가 끝날 때마다 모든 배우의 영상, 점수, 등수를 함께 공개한다.

| 채점 항목 | 배점 | 보는 것 |
|---|---|---|
| 표정 | 50 | 제시 감정이 얼굴에 드러나는 정도 |
| 목소리 | 30 | 떨림, 억양, 세기, 속도 |
| 종합 연기력 | 20 | 표정과 목소리의 어울림, 몰입도 |

연기 한 번은 100점 만점이고, 종합 점수는 감정 4개의 점수를 더한 400점 만점이다. 한 게임에서 종합 점수가 같으면 공동 순위로 한다. 예를 들어 1위가 두 명이면 다음은 3위다.

### 개발 일정

| 날짜 | 목표 |
|---|---|
| Day 1 | 화면 설계, DB 구조, AI 채점 테스트 |
| Day 2 | 이용 동의, 게임 설정, 카메라 확인, 대사·감정 뽑기 |
| Day 3 | 라운드 진행, 자동 녹화, 영상 업로드 |
| Day 4 | AI 채점 연결, 라운드 리뷰 |
| Day 5 | 배우별 연기 결과, 종합 1위, 최고의 연기, 게임 저장 |
| Day 6 | 리더보드, 기록 상세, 배포 |
| Day 7 | 실제 플레이 테스트, 수정, 발표 준비 |

---

## 기능 명세서

| 기능 | 설명 | 우선순위 |
|---|---|---|
| 이용 동의 | 녹화·AI 분석·저장·공개 내용을 읽고 체크해야 진행된다. 새로고침하면 다시 묻는다 | 필수 |
| 게임 설정 | 인원수 2~4명을 정하고 배우 이름을 입력한다 | 필수 |
| 카메라 확인 | 카메라와 마이크가 잘 잡히는지 확인한다. 차단되면 어느 장치가 문제인지와 허용 방법을 안내한다 | 필수 |
| 대사·감정 뽑기 | 슬롯머신으로 대사 57개, 감정 62개 중 대사 1개와 서로 다른 감정 4개를 뽑는다 | 필수 |
| 반복 방지 | 한 번 나온 대사와 감정은 목록을 모두 쓸 때까지 다시 나오지 않는다 | 필수 |
| 연기 순서 | 라운드 시작 전에 감정과 순서를 3초간 보여주고, 라운드마다 순서를 한 명씩 민다 | 필수 |
| 자동 녹화 | 버튼 없이 영상과 음성을 녹화하고, 녹화 시간은 공백과 문장부호를 뺀 대사 글자 수로 정한다(5자 이하 3초, 6~9자 4초, 10자 이상 5초). 첫 배우를 포함해 연기 전에 3초간 준비 화면을 보여준다 | 필수 |
| AI 채점 | 다른 배우가 연기하는 동안 표정 50, 목소리 30, 종합 연기력 20으로 채점하고 한줄평을 쓴다. 라운드가 끝나고 12초 안에 점수가 오지 않으면 채점 실패로 표시하고 넘어간 뒤, 게임을 하는 동안 다시 보내고 채점한다 | 필수 |
| 라운드 리뷰 | 모든 배우의 영상을 동시에 재생하며 점수와 등수를 5초간 보여준다 | 필수 |
| 배우별 연기 결과 | 배우마다 감정 4개의 점수, AI 한줄평, 종합 점수를 보여준다 | 필수 |
| 종합 1위 | 우승자와 전체 순위를 발표한다 | 필수 |
| 최고의 연기 | 점수가 가장 높은 연기 영상을 반복 재생한다 | 필수 |
| 한 번 더 하기 | 이름을 다시 입력하지 않고 새 대사와 감정으로 시작한다 | 필수 |
| 게임 저장 | 4라운드를 모두 마치면 점수와 영상을 자동으로 저장한다 | 필수 |
| 리더보드 | 이 컴퓨터와 전체 탭에서 기록을 종합 점수순으로 본다 | 필수 |
| 기록 상세 | 이 컴퓨터에서 한 게임의 점수, 한줄평, 영상을 다시 본다 | 필수 |
| 기록 삭제 | 한 번 더 확인한 뒤 게임 한 판의 기록과 영상을 모두 지운다 | 필수 |
| 감정 섞어 뽑기 | 비슷한 감정이 한 게임에 같이 나오지 않게 섞는다 | 선택 |
| 실시간 표정 효과 | 연기하는 동안 표정에 반응하는 화면 효과를 보여준다 | 선택 |
| 칭호 | 오늘의 주연상, 갸루 장인, 발연기상 같은 칭호를 준다 | 선택 |
| 결과 공유 | 결과 화면을 다른 사람에게 공유한다 | 선택 |

---

## IA 및 화면 설계서

페이지는 12개이며 1280×832 가로 화면을 기준으로 한다.

### 서비스 구조 (IA)

![페이지 이동 흐름](docs/images/00-flow.png)

라운드 진행과 라운드 리뷰는 감정이 바뀔 때마다 반복되어 모두 4라운드를 진행한다.

### 페이지별 화면 설계

| 페이지 | 주요 UI 요소 | 사용자 행동 | 비고 |
|---|---|---|---|
| 메인 | 3D 게임 제목, 게임 시작, 리더보드 | 새로 게임을 할지, 지난 기록을 볼지 고른다 | `/`<br>Figma: [01](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-15) |
| 이용 동의 | 녹화·AI 분석·저장·공개 설명, 동의 체크박스 | 설명을 읽고 체크한 뒤 다음을 누른다 | 메인 위의 창<br>Figma: [01-1](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=46-4501), [01-2](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=46-4756) |
| 게임 설정 | 인원수, 배우 이름 칸 | 인원수를 정하고 이름을 입력한다 | 메인 위의 창<br>Figma: [02](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-70), [E1](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-476) |
| 카메라 확인 | 카메라 미리보기, 마이크 입력 크기 | 얼굴이 가운데에 들어오고 소리가 잡히는지 확인한다. 화면 가운데를 정사각형으로 확대해 보이는 만큼만 녹화한다 | `/setup/camera`<br>Figma: [03](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-157), [E2](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-559) |
| 대사·감정 뽑기 | 슬롯머신, 5초 카운트다운 | 돌리기를 누르고 결과를 보며 준비한다 | `/play/draw`<br>Figma: [04](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-231), [07](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=17-421) |
| 라운드 진행 | 대사, 감정, 카메라, 연기 순서, 남은 시간 | 3초 안에 자리를 잡고 3~5초간 연기한다 | `/play/round`, 버튼 없음<br>Figma: [08](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-377), [11](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-552), [13](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-746), [18](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1006), [E3](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1264) |
| 라운드 리뷰 | 모든 배우의 영상, 점수, 등수 | 영상을 함께 보며 점수를 확인한다 | `/play/review`, 5초 뒤 자동 이동<br>Figma: [12](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-646), [E4](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1338) |
| 배우별 연기 결과 | 배우별 카드, 감정별 점수, AI 한줄평, 종합 점수 | 배우마다 점수와 이유를 확인한다 | `/result`<br>Figma: [19](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1094) |
| 종합 1위 | 우승자 영상, 종합 점수, 나머지 순위 | 우승자와 전체 순위를 확인한다 | `/result/winner`<br>Figma: [20](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1176), [E5](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1419) |
| 최고의 연기 | 최고 점수 영상, 대사, 배우, 점수 | 영상을 보고 한 판 더 할지 고른다 | `/result/best`<br>Figma: [21](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=18-1229) |
| 리더보드 | 이 컴퓨터·전체 탭, 1~3위 시상대, 순위 목록 | 함께한 사람들, 전체 사용자와 순위를 비교한다 | `/leaderboard`<br>Figma: [22](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=42-3070), [22-1](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=46-5021), [25](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=42-3640) |
| 기록 상세 | 대사, 날짜, 배우 카드, 연기 영상, 삭제 | 지난 점수와 영상을 보거나 지운다 | `/leaderboard/[id]`, 이 컴퓨터의 기록만<br>Figma: [23](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=42-3444), [24](https://www.figma.com/design/kwM4hkMyHinpneVDaKbkJH/Untitled?node-id=42-3560) |

<details>
<summary>와이어프레임 보기</summary>

배치를 보여주는 약식 그림이다. 그림 속 이름, 점수, 날짜는 모두 예시다.

**1. 메인**

![메인 화면](docs/images/01-main.png)

**2. 이용 동의**

![이용 동의 화면](docs/images/02-consent.png)

**3. 게임 설정**

![게임 설정 화면](docs/images/03-setup.png)

**4. 카메라 확인**

![카메라 확인 화면](docs/images/04-camera.png)

**5. 대사·감정 뽑기**

![대사·감정 뽑기 화면](docs/images/05-draw-before.png)

![대사·감정 뽑기 화면](docs/images/05-draw-after.png)

**6. 라운드 진행**

![라운드 진행 화면](docs/images/06-round-intro.png)

![라운드 진행 화면](docs/images/06-round-record.png)

**7. 라운드 리뷰**

![라운드 리뷰 화면](docs/images/07-review.png)

**8. 배우별 연기 결과**

![배우별 연기 결과 화면](docs/images/08-actor-result.png)

**9. 종합 1위**

![종합 1위 화면](docs/images/09-winner.png)

**10. 최고의 연기**

![최고의 연기 화면](docs/images/10-best.png)

**11. 리더보드**

![리더보드 화면](docs/images/11-leaderboard.png)

**12. 기록 상세**

![기록 상세 화면](docs/images/12-record-detail.png)

</details>

---

## DB 스키마

```mermaid
erDiagram
    games ||--|{ players : "참가"
    players ||--o{ performances : "연기"

    games {
        uuid id PK
        uuid client_id
        text line
        text_array emotions
        text status
        timestamptz created_at
        timestamptz completed_at
    }
    players {
        uuid id PK
        uuid game_id FK
        text name
        int total_score
        int final_rank
    }
    performances {
        uuid id PK
        uuid player_id FK
        int round_no
        int play_order
        int face_score
        int voice_score
        int acting_score
        int score
        text comment
        text video_path
        text status
    }
```

### 테이블 목록

| 테이블명 | 설명 |
|---|---|
| `games` | 게임 한 판. 대사, 감정 4개, 진행 상태, 게임을 한 컴퓨터의 번호 |
| `players` | 게임에 참가한 배우와 종합 점수. 리더보드의 기록 하나가 이 테이블의 한 줄 |
| `performances` | 연기 한 번의 항목별 점수, AI 한줄평, 영상 위치 |

대사 57개와 감정 62개는 바뀔 일이 적어 DB 대신 코드에 목록으로 둔다. 영상 파일은 Supabase Storage의 비공개 저장소에 두고 DB에는 위치만 남긴다.

### 데이터 공개 범위

| 데이터 | 저장 위치 | 볼 수 있는 사람 |
|---|---|---|
| 배우 이름, 점수, 대사, 날짜 | 서버 | 모든 사용자 |
| 연기 영상, AI 한줄평 | 서버 | 그 게임을 한 컴퓨터의 사용자 |
| 컴퓨터를 구분하는 번호 | 브라우저와 서버 | 공개하지 않음 |
| 동의 여부 | 페이지의 메모리 | 공개하지 않음 |

<!-- TODO: 서버에 저장한 영상을 언제까지 보관할지 정하기 -->

### 주요 테이블 스키마

```sql
-- PostgreSQL (Supabase)
CREATE TABLE games (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    UUID NOT NULL,                  -- 컴퓨터 번호. API 응답에 넣지 않는다
  line         TEXT NOT NULL,
  emotions     TEXT[] NOT NULL CHECK (cardinality(emotions) = 4),  -- 1~4라운드 순서
  status       TEXT NOT NULL DEFAULT 'playing'
               CHECK (status IN ('playing', 'completed')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ                     -- 4라운드를 모두 마친 시각
);

CREATE TABLE players (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id     UUID NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (name <> ''),
  total_score INT CHECK (total_score BETWEEN 0 AND 400),  -- 게임이 끝나면 저장
  final_rank  INT CHECK (final_rank BETWEEN 1 AND 4),
  UNIQUE (game_id, name)
);

CREATE TABLE performances (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id    UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  round_no     INT NOT NULL CHECK (round_no BETWEEN 1 AND 4),
  play_order   INT NOT NULL CHECK (play_order BETWEEN 1 AND 4),
  face_score   INT CHECK (face_score BETWEEN 0 AND 50),
  voice_score  INT CHECK (voice_score BETWEEN 0 AND 30),
  acting_score INT CHECK (acting_score BETWEEN 0 AND 20),
  score        INT GENERATED ALWAYS AS (face_score + voice_score + acting_score) STORED,
  comment      TEXT,                           -- AI 한줄평
  video_path   TEXT,
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'scored', 'failed')),
  UNIQUE (player_id, round_no)
);

CREATE INDEX idx_games_client ON games (client_id);
CREATE INDEX idx_players_score ON players (total_score DESC);

-- 브라우저에서 테이블에 직접 접근하지 못하게 막고, 서버 API로만 읽고 쓴다
ALTER TABLE games ENABLE ROW LEVEL SECURITY;
ALTER TABLE players ENABLE ROW LEVEL SECURITY;
ALTER TABLE performances ENABLE ROW LEVEL SECURITY;
```

---

## API 문서

로그인은 없다. 처음 접속할 때 만든 임의의 컴퓨터 번호를 브라우저에 저장하고, 요청할 때 `X-Client-Id` 헤더로 보낸다. 서버는 이 번호가 게임을 만든 컴퓨터와 같은지 확인한다.

| Method | Endpoint | 설명 | 요청 | 응답 | 인증 |
|---|---|---|---|---|---|
| POST | `/api/games` | 게임 시작 | `{ names, line, emotions }` | `{ gameId, players: [{ id, name }] }` | 컴퓨터 번호 |
| POST | `/api/performances` | 연기 기록을 만들고 영상 업로드 주소 받기 | `{ playerId, roundNo, playOrder }` | `{ performanceId, uploadUrl }` | 컴퓨터 번호 |
| POST | `/api/performances/[id]/score` | 올라간 영상을 AI로 채점. 실패하면 다시 호출 | 없음 | `{ face, voice, acting, score, comment }` | 컴퓨터 번호 |
| POST | `/api/games/[id]/complete` | 종합 점수와 순위를 계산하고 게임 저장 | 없음 | 기록 상세와 같음 | 컴퓨터 번호 |
| GET | `/api/leaderboard?scope=mine` | 이 컴퓨터의 기록 | 없음 | `[{ rank, gameId, name, line, date, totalScore, bestVideoUrl }]` | 컴퓨터 번호 |
| GET | `/api/leaderboard?scope=all` | 전체 사용자의 기록 | 없음 | `[{ rank, name, line, date, totalScore, bestEmotion }]` | 없음 |
| GET | `/api/games/[id]` | 기록 상세 | 없음 | `{ id, line, emotions, date, players: [{ name, totalScore, rank, performances: [{ roundNo, score, comment, videoUrl }] }] }` | 컴퓨터 번호 |
| DELETE | `/api/games/[id]` | 게임 한 판의 기록과 영상 삭제 | 없음 | `204 No Content` | 컴퓨터 번호 |

리더보드는 종합 점수가 높은 순이며, 점수가 같으면 공동 순위로 한다. 공동 1위는 최신 기록부터 보여 준다. 1위가 세 명을 넘으면 최신 기록 3개를 시상대에, 나머지는 목록 맨 위에 둔다.

**연기 한 번의 처리 순서**

1. 브라우저에서 대사 길이에 따라 3~5초를 녹화한다.
2. `POST /api/performances`로 업로드 주소를 받아 영상을 Supabase Storage에 바로 올린다.
3. `POST /api/performances/[id]/score`를 호출하면 서버가 영상과 채점 기준을 Gemini에 보내고 점수와 한줄평을 저장한다.
4. 4라운드의 채점이 모두 끝나면 `POST /api/games/[id]/complete`로 종합 순위를 확정한다.

---

## 배포 결과물

- **서비스 URL:** <!-- TODO: 배포 후 작성 -->
- **시연 영상:** (선택)

### 현재 프론트엔드

아래 기획안과 서버 실행 방법은 팀의 목표 설계를 설명합니다. 현재 구현은 Vite 기반의 로컬 플레이 버전입니다. 드라마 대사 19개, 일상 대사 38개, 감정 62개를 사용하며, 한 판에서 함께 나오면 안 되는 감정 조합을 제외합니다. 총점이 같으면 공동 등수를 표시합니다.

#### 폴더 구조

- `frontend/`에 React 앱과 검증 명령을 둡니다.
- `frontend/src/game/`은 뽑기 데이터, 게임 상태 기계, 순위를 관리합니다.
- `frontend/src/media/`는 카메라와 녹화를 처리합니다.
- `frontend/src/screens/`와 `frontend/src/ui/`는 화면과 공통 UI를 구성합니다.
- `frontend/src/services/`는 채점, 기록, 공유를 화면에서 분리합니다. 로컬 방식과 서버 방식이 같은 인터페이스를 따릅니다.
- `frontend/src/share/`는 공유 사진을 브라우저에서 그립니다.
- `frontend/public/design/`에는 Figma에서 내려받은 감정 아이콘과 벡터를 둡니다.
- `frontend/public/sounds/`에는 UI·게임·전환(슬레이트·커튼) 효과음 음원을 둡니다([Kenney Interface Sounds](https://kenney.nl/assets/interface-sounds), [Casino Audio](https://kenney.nl/assets/casino-audio), [RPG Audio](https://kenney.nl/assets/rpg-audio), [Impact Sounds](https://kenney.nl/assets/impact-sounds), 모두 CC0).
- `backend/`는 백엔드를 도입할 때 추가합니다.

#### 프론트엔드 실행 방법

Node.js 22.3.0과 npm 10.8.1을 사용합니다.

```bash
cd frontend
npm ci
npm run dev
```

Vite가 표시한 localhost 주소를 엽니다. 카메라와 마이크 없이 개발 화면을 확인할 때는 주소 뒤에 `?fakeCamera=1`을 붙입니다. `?fakeCamera=blocked`로 연결 실패 화면을 확인할 수 있습니다. `?failScoring=1`은 1라운드 채점을 일부러 실패시킵니다. 게임 중과 게임이 끝난 뒤의 자동 재채점까지 실패하고, 결과 화면에서 **다시 시도**를 누르면 성공합니다. 함께 쓰려면 `?fakeCamera=1&failScoring=1`처럼 연결합니다. 이 옵션들은 Vite 개발 서버에서만 작동합니다.

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

#### 프론트엔드 환경변수

필수 환경변수는 없습니다. 기본값에서는 임시 점수를 만들고 기록을 브라우저에 저장합니다. 전체 목록은 [환경변수 예시](frontend/.env.example)를 참고하세요.

| 변수 | 설명 |
|---|---|
| `VITE_API_MODE=server` | 게임 생성, 영상 업로드, 채점, 기록, 리더보드에 백엔드 API를 사용합니다 |
| `VITE_SHARE_API=true` | 게임 기록 링크와 휴대폰 QR 코드를 켭니다. [공유 API 제안](docs/share-api-proposal.md)이 백엔드에 구현된 뒤 사용합니다 |
| `API_PROXY_TARGET` | 개발 서버가 `/api` 요청을 보낼 주소입니다. 기본값은 `http://localhost:3000`입니다 |

`VITE_` 변수는 빌드할 때 반영됩니다. 로컬에서 백엔드와 연결하려면 백엔드를 실행한 뒤 아래 명령을 사용합니다.

```bash
VITE_API_MODE=server npm run dev
```

#### 현재 프론트엔드 기술 스택

| 분류 | 사용 기술 |
|---|---|
| Frontend | React, Vite, TypeScript(strict), React Router, CSS Modules, Pretendard, Paperlogy |
| Backend | |
| Database | IndexedDB |
| Deployment | |
| 기타 | MediaRecorder, Web Audio API, Vitest, ESLint |

[프리텐다드 1.3.9](https://github.com/orioncactus/pretendard)는 npm의 동적 서브셋을 사용합니다. [페이퍼로지 1.001 Black](https://github.com/Freesentation/paperlogy)은 공통 문자와 나머지 문자를 별도 WOFF2 파일로 제공합니다. 두 글꼴은 SIL OFL 1.1을 따릅니다. [페이퍼로지 라이선스 전문](frontend/public/fonts/paperlogy/OFL.txt)

현재 `mockScoringService`는 영상을 분석하지 않는 임시 구현입니다. 1~3초 후 임의 점수와 정해진 한줄평을 반환하며 외부 API를 호출하지 않습니다. 리더보드의 '전체' 탭은 같은 로컬 기록에서 이름, 점수, 대사, 날짜와 시상대용 감정 아이콘을 표시합니다.

### 현재 백엔드

`backend/`에 Fastify 5, PostgreSQL 16, `MockScorer` 기반의 API 서버를 구현했습니다. 익명 기기 인증, 2~4명 게임 생성(4라운드, 연기 8~16개), 영상 및 썸네일 업로드, 비동기 채점 큐, 서명된 미디어 `Range` 스트리밍, 기기별 및 전체 리더보드를 제공합니다. 프론트엔드 연동용 요청 및 응답 타입과 Zod 스키마는 [`backend/src/contracts.ts`](backend/src/contracts.ts)에 정리되어 있습니다.

상세 문서는 아래에서 확인합니다.

- [API 명세서](docs/api-spec.md)
- [DB 스키마 문서](docs/db-schema.md)

#### 백엔드 실행 방법

Node.js 22와 PostgreSQL 16을 사용합니다. 먼저 개발용 PostgreSQL을 실행합니다. `backend/compose.dev.yaml`은 PostgreSQL 포트를 호스트 루프백 주소(`127.0.0.1:5432`)에만 바인딩합니다.

```bash
docker compose -f backend/compose.dev.yaml up -d
```

Docker를 사용할 수 없는 환경에서는 로컬에 설치된 PostgreSQL 16을 실행하고 `backend/.env`의 `DATABASE_URL`을 로컬 접속 정보에 맞게 수정합니다.

환경변수를 준비하고 서버를 실행합니다. `.env` 파일에서 `MEDIA_URL_SECRET`은 32자 이상의 문자열로 채웁니다.

```bash
cd backend
cp .env.example .env
set -a && source .env && set +a
npm ci
npm run migrate
npm run dev
```

서버는 시작 시 마이그레이션을 자동 적용합니다. 이어서 `<MEDIA_DIR>/.tmp`의 잔여 임시 업로드 파일과 `games` 테이블에 없는 고아 `<MEDIA_DIR>/games/<UUID>` 디렉터리를 정리한 뒤 기본 주소 `http://localhost:3000`에서 요청을 받습니다. UUID 형식이 아닌 항목은 유지합니다. 검증 명령은 다음과 같습니다.

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

#### 백엔드 환경변수

전체 예시는 [환경변수 예시](backend/.env.example)를 참고하세요.

| 변수 | 필수 여부 | 기본값 | 설명 |
|---|---|---|---|
| `DATABASE_URL` | 필수 | 없음 | PostgreSQL 연결 문자열 (`postgres://` 또는 `postgresql://`) |
| `MEDIA_URL_SECRET` | 필수 | 없음 | 서명된 미디어 URL용 HMAC-SHA256 비밀키 (32자 이상) |
| `PORT` | 선택 | `3000` | HTTP 수신 포트 (`0`~`65535`) |
| `HOST` | 선택 | `0.0.0.0` | HTTP 바인드 주소 |
| `MEDIA_DIR` | 선택 | `./data/media` | 업로드 영상과 썸네일 저장 경로 |
| `SCORER` | 선택 | `mock` | 채점기 구현체 (`"mock"` 또는 `"gemini"`) |
| `GEMINI_API_KEY` | 조건부 필수 | 없음 | Gemini API 키 (`SCORER=gemini`일 때 필수, 빈 문자열은 미설정으로 처리) |
| `GEMINI_MODEL` | 선택 | `gemini-4-hydrogen` | `SCORER=gemini`일 때 사용할 Gemini 모델 ID |
| `GEMINI_SAMPLES` | 선택 | `1` | `SCORER=gemini`일 때 연기 1건당 동시 채점 샘플 수 (`"1"` 또는 `"3"`, `3`이면 총점 중앙값 결과 채택) |
| `PUBLIC_LEADERBOARD_INCLUDE_MOCK` | 선택 | `false` | 전체 리더보드(`scope=all`)에 mock 게임 포함 여부 (`"true"` 또는 `"false"`) |
| `DAILY_SCORING_LIMIT` | 선택 | `500` | UTC 기준 일일 최대 채점 실행 횟수 (`1` 이상 정수) |
| `TRUST_PROXY` | 선택 | `false` | Fastify `trustProxy` 설정 (`"false"`, `"true"`, 또는 0 이상 홉 수 정수) |
| `TRUST_CF_CONNECTING_IP` | 선택 | `false` | IP 빈도 제한 시 유효한 IPv4/IPv6 `CF-Connecting-IP` 헤더 신뢰 여부 (`"true"` 또는 `"false"`, 유효하지 않으면 `request.ip` 폴백) |

#### 현재 백엔드 기술 스택

| 분류 | 사용 기술 |
|---|---|
| Runtime | Node.js 22, TypeScript (strict), tsx |
| Backend | Fastify 5, `@fastify/multipart`, Zod |
| Database | PostgreSQL 16, `pg` |
| Container | Docker (`backend/Dockerfile`, `backend/compose.dev.yaml`) |
| 기타 | Vitest, ESLint |

### 실행 방법

```bash
# 환경 설정
cp .env.example .env

# 의존성 설치
npm install

# 실행
npm run dev
```

`.env`에 필요한 값

| 변수 | 설명 |
|---|---|
| `GEMINI_API_KEY` | Gemini API 키. 서버에서만 사용 |
| `SUPABASE_URL` | Supabase 프로젝트 주소 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase 서버용 키. 서버에서만 사용 |

`.env`는 GitHub에 올리지 않는다.

### 기술 스택

| 분류 | 사용 기술 |
|---|---|
| Frontend | Next.js (React, TypeScript), MediaRecorder API |
| Backend | Next.js Route Handlers |
| Database | Supabase (PostgreSQL, Storage) |
| Deployment | Vercel |
| 기타 | Gemini API (표정·목소리 채점) |

---

## 회고 문서

> [KPT 방법론 참고](https://velog.io/@habwa/%EB%8B%A8%EA%B8%B0-%ED%94%84%EB%A1%9C%EC%A0%9D%ED%8A%B8-%ED%9A%8C%EA%B3%A0-KPT-%EB%B0%A9%EB%B2%95%EB%A1%A0)

### Keep — 잘 된 점, 다음에도 유지할 것

-
-
-

### Problem — 아쉬웠던 점, 개선이 필요한 것

-
-
-

### Try — 다음번에 시도해볼 것

-
-
-

### 팀원별 소감

**이수빈:**

> 

**이정우:**

> 

---

## 참고 자료

- [SDD(스펙 주도 개발) 이해하기](https://news.hada.io/topic?id=21338)
- [Software Design Document Best Practices](https://www.atlassian.com/work-management/project-management/design-document)
- [IA 정보구조도 작성 방법](https://brunch.co.kr/@nyonyo/7)
- [기획자 화면설계서 작성법](https://brunch.co.kr/@soup/10)
- [Figma 와이어프레임 가이드](https://www.figma.com/ko-kr/resource-library/what-is-wireframing/)
- [무료 Figma 와이어프레임 키트](https://www.figma.com/ko-kr/templates/wireframe-kits/)
- [와이어프레임 실전](https://www.elancer.co.kr/blog/view?seq=164)
- [ERD/DB 설계 총정리](https://inpa.tistory.com/entry/DB-%F0%9F%93%9A-%EB%8D%B0%EC%9D%B4%ED%84%B0-%EB%AA%A8%EB%8D%B8%EB%A7%81-%EA%B0%9C%EB%85%90-ERD-%EB%8B%A4%EC%9D%B4%EC%96%B4%EA%B7%B8%EB%9E%A8)
- [API 명세서 작성 가이드라인](https://velog.io/@sebinChu/BackEnd-API-%EB%AA%85%EC%84%B8%EC%84%9C-%EC%9E%91%EC%84%B1-%EA%B0%80%EC%9D%B4%EB%93%9C-%EB%9D%BC%EC%9D%B8)
- [좋은 README 작성하는 방법](https://velog.io/@sabo/good-readme)
- [단기 프로젝트 회고 KPT 방법론](https://velog.io/@habwa/%EB%8B%A8%EA%B8%B0-%ED%94%84%EB%A1%9C%EC%A0%9D%ED%8A%B8-%ED%9A%8C%EA%B3%A0-KPT-%EB%B0%A9%EB%B2%95%EB%A1%A0)
