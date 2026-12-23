# 새근새근 — 아기 수면 일기

16개월 아기(개월수 자동 계산)를 위한 수면 트래킹 웹앱입니다. 낮잠과 밤잠을 기록하면 데이터가 쌓이고, 주간·월간으로 분석해서 개월수에 맞는 권장 수면 가이드와 비교해 줍니다.

## 기능

- **수면 기록**: 낮잠 / 밤잠을 날짜·잠든 시각·깬 시각으로 기록 (밤잠은 잠든 날짜 기준, 자정 넘김 자동 처리)
- **오늘 현황**: 총 수면 / 밤잠 / 낮잠을 권장 범위와 비교하는 게이지 (부족 / 적정 / 과다)
- **주간·월간 분석**: 일별 스택 차트(밤잠+낮잠)에 권장 범위 밴드 표시, 평균 통계, 자동 분석 문구
  - 총 수면·밤잠·낮잠 평균이 권장 범위 안인지
  - 권장 범위 안에 든 날짜 수
  - 취침 시각 일관성 (편차 분석)
- **가이드**: 생년월일을 저장하면 개월수에 맞는 가이드 자동 적용, 개월수별 권장 수면 표와 수면 팁

## 권장 수면 가이드 (12~17개월 기준)

- 총 수면: 하루 11~14시간
- 밤잠: 10~11시간
- 낮잠: 1.5~2.5시간 (1~2회)

다른 개월수(4~11 / 18~23 / 24~35개월) 구간도 내장되어 있어 아기가 크면 가이드가 자동으로 바뀝니다.

## 사용 방법

`index.html` 하나로 완결된 앱입니다. 별도 빌드나 서버가 필요 없습니다.

- 브라우저에서 `index.html`을 열면 바로 동작합니다 (기록은 브라우저 localStorage에 저장).
- GitHub Pages로 배포하면 폰에서도 사용할 수 있습니다: 저장소 Settings → Pages → 이 브랜치 선택.
- Claude 아티팩트로 발행하면 기록이 서버(artifact db)에 저장되어 기기가 바뀌어도 유지됩니다.

## 참고

권장 범위는 미국수면재단(NSF)·소아과의 일반적인 권장치를 참고한 것으로, 의학적 진단이 아닌 참고용입니다.

---

# 버픽 (Buffpick) — 나스닥 선물 · 원달러 · 백테스트 (`invest/`)

나스닥 100 선물(NQ=F)과 원달러 환율(USD/KRW)의 지연 시세를 보여주고, 일봉 데이터로 투자 전략을 백테스트하는 웹앱입니다. `invest/index.html` 하나로 동작하며 API 키나 유료 서비스가 필요 없습니다.

## 구조

```
invest/index.html               앱 화면 (시세 타일, 5분봉 차트, 백테스트)
invest/vendor/chart.umd.js      Chart.js 4.4.7 (MIT)
invest/manifest.webmanifest     홈 화면 추가용 앱 정보 (이름 버픽, 아이콘)
invest/icon.svg, icon-*.png     버픽 로고 아이콘
invest/vendor/supabase.js       supabase-js 2.117.2 (MIT), 로그인·회원 정보
supabase/schema.sql             회원 정보 테이블(profiles)과 보안 규칙. Supabase SQL Editor 에서 실행
supabase/email-template.html    로그인 메일 양식 (인증 코드 포함)
invest/terms.html · privacy.html · delete-account.html   이용약관 · 개인정보처리방침 · 계정 삭제 안내 (스토어 등록용)
scripts/fetch-market-data.mjs   Yahoo Finance 에서 시세·일봉을 받아 JSON 으로 저장
scripts/fetch-stocks.mjs        S&P 500 전 종목·주요 ETF 의 일봉·5분봉을 종목별 JSON 으로 저장
scripts/fetch-filings.mjs       버크셔 해서웨이 13F-HR 을 SEC EDGAR 에서 받아 분기별 보유 종목으로 정리
scripts/yahoo.mjs               두 스크립트가 함께 쓰는 Yahoo 호출 헬퍼
.github/workflows/market-data.yml  10분마다 시세 스크립트를 실행해 `data` 브랜치에 저장
.github/workflows/stocks-data.yml  하루 한 번 종목 스크립트를 실행해 `stocks` 브랜치에 저장
.github/workflows/filings-data.yml 매주 13F 스크립트를 실행해 `filings` 브랜치에 저장
```

