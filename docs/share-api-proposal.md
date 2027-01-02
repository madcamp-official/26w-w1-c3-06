# 공유 API 제안

> [!NOTE]
> 이 문서의 공유 API 계약은 백엔드에 구현되어 [`docs/api-spec.md`](./api-spec.md)와 [`docs/db-schema.md`](./db-schema.md)로 확정되었습니다. 최신 엔드포인트 명세, 상태 코드, 헤더, 제한 정책은 `docs/api-spec.md`를 참고하세요.

- 경로 접두사, 오류 형식, Bearer 인증은 기존 API와 같습니다.
- `token`은 추측할 수 없는 무작위 문자열입니다. 게임을 삭제하면 관련 주소도 모두 `404`가 되어야 합니다.
- 프론트엔드 구현은 `frontend/src/services/share.ts`에 있습니다. 경로나 필드가 바뀌면 이 파일만 고치면 됩니다.

| Method | Path | 인증 | 요청 | 성공 응답 |
|---|---|---|---|---|
| `POST` | `/api/games/:gameId/share` | Bearer | 없음 | `{ "token": "7k2m9" }` |
| `GET` | `/api/shared/games/:token` | 없음 | 없음 | 아래 참고 |
| `POST` | `/api/games/:gameId/photos` | Bearer | `multipart/form-data`, `photo` (`image/jpeg`, 1080×1920) | `{ "token": "..." }` |
| `GET` | `/api/shared/photos/:token` | 없음 | 없음 | JPEG 파일 |

## 세부 사항

- `POST /share`는 같은 게임에 다시 요청하면 같은 `token`을 반환합니다.
- `GET /shared/games/:token`은 `GET /api/games/:gameId`와 같은 형식입니다. 다만 각 `performances[]`에 인증 없이 재생할 수 있는 `videoUrl`(없으면 `null`)을 추가합니다.
- 사진은 QR 화면을 열면 바로 올라갑니다. 배우 4명과 1등 사진을 모두 보면 게임당 최대 5장입니다.
- 사용자가 여는 주소는 `/game/:token`과 `/photo/:token`이며 프론트엔드가 처리합니다.

## 켜는 방법

API가 배포된 뒤 프론트엔드 빌드에 `VITE_API_MODE=server`와 `VITE_SHARE_API=true`를 설정합니다.
