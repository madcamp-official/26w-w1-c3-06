# 26w-w1-c3-06

## 공통과제 I : 웹 기반 프로젝트 (2인 1팀)

**목적:** 공통 과제를 함께 수행하며 웹 개발의 전체 흐름을 빠르게 익히고 협업에 적응하기

**결과물:** 기획부터 배포까지 완료된 웹 서비스와 관련 문서 일체

---

## 팀원

| 이름 | 학교 | GitHub | 역할 |
|---|---|---|---|
| 팀원 1 |  |  |  |
| 팀원 2 |  |  |  |

---

## 기획안

- **주제:** 누가 배우가 될 상인가
- **목적:** 3~4명이 같은 대사를 서로 다른 감정으로 연기하고, 녹화한 장면을 함께 보며 결과를 비교하는 파티 게임입니다.
- **핵심 기능:**
  - 대사 20개와 감정 58개 중 한 판에 사용할 대사와 서로 다른 감정 네 개를 뽑습니다.
  - 배우마다 5초씩 자동으로 녹화합니다. 라운드가 끝나면 영상과 점수를 함께 보여 주고, 네 라운드를 마치면 종합 1위와 최고의 연기를 공개합니다.
  - 이 브라우저에 저장한 기록을 리더보드에서 조회하고, 상세 화면에서 장면을 재생하거나 게임 한 판 전체를 지울 수 있습니다.
  -
- **예상 사용자:**
- **팀원별 역할:**


### 개발 일정

| 날짜 | 목표 |
|---|---|
| Day 1 |  |
| Day 2 |  |
| Day 3 |  |
| Day 4 |  |
| Day 5 |  |
| Day 6 |  |
| Day 7 |  |

---

## 기능 명세서

| 기능 | 설명 | 우선순위 |
|---|---|---|
| 참가자 설정과 장치 확인 | 배우 3~4명의 이름을 입력하고 카메라와 마이크 상태를 확인합니다. | 필수 |
| 대사와 감정 뽑기 | 대사 하나와 함께 나오면 안 되는 조합을 제외한 감정 네 개를 뽑습니다. | 필수 |
| 촬영과 결과 공개 | 네 라운드에서 순서를 바꾸어 촬영하고, 라운드별 순위와 최종 결과를 보여 줍니다. | 필수 |
| 기록 조회와 삭제 | IndexedDB에 저장한 기록과 영상을 조회하고 게임 단위로 삭제합니다. | 필수 |

---

## IA 및 화면 설계서

### 서비스 구조 (IA)

<!-- Figma 링크 또는 이미지 첨부 -->

### 페이지별 화면 설계

| 페이지 | 주요 UI 요소 | 사용자 행동 | 비고 |
|---|---|---|---|
| 메인 |  |  |  |
|  |  |  |  |
|  |  |  |  |

---

## DB 스키마

<!-- ERD 이미지 또는 테이블 정의 -->

### 테이블 목록

| 테이블명 | 설명 |
|---|---|
|  |  |
|  |  |

### 주요 테이블 스키마

```sql
-- 예시
CREATE TABLE users (
  id INT PRIMARY KEY AUTO_INCREMENT,
  ...
);
```

---

## API 문서

| Method | Endpoint | 설명 | 요청 | 응답 | 인증 |
|---|---|---|---|---|---|
| GET |  |  |  |  |  |
| POST |  |  |  |  |  |
| PUT |  |  |  |  |  |
| DELETE |  |  |  |  |  |

---

## 배포 결과물

- **서비스 URL:**
- **시연 영상:** (선택)

### 폴더 구조

- `frontend/`에 React 앱과 검증 명령을 둡니다.
- `frontend/src/game/`은 뽑기 데이터, 게임 상태 기계, 순위를 관리합니다.
- `frontend/src/media/`는 카메라와 녹화를 처리합니다.
- `frontend/src/screens/`와 `frontend/src/ui/`는 화면과 공통 UI를 구성합니다.
- `frontend/src/services/`는 임시 채점과 로컬 기록 저장소를 제공합니다.
- `frontend/public/design/`에는 Figma에서 내려받은 감정 아이콘과 벡터를 둡니다.
- `backend/`는 백엔드를 도입할 때 추가합니다.

### 프론트엔드 실행 방법

Node.js 22.3.0과 npm 10.8.1을 사용합니다.

```bash
cd frontend
npm ci
npm run dev
```

Vite가 표시한 localhost 주소를 엽니다. 카메라와 마이크 없이 개발 화면을 확인할 때는 주소 뒤에 `?fakeCamera=1`을 붙입니다. `?fakeCamera=blocked`로 연결 실패 화면을 확인할 수 있습니다. 두 옵션은 Vite 개발 서버에서만 작동합니다.

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

### 환경변수

현재 프론트엔드에 필요한 환경변수는 없습니다. [환경변수 예시](frontend/.env.example)를 참고하세요.

### 기술 스택

| 분류 | 사용 기술 |
|---|---|
| Frontend | React, Vite, TypeScript(strict), React Router, CSS Modules, Noto Sans KR |
| Backend | |
| Database | IndexedDB |
| Deployment | |
| 기타 | MediaRecorder, Web Audio API, Vitest, ESLint |

현재 `mockScoringService`는 영상을 분석하지 않는 임시 구현입니다. 1~3초 후 임의 점수와 정해진 한줄평을 반환하며 외부 API를 호출하지 않습니다. 리더보드의 '전체' 탭은 같은 로컬 기록에서 이름, 점수, 대사, 날짜와 시상대용 감정 아이콘을 표시합니다.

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

**팀원 1:**

> 

**팀원 2:**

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