- **시세**: GitHub Actions 가 10분마다 Yahoo Finance(약 15분 지연)에서 받아 `data` 브랜치의 `latest.json`, `intraday.json` 에 저장합니다. 앱은 `raw.githubusercontent.com` 에서 이 파일을 읽고 5분마다 다시 확인합니다. 실제 시세 대비 최대 20~25분 정도 늦을 수 있습니다.
- **백테스트**: `history.json` 의 일봉(NQ 선물 2000년~, 나스닥 100 지수 1985년~, QQQ 1999년~, S&P 500 1970년~, SPY 1993년~, 원달러 2003년~)으로 브라우저에서 계산합니다. 전략은 바이 앤 홀드, 이동평균 교차, 이동평균 필터, RSI 역추세, 적립식(DCA). 달러 기준과 원화 환산 기준을 고를 수 있고, 매도 후 현금을 달러/원화 중 어느 쪽으로 두는지도 선택할 수 있습니다.
- **배당 재투자**: ETF(QQQ, SPY)는 가격과 총수익(Yahoo 수정 종가) 두 시계열을 모두 저장하고, 지수는 총수익 지수(^XNDX, ^SP500TR)를 별도로 받아 짝지어 씁니다. 앱의 "배당" 선택으로 재투자 포함/미포함을 바꿉니다. 선물(NQ)은 가격에 배당 기대치가 반영되어 있어 옵션이 없습니다.
- 신호는 당일 종가로 계산하고 다음 거래일 종가에 체결하는 것으로 가정합니다. 선물 롤오버·증거금·레버리지는 반영하지 않습니다.

- **종목 탭**: 별도 워크플로(`stocks-data.yml`)가 하루 한 번(평일 22:40 UTC, 미국 장 마감 후) 위키백과의 S&P 500 구성종목 표를 읽어 전 종목과 주요 ETF, 국내 주요 종목(`scripts/kr-stocks.json`)의 일봉 전체·최근 5일 5분봉을 받아 `stocks` 브랜치에 종목별 JSON 으로 저장합니다. 앱은 목록(`index.json`)만 먼저 읽고 종목을 고를 때 해당 파일을 가져옵니다. 1D·5D·1M·6M·YTD·1Y·5Y·MAX 구간 차트를 제공합니다.
- **비교 탭**: 종목·ETF·지수·선물을 최대 4개까지 같은 기간, 같은 시작 금액(1만 달러 또는 1천만 원)으로 비교합니다. 총수익률, 연평균, 최대 낙폭, 변동성, 샤프, 최악·최고의 해를 표로, 성장 곡선과 낙폭을 그래프로 보여줍니다.

- **버핏 탭**: 매주 월요일 워크플로(`filings-data.yml`)가 SEC EDGAR 에서 버크셔 해서웨이의 13F-HR 보고서(최근 5년)를 받아 `filings` 브랜치에 저장합니다. 같은 종목의 여러 자회사 계정을 CUSIP 으로 합치고, 정정 보고서(13F-HR/A)를 반영하며, 2023년 이전 보고서의 천 달러 단위를 달러로 맞춥니다. 앱은 현재 보유 종목 중 최근 분기까지 연속 매수한 종목(2분기 이상, 4분기 이상 강조), 연속은 아니지만 최근 8분기 중 2번 이상 매수한 종목, 분기별 보유 내역과 전분기 대비 변화, 평가액 추이를 보여줍니다. 티커는 OpenFIGI 로 CUSIP 에서 찾고, 실패하면 주요 종목 내장 표로 대체합니다.
- **백테스트 기준선**: 어떤 종목을 돌리든 같은 기간 SPY(없으면 S&P 500 총수익 지수, 그다음 가격 지수)를 기준선으로 함께 그리고 표로 비교합니다. "+ 비교 종목 추가"로 두 번째 종목을 같은 전략·기간으로 나란히 돌릴 수 있습니다.

