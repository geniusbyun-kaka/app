# 이 저장소에서 작업하는 Claude 세션을 위한 규칙

## 가장 중요한 규칙: 모픽 화면은 `invest/` 에서만 고친다

모픽(Mopick, https://mopickapp.com) 앱의 원본은 **이 저장소(`geniusbyun-kaka/app`)의 `invest/` 폴더**입니다.

`geniusbyun-kaka/mopick` 저장소는 **배포 전용 복사본**입니다. `main` 에 `invest/` 가 바뀌면
`.github/workflows/deploy-mopick.yml` 이 `invest/` 를 통째로 mopick 저장소에 강제 푸시하고,
mopick 의 GitHub Pages 가 mopickapp.com 으로 서비스합니다.

1. **mopick 저장소에서 직접 작업하지 않습니다.** 코드, 칼럼 글, 데이터 파일 모두 마찬가지입니다.
   mopick 에서 세션이 시작됐다면 작업을 멈추고 사용자에게 app 저장소로 새 세션을 열어 달라고 말합니다.
2. 2026-12-05 실제 사고: 다른 세션이 mopick 에 직접 머지한 PR 10개(칼럼 탭, 버핏 추모 카드 등)가
   app 쪽 배포의 강제 푸시로 전부 지워졌다가 app PR #112 로 복구됐습니다.
3. 지금은 배포 작업에 안전장치가 있습니다. mopick `main` 최신 커밋이 `mopick-deploy-bot` 것이 아니면
   배포가 멈추고 에러를 냅니다. 이 에러가 나면 mopick 에 직접 올라간 변경을 먼저 `invest/` 로 옮긴 뒤
   다시 배포합니다 (덮어쓰기로 해결하지 않습니다).

## 저장소 구조

| 위치 | 내용 |
|---|---|
| 루트 `index.html`, `manifest.webmanifest`, `icon-*.png` | **새근새근** (아기 수면 일기). 모픽과 무관. 기록이 브라우저에만 저장되므로 주소·구조를 바꾸지 않습니다 |
| `invest/` | **모픽 앱** (단일 파일 `index.html` 바닐라 JS). 칼럼 글은 `invest/columns/` (쓰는 법은 그 폴더 README) |
| `scripts/` | 데이터 수집·판정 스크립트 (GitHub Actions 에서 실행) |
| `.github/workflows/` | 데이터 수집, 조커픽 스크리닝, 푸시 알림, 모픽 배포 |
| `docs/mopick-logic.md` | 모픽 판정 로직, 운영 캘린더, **결정 로그**. 로직이나 운영을 바꾸면 결정 로그에 한 줄 추가합니다 |
| `supabase/` | 로그인 DB 스키마와 인증 메일 템플릿 |

데이터는 코드 브랜치가 아니라 데이터 전용 브랜치(`data`, `stocks`, `filings`, `news`, `joker`)에 워크플로가 올립니다.
이 브랜치들은 손으로 고치지 않습니다.

## 모픽 운영 원칙

1. **버핏 판정 시리즈의 공개된 회차는 바꾸지 않습니다.** 공개 순서는 `joker` 브랜치 `joker-verdicts.json` 의
   `published` 에 고정되어 있고 `scripts/joker-series.mjs` 가 지킵니다. 표기 수정은 괜찮지만 종목과 판정 결과는 그대로 둡니다.
2. **조커픽은 사람이 승인한 것만 공개합니다.** `invest/joker-approved.json` 에 `{week, ticker}` 로 등록된 픽만
   라운지에 보입니다. 자동 스크리닝 결과만으로 등록하지 않습니다.
3. 판정 시리즈의 정성 맥락(블록딜, 지배구조 이슈 등)은 `invest/joker-notes.json` 운영진 노트에 티커별로 적습니다.
4. 구독 등급별 기능 노출(무료, Plus, Pro, Max)은 `PLAN_RANK` / `planRank()` 로 판단합니다. 새 기능은 어느 등급부터인지 먼저 정합니다.

## 작업 방식

1. 사용자(데이빗)가 PR 을 직접 머지합니다. 작업은 브랜치에서 하고 `main` 으로 PR 을 올립니다.
2. 화면에 보이는 문구와 문서는 한국어로 씁니다.
3. `invest/index.html` 을 고친 뒤에는 인라인 스크립트 문법을 확인합니다 (`node --check` 로 추출한 스크립트 검사).