- **배당 탭**: 종목 스냅샷에 함께 저장되는 배당 이력(야후, 배당락일 기준 주당 금액)으로 배당 캘린더를 만듭니다. 시가배당률(최근 12개월 실제 지급 ÷ 현재가), 연 배당 예상(정기 지급액 중앙값 × 연 횟수), 세전·세후(기본 미국 원천징수 15%, 조정 가능), 이번 주·이번 달 배당락 목록, 보유 수량 입력 시 연간·이번 달 예상 수령액(달러·원화), 종목 간 배당 비교(연도별 주당 배당, 5년 성장률). 다음 배당락일은 최근 지급 간격으로 계산한 예상일이며 지급일은 표시하지 않습니다. 배당 ETF 16개(VYM, VIG, DGRO, HDV, SPYD, DVY, SDY, NOBL, DIVO, QYLD, XYLD, RYLD, SPHD, TLTW, MAIN, ARCC)를 종목 목록에 추가했습니다.

## 처음 켤 때

1. 이 폴더와 워크플로가 **기본 브랜치**에 있어야 예약 실행이 됩니다 (GitHub 은 기본 브랜치의 워크플로만 스케줄로 돌립니다).
2. 저장소 **Actions** 탭 → `Market data snapshot` → **Run workflow** 로 한 번 수동 실행합니다. 성공하면 `data` 브랜치가 생깁니다. 종목 탭을 쓰려면 `Stock history snapshot` 도 한 번 실행합니다 (약 10분, `stocks` 브랜치 생성). 버핏 탭은 `Berkshire 13F snapshot` 을 한 번 실행합니다 (`filings` 브랜치 생성). SEC 가 요청자 식별용 User-Agent 를 요구하므로, 막히면 저장소 Secrets 에 `EDGAR_USER_AGENT` 를 `이름 이메일` 형식으로 넣으면 됩니다.
3. **Settings → Pages** 에서 배포 브랜치를 고르면 `https://<계정>.github.io/app/invest/` 에서 열립니다.
4. 공개 저장소는 Actions 실행이 무료입니다. 60일간 커밋이 없으면 GitHub 이 예약 실행을 자동으로 멈추므로, 멈추면 Actions 탭에서 다시 켜 주세요.

## 로컬에서 확인

```
node scripts/fetch-market-data.mjs invest/data   # 시세 JSON 생성
cd invest && python3 -m http.server 8790         # 브라우저에서 http://localhost:8790/?data=./data/
```

## 유의

개인 참고용 도구이며 투자 권유가 아닙니다. 무료 지연 시세라 값이 누락되거나 틀릴 수 있으니 실제 주문 전에는 증권사 화면으로 확인하세요.

## 버픽 로그인 (Supabase)

`invest/` 의 로그인은 Supabase 프로젝트(`hzzmzpsjuovijtananmf`)를 씁니다. 로그인하지 않은 상태로 앱을 열면 로그인·가입 첫 화면이 먼저 뜨고, 로그인하면 메인 화면으로 들어갑니다. 이메일로 받은 인증 코드나 메일 속 링크로 로그인하고, 처음 로그인하면 자동 가입됩니다. 코드에는 공개용(publishable) 키만 들어 있습니다.

처음 한 번 Supabase 대시보드에서 할 일:

1. **SQL Editor**: `supabase/schema.sql` 전체를 붙여넣고 Run. 회원 정보 테이블(`profiles`)과 보안 규칙이 만들어집니다.
2. **Authentication → URL Configuration**: Site URL 은 `https://mopickapp.com/`, Redirect URLs 에 `https://mopickapp.com/**` 추가. (모픽은 `deploy-mopick` 워크플로가 `geniusbyun-kaka/mopick` 저장소로 복사해 `mopickapp.com` 으로 서비스합니다.)
3. (나중에) **Authentication → Emails**: 기본 메일에는 로그인 링크만 있습니다. 메일 양식은 SMTP(Gmail, Resend 등)를 연결해야 수정할 수 있고, 연결 후 `Magic Link` 와 `Confirm signup` 양식을 `supabase/email-template.html` 로 바꾸면 인증 코드 입력으로도 로그인됩니다. 홈 화면에 추가한 아이폰 앱에서는 메일 링크가 사파리로 열리므로 코드 방식이 필요합니다.
4. 앱에서 한 번 로그인한 뒤 SQL Editor 에서 `update public.profiles set is_admin = true, plan = 'max' where email = '내 이메일';` 을 실행하면 관리자가 됩니다.

회원 목록은 Authentication → Users, 구독 등급·관리자 여부는 Table Editor → profiles 에서 관리합니다. 회원은 자기 정보만 볼 수 있고 등급(plan)과 관리자 여부(is_admin)는 바꿀 수 없습니다.
