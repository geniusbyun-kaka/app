#!/usr/bin/env node
// 버핏 판정 시리즈: "버핏·멍거가 한국 시장에 투자한다면" 주간 자동 판정.
// DART OpenAPI 에서 상장사들의 연간 사업보고서 재무제표 10년치를 받아 제2 버크셔 투자원칙
// (scripts/buffett-rules.mjs · 2026-12-15 전면 적용)으로 판정한다.
//   0단계 트랙 분류: T1 훌륭한 기업 · T2 일시적 훼손 할인 · T3 구조적 디스카운트 딥밸류
//   재무 원칙 4개(필수 기준 10줄): 정상 이익력 · 영구 훼손 레드플래그 · 최악에도 살아남는 재무 ·
//                가격(정상 이익수익률 + 성장률 ≥ max(10%, 국고채 + 6%p))
// 2026-12-18 데이빗 결정: 점수 1위를 뽑던 주간 조커픽을 없애고, 시총 순서대로 매주 코스피·코스닥 1종목씩
// 판정하는 시리즈 하나로 정리했다. 회원 화면에는 100점 점수 대신 통과/탈락만 보인다.
// 2026-12-23 데이빗 결정: AI 가 판단하던 옛 원칙 1(사업·해자)을 없애고 재무 숫자로만 판정한다. DART 사업보고서 '사업의 개요'로 만드는
// 사업 모델 3~4줄(scripts/joker-biz.mjs)은 회사 소개로만 남는다. 원칙을 모두 통과한 종목은 회원에게 추천처럼 보일 수 있어서
// 관리자에게 푸시로 먼저 알린다 (scripts/admin-push.mjs). 운영진 판단은 판정에 넣지 않는다.
// GitHub Actions 에서 매주 실행되고, 결과 원문은 Supabase paid_content 에 올라간다 (scripts/paid-content.mjs).
//
// 결과물 (출력 폴더 기준):
//   joker-verdicts.json  버핏 판정 시리즈: 시총 상위 기업(scripts/kr-topcap.json)을 시총 순서대로
//                        통과/탈락 판정. 통과 종목만 소개하는 코너가 아니라 탈락 사유도 같이 보여준다
//   joker-biz.json     판정 시리즈 종목의 사업 모델 설명 캐시 (티커별 · 새 사업보고서가 나오면 다시 만든다)
//   candidates.json    전 상장사 중 게이트를 통과한 종목 전체와 지표 (운영진 참고용 · 회원 화면에는 안 나감)
//   meta.json          수집 진행률 (유니버스 대비 10년치 완비 비율 등)
//   dart/{corp}.json   회사별 연간 재무 캐시. 과거 연도는 다시 받지 않는다
//
// 사용법: DART_API_KEY=... node scripts/fetch-joker-picks.mjs [출력폴더]
//   DART_API_KEY   opendart.fss.or.kr 에서 무료 발급 (하루 20,000 건 한도)
//   MAX_CALLS      이번 실행의 DART 호출 상한 (기본 15000). 캐시가 차면 호출이 급감한다
//   MIN_COVER      픽을 뽑기 위한 최소 수집률 (기본 0.7). 그 전에는 진행률만 기록
//   DART_BASE, YAHOO_BASE 는 테스트용 오버라이드
//
// 산식 주의사항 (판정 로직은 scripts/buffett-rules.mjs 한 곳에만 둔다. 화면은 결과를 그대로 그린다):
//   정상 오너 어닝스 = 정상 순이익(정상 ROE × 최근 자본) + 감가상각·상각비 − min(감가상각비, CAPEX 중앙값)
//   순현금 = 현금및현금성자산 + 단기금융상품 − 차입금·사채
//   조커픽 스크리닝은 금융사·스팩·리츠·지주사를 이름 기준으로 제외 (판정 시리즈는 '추가 판정'으로 다룬다)

import { mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { yahooChart, withRetry } from "./yahoo.mjs";
import { SERIES_START, PUBLISHED_SEED, publishedEpisodes, freezeSeries, needsRejudge, unchecked } from "./joker-series.mjs";
import { R, RULES_VERSION, fundamentals, usableYears, shortYear, prePass, judge, hurdleOf } from "./buffett-rules.mjs";
import { claudeReady } from "./claude-translate.mjs";
import { bizSource, bizDescribe, BIZ_VERSION, DOC_PARSER } from "./joker-biz.mjs";
import { sendAdminPush } from "./admin-push.mjs";
import { notesOf } from "./dart-notes.mjs";

const OUT_DIR = process.argv[2] || "joker-out";
const KEY = process.env.DART_API_KEY?.trim();
const DART_BASE = process.env.DART_BASE || "https://opendart.fss.or.kr";
const MAX_CALLS = Number(process.env.MAX_CALLS || 15000);
const MIN_COVER = Number(process.env.MIN_COVER || 0.7);
// 실행 시간 예산: DART 가 느린 시간대에는 15,000건이 워크플로 타임아웃(300분) 안에 못 끝나
// 잡이 통째로 취소되고 그 실행의 캐시가 유실된다. 시간이 다 되면 수집을 멈추고
// 그때까지 모은 캐시를 발행하도록, 타임아웃보다 넉넉히 짧은 예산을 둔다.
const TIME_BUDGET_MIN = Number(process.env.TIME_BUDGET_MIN || 240);
// DART 응답이 느린 날에도 처리량을 지키기 위한 동시 요청 수 (공식 한도인 분당 1,000건보다 한참 낮다)
const CONCURRENCY = Number(process.env.CONCURRENCY || 4);
// 수집이 한도를 정확히 소진하면 통과 종목의 주식수·주가 조회가 굶는다 (5차 실행에서 실제 발생).
// 그 몫을 남겨두기 위해 수집 단계는 이 상한까지만 호출한다.
const COLLECT_CAP = MAX_CALLS - Math.min(800, Math.ceil(MAX_CALLS * 0.25)); // 가격·판정 시리즈 조회 몫을 남긴다
const T0 = Date.now();
if (!KEY) {
  console.error("[joker] DART_API_KEY 가 없습니다. opendart.fss.or.kr 에서 발급받아 리포 시크릿 DART_API_KEY 로 넣어주세요.");
  process.exit(1);
}

// 대상 회계연도: 사업보고서는 3월 말까지 제출되므로 5월 전에는 전전년도까지만 요구한다
const now = new Date();
const LAST_YEAR = now.getUTCFullYear() - (now.getUTCMonth() + 1 >= 5 ? 1 : 2);
const YEARS = Array.from({ length: 10 }, (_, i) => LAST_YEAR - 9 + i);

let KTB10Y = Number(process.env.KTB10Y || 4.3); // 국고채 10년물 % · scripts/kr-topcap.json 의 ktb10y 로 갱신 (가격 게이트 허들·DCF 할인율)
const BIZ_MAX = Number(process.env.BIZ_MAX || 40); // 한 번 실행에서 새로 만드는 사업 모델 설명 수 (나머지는 다음 주 · 시리즈 순서 앞쪽부터)
const HELD_NOTICE_AHEAD = 4; // 확인이 필요한 종목은 차례가 오기 몇 자리 전부터 관리자에게 알릴지
const MAX_PRICE_LOOKUPS = 200; // 주가·주식수 조회 상한 (시세 전 게이트 통과가 2026-12 기준 약 110개)

// 금융업·스팩·리츠·지주사는 산식이 맞지 않아 이름으로 거른다 (보수적: 애매하면 제외)
const EXCLUDE_NAME = /스팩|기업인수목적|리츠|위탁관리부동산|은행|증권|보험|카드|캐피탈|금융|생명|화재|해상|손해|저축|자산운용|투자자문|창업투자|벤처투자|인베스트|홀딩스|지주/;

// ── 버핏 판정 시리즈의 '추가 판정' (2026-12-06 David 결정 · 2026-12-15 제2 원칙에 맞춰 갱신) ──
// 조커픽 스크리닝은 위 제외 규칙과 10년 완비 조건을 그대로 지킨다. 판정 시리즈에서만 아래 종목도 판정한다.
//   1) 상장 10년 미만: 최근부터 끊김 없이 이어진 연도가 SERIES_MIN_YEARS 이상이면 그 연도 수로 계산
//      (예: 6년 기준이면 정상 ROE 는 6년 중앙값, 흑자 연도는 6년 중 5년, FCF 전환율은 6년 누적)
//   2) 금융업(은행·보험·증권 등): 제2 원칙의 금융주 트랙. FCF 전환율·매출 정체·이익률 추세는 판정 불가,
//      재무 생존은 순차입금 대신 ROA(중앙값 1% 이상)로 보고, 보험사의 합산비율은 사업보고서 숫자로 계산할 수 없어 판정 불가
//   3) 지주사(비금융): 연결재무제표 기준이면 일반 기업과 같은 산식이 맞으므로 전 기준 판정
//   4) 리츠: 일반 기업 산식으로 계산하되 차입이 구조적이라는 점을 비고에 적는다
// 2)~4) 는 extra: true 로 표시되어 회차(매주 집중분석)를 소비하지 않고 원래 시총 자리에 '추가 판정'으로 붙는다.
// 1) 상장 10년 미만 일반 기업은 2026-12-18 부터 정식 회차로 판정한다 (basis 로 N년 기준을 표기).
// kr-topcap.json 의 k: "infra" 는 철도·전력·통신망 같은 규제·인프라 업종: 순차입금 ÷ EBITDA 3.5배, 이자보상배율 3배로 완화
const SERIES_MIN_YEARS = 5;
const FIN_NAME = /은행|증권|보험|카드|캐피탈|금융|생명|화재|해상|손해|저축|자산운용|투자자문|창업투자|벤처투자|인베스트/;
// kr-topcap.json 항목의 k 값이 있으면 그것을, 없으면 이름으로 업종 성격을 정한다 (신한지주처럼 이름에 '금융'이 없는 금융지주는 k: "fin")
function corpKind(name, k) {
  if (k === "fin" || k === "holding" || k === "reit" || k === "normal") return k;
  if (/스팩|기업인수목적/.test(name)) return "spac";
  if (/리츠|위탁관리부동산/.test(name)) return "reit";
  if (FIN_NAME.test(name)) return "fin";
  if (/홀딩스|지주/.test(name)) return "holding";
  return "normal";
}

let calls = 0, budgetOut = false, timeOut = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function dart(pathname, params = {}, ms = 30000) {
  if (!timeOut && Date.now() - T0 > TIME_BUDGET_MIN * 60000) {
    timeOut = true;
    console.warn(`[joker] 시간 예산 ${TIME_BUDGET_MIN}분 도달 — 남은 조회는 다음 실행으로 미루고 지금까지의 캐시를 저장합니다`);
  }
  if (budgetOut || timeOut || calls >= MAX_CALLS) { budgetOut = true; return null; }
  calls++;
  const q = new URLSearchParams({ crtfc_key: KEY, ...params });
  const url = `${DART_BASE}/api/${pathname}?${q}`;
  let res;
  try {
    res = await withRetry(async () => {
      const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); // 매달리는 소켓은 끊고 재시도 (본문까지 이 시간 안에 받아야 한다)
      if (!r.ok) throw new Error(`${r.status} for ${pathname}`);
      return r;
    });
  } catch (err) {
    // 재시도까지 전부 실패하는 지속적 네트워크 오류 (예: DART 쪽 ECONNRESET).
    // 여기서 예외가 새 나가면 실행 전체가 죽고 이번 실행의 캐시가 유실되므로,
    // 한도 소진과 똑같이 수집을 멈추고 지금까지 모은 캐시를 저장하러 간다.
    const code = err?.cause?.code || err?.code || err?.message || err;
    console.warn(`[joker] DART 네트워크 오류가 계속됩니다 (${code}) — 남은 조회는 다음 실행으로 미루고 지금까지의 캐시를 저장합니다`);
    budgetOut = true;
    return null;
  }
  await sleep(50);
  return res;
}
async function dartJson(pathname, params) {
  const res = await dart(pathname, params);
  if (!res) return null;
  let j;
  try { j = await res.json(); } catch { return null; } // 본문이 끊긴 응답은 이 호출만 건너뛴다 (캐시에 기록 안 함)
  if (j.status === "020" || j.status === "021") { console.warn(`[joker] DART 사용 한도 도달 (status ${j.status}) — 남은 조회는 다음 실행으로 미룹니다`); budgetOut = true; return null; }
  // 800 = 시스템 점검 (2026-10-10 에 실제 발생). 이걸 "데이터 없음"으로 오인해 캐시에 null 을
  // 영구 기록하면 안 되므로, 한도 소진과 같이 수집을 멈추고 다음 실행으로 미룬다
  if (j.status === "800") { console.warn(`[joker] DART 시스템 점검 중 (status 800: ${j.message || ""}) — 남은 조회는 다음 실행으로 미룹니다`); budgetOut = true; return null; }
  return j;
}

// ── ZIP 안의 첫 XML 꺼내기 (corpCode.xml 은 ZIP 하나에 CORPCODE.xml 하나) ──
function unzipEntry(buf, nameRe) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("ZIP EOCD not found");
  const count = buf.readUInt16LE(e + 10);
  let off = buf.readUInt32LE(e + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("bad central directory");
    const method = buf.readUInt16LE(off + 10), csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28), extraLen = buf.readUInt16LE(off + 30), cmtLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    if (nameRe.test(name)) {
      const lnl = buf.readUInt16LE(lho + 26), lel = buf.readUInt16LE(lho + 28);
      const data = buf.subarray(lho + 30 + lnl + lel, lho + 30 + lnl + lel + csize);
      return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data);
    }
    off += 46 + nameLen + extraLen + cmtLen;
  }
  throw new Error(`ZIP entry ${nameRe} not found`);
}

// ── 상장사 목록: corpCode.xml (stock_code 가 있는 회사만) ──
// universe 는 스크리닝 대상 (금융·지주 등 제외), byStock 은 판정 시리즈용 전체 (제외 업종은 excluded 표시)
// DART 접속 장애(2026-10-10 의 UND_ERR_CONNECT_TIMEOUT 처럼)로 목록을 못 받으면 실행 전체가
// 죽는 대신 캐시로 계속한다: 지난 실행이 저장한 corp-code.json, 그것도 없으면 회사별 재무
// 캐시(dart/*.json)에서 목록을 재구성한다 (제외 업종·신규 상장사는 빠지는 축소 모드).
// 상장사 목록은 주 단위로 거의 안 변하므로, 재무 수집은 멈추더라도 기존 캐시와 야후 시세로
// 주간 픽·판정 시리즈는 그대로 나온다.
const UNIVERSE_RETRY_WAIT_MS = Number(process.env.UNIVERSE_RETRY_WAIT_MS || 90000);
// 목록은 주 1회만 새로 받는다: 같은 주에 작업을 다시 돌리면 지난번 목록을 그대로 쓴다 (DART 에 같은 큰 파일을 거듭 요청하지 않게 · 2026-12-26)
const UNIVERSE_FRESH_MS = 6 * 864e5;
async function fetchUniverse() {
  const cachePath = path.join(OUT_DIR, "corp-code.json");
  let corps = null, reuse = false;
  const saved = await readJson(cachePath, null);
  if (saved?.corps?.length && now - new Date(saved.updated) < UNIVERSE_FRESH_MS) {
    corps = saved.corps; reuse = true;
    console.log(`[joker] 상장사 목록은 ${String(saved.updated).slice(0, 10)} 에 받은 것을 그대로 씁니다 (주 1회만 새로 받음)`);
  }
  for (let attempt = 0; attempt < 2 && !corps; attempt++) {
    if (attempt) {
      if (timeOut) break; // 시간 예산 도달이면 재시도해도 소용없다
      console.warn(`[joker] ${Math.round(UNIVERSE_RETRY_WAIT_MS / 1000)}초 뒤 상장사 목록 조회를 한 번 더 시도합니다`);
      await sleep(UNIVERSE_RETRY_WAIT_MS);
      budgetOut = false; // 네트워크 오류로 내려간 수집 플래그를 풀고 재시도 (또 실패하면 다시 내려간다)
    }
    const res = await dart("corpCode.xml", {}, 180000); // 파일이 커서 30초로는 자주 끊겼다 (2026-11-28 이후 여러 번)
    if (!res) continue;
    let buf = null;
    try {
      buf = Buffer.from(await res.arrayBuffer());
      const xml = unzipEntry(buf, /corpcode\.xml/i).toString("utf8");
      const tag = (s, t) => (s.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1]?.trim() || "";
      const rows = [];
      for (const m of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
        const s = m[1];
        const stock = tag(s, "stock_code");
        if (!/^\d{6}$/.test(stock)) continue;
        rows.push({ code: tag(s, "corp_code"), stock, name: tag(s, "corp_name") });
      }
      if (rows.length) corps = rows;
    } catch (err) {
      // ZIP 이 아닌 응답은 보통 DART 의 오류 본문(키 만료·한도·점검 안내 등)이다. 원인 파악용으로 머리를 남긴다
      const head = buf ? buf.subarray(0, 300).toString("utf8").replace(/\s+/g, " ").trim() : "";
      console.warn(`[joker] corpCode.xml 파싱 실패 (${err?.message || err}) — 캐시로 폴백합니다${head ? ` · 응답 머리: ${head}` : ""}`);
    }
  }
  let universeSource = "live";
  if (corps) {
    if (!reuse) await writeFile(cachePath, JSON.stringify({ updated: now.toISOString(), corps }));
  } else {
    const cached = await readJson(cachePath, null);
    if (cached?.corps?.length) {
      console.warn(`[joker] corpCode.xml 을 받지 못해 지난 실행(${String(cached.updated).slice(0, 10)})의 상장사 목록 캐시로 계속합니다`);
      corps = cached.corps;
      universeSource = "cache";
    } else {
      // corp-code.json 도입 전의 joker 브랜치 캐시에는 목록 파일이 없다 — 재무 캐시에서 재구성
      corps = [];
      try {
        for (const f of await readdir(path.join(OUT_DIR, "dart"))) {
          if (!f.endsWith(".json")) continue;
          const c = await readJson(path.join(OUT_DIR, "dart", f), null);
          if (c?.code && c?.stock && c?.name) corps.push({ code: c.code, stock: c.stock, name: c.name });
        }
      } catch {}
      if (!corps.length) throw new Error("corpCode.xml 을 받지 못했고 폴백할 캐시도 없습니다 (corp-code.json · dart/*.json)");
      console.warn(`[joker] corpCode.xml 을 받지 못해 재무 캐시에서 상장사 ${corps.length}개 목록을 재구성해 계속합니다 (판정 제외 업종·신규 상장사는 이번 실행에서 빠집니다)`);
      universeSource = "dart-cache";
    }
  }
  const out = [], byStock = new Map();
  for (const { code, stock, name } of corps) {
    const corp = { code, stock, name, excluded: EXCLUDE_NAME.test(name) };
    byStock.set(stock, corp);
    if (!corp.excluded) out.push(corp);
  }
  return { universe: out, byStock, universeSource };
}

// ── 연간 재무제표 한 해치 → 필요한 숫자만 추출 ──
const num = (s) => { const v = Number(String(s ?? "").replace(/,/g, "")); return Number.isFinite(v) ? v : null; };
function extractYear(list) {
  const isIS = (it) => it.sj_div === "IS" || it.sj_div === "CIS"; // 포괄손익계산서만 내는 회사도 있다
  const first = (pred) => { for (const it of list) if (pred(it)) { const v = num(it.thstrm_amount); if (v != null) return v; } return null; };
  const sumAbs = (pred) => { let s = null; for (const it of list) if (pred(it)) { const v = num(it.thstrm_amount); if (v != null) s = (s ?? 0) + Math.abs(v); } return s; };
  const byId = (ids, sj) => (it) => ids.includes(it.account_id) && (!sj || sj(it));
  const byNm = (re, sj, ex) => (it) => sj(it) && re.test(it.account_nm || "") && !(ex && ex.test(it.account_nm || ""));
  const BS = (it) => it.sj_div === "BS", CF = (it) => it.sj_div === "CF";
  const rev = first(byId(["ifrs-full_Revenue", "ifrs_Revenue"], isIS)) ?? first(byNm(/^매출액$|^수익\(매출액\)$|^매출$/, isIS))
    ?? first(byNm(/^영업수익$/, isIS)); // 일부 회사(바이오·서비스 등)는 매출액 대신 영업수익으로 적는다 (리가켐바이오 2022~2024 사례)
  const op = first(byId(["dart_OperatingIncomeLoss"], isIS)) ?? first(byNm(/^영업이익(\(손실\))?$/, isIS));
  const ni = first(byId(["ifrs-full_ProfitLossAttributableToOwnersOfParent"], isIS))
    ?? first(byNm(/지배기업.*(순이익|지분)|지배주주.*순이익/, isIS))
    ?? first(byId(["ifrs-full_ProfitLoss", "ifrs_ProfitLoss"], isIS))
    ?? first(byNm(/^당기순이익(\(손실\))?$/, isIS));
  const eq = first(byId(["ifrs-full_EquityAttributableToOwnersOfParent", "ifrs_EquityAttributableToOwnersOfParent"], BS))
    ?? first(byId(["ifrs-full_Equity", "ifrs_Equity"], BS)) ?? first(byNm(/^자본총계$/, BS));
  const liab = first(byId(["ifrs-full_Liabilities", "ifrs_Liabilities"], BS)) ?? first(byNm(/^부채총계$/, BS));
  const cfo = first(byId(["ifrs-full_CashFlowsFromUsedInOperatingActivities", "ifrs_CashFlowsFromUsedInOperatingActivities"], CF))
    ?? first(byNm(/영업활동.*현금흐름/, CF));
  const capex = sumAbs(byNm(/유형자산의?\s*취득|무형자산의?\s*취득/, CF))
    // 일부 회사는 설비투자를 자산 항목별로 쪼개 적는다 (예: 리노공업 2016 '토지의 취득'·'기계장치의 취득').
    // 합산 항목이 없을 때만 항목별 취득을 모은다. 금융상품·관계기업 등 투자 취득은 이름에 안 걸린다
    ?? sumAbs(byNm(/(토지|건물|구축물|기계장치|차량운반구|공구|비품|시설장치|건설중인자산|사용권자산|산업재산권|소프트웨어|개발비|기타의?유형자산|기타의?무형자산)의?\s*취득/, CF));
  const dep = sumAbs(byNm(/감가상각|상각비/, CF, /대손|손상|미상각/));
  const cash = (first(byId(["ifrs-full_CashAndCashEquivalents", "ifrs_CashAndCashEquivalents"], BS)) ?? first(byNm(/^현금\s*(및\s*현금)?\s*성\s*자산/, BS)) ?? 0)
    + (sumAbs(byNm(/단기금융상품/, BS)) ?? 0);
  // 차입금. 회사마다 이름이 달라 '차입부채' · '유동성장기부채' · '유동성사채' · '전환사채' 도 함께 더한다 (bw: 이 방식으로 읽은 데이터).
  // 재무상태표에 '금융부채' 로만 묶어 적은 회사(한국전력 등)는 차입금 줄이 없으므로 fl 에 금융부채 합계를 남겨 0원으로 오해하지 않게 한다 (2026-12-26)
  const borrowed = sumAbs(byNm(/차입금|차입부채|사채|유동성\s*장기\s*부채/, BS, /할인|할증|전환권|신주인수권|이자|리스|자산|담보/));
  const borrow = borrowed ?? 0;
  const fl = borrowed == null ? sumAbs(byNm(/금융\s*부채/, BS, /비금융|리스|파생|공정가치/)) ?? 0 : 0;
  // 이자비용 (이자보상배율용). 손익계산서에 따로 안 적는 회사는 null 로 남아 판정에서 빠진다
  const intExp = sumAbs(byNm(/이자비용/, isIS));
  // 자기주식 취득·처분 (주주환원 수익률용 · 현금흐름표)
  const tsBuy = sumAbs(byNm(/자기주식.*취득/, CF));
  const tsSell = sumAbs(byNm(/자기주식.*처분/, CF));
  // 기본주당이익과, 이 보고서가 다시 적은 전년 EPS·순이익 (분할·무상증자 보정용 · buffett-rules.mjs earnSeries)
  const row = (pred) => list.find((it) => pred(it) && it.thstrm_amount && num(it.thstrm_amount) != null);
  const notCommon = /우선주|중단|계속/;
  const epsRow = row((it) => isIS(it) && it.account_id === "ifrs-full_BasicEarningsLossPerShare" && !notCommon.test(it.account_nm || ""))
    ?? row(byNm(/기본.*주당.*(이익|손익|손실)/, isIS, notCommon)) ?? row(byNm(/^(보통주)?\s*주당\s*(순|당기순)?(이익|손익)/, isIS, /희석|우선주|중단|계속/));
  const niRow = row((it) => isIS(it) && num(it.thstrm_amount) === ni && it.frmtrm_amount);
  const eps = num(epsRow?.thstrm_amount), epsP = epsRow?.frmtrm_amount ? num(epsRow.frmtrm_amount) : null, niP = niRow ? num(niRow.frmtrm_amount) : null;
  if (ni == null || eq == null) return null; // 최소한 순이익·자본이 없으면 못 쓴다
  return { rev, op, ni, eq, liab, cfo, capex, dep, cash, borrow, fl, bw: 1, intExp, tsBuy, tsSell, eps: epsRow ? eps : null, epsP, niP, x2: 1 }; // x2 = 보강된 추출기(영업수익·항목별 설비투자 폴백)로 뽑은 데이터
}
// 늘 연결(CFS)부터 찾고, 없을 때만 별도(OFS)를 쓴다. 예전에는 한 해라도 별도였던 회사는 그 뒤로 별도부터 찾아서,
// 자회사가 생긴 뒤의 연도까지 별도 숫자가 섞였다 (2026-12-26 에코프로비엠 2025년 매출 9,650억 · 연결은 2조 5,316억)
// 반환: undefined = 한도 소진, null = 데이터 없음, { data, fs } = 성공(어느 재무제표였는지 포함)
async function fetchYear(corp, year) {
  for (const fs of ["CFS", "OFS"]) {
    const j = await dartJson("fnlttSinglAcntAll.json", { corp_code: corp.code, bsns_year: String(year), reprt_code: "11011", fs_div: fs });
    if (j == null) return undefined; // 한도 소진 — 캐시에 기록하지 않는다
    // 013 = 자료 없음. 그 밖의 오류를 '연결 없음'으로 보고 별도를 저장하지 않게 다음 실행으로 미룬다
    if (j.status !== "000" && j.status !== "013") { console.warn(`[joker] ${corp.name} ${year} ${fs}: status ${j.status} ${j.message || ""}`); return undefined; }
    if (j.status === "013" || !j.list?.length) continue;
    const y = extractYear(j.list);
    if (y) return { data: { ...y, fs }, fs };
  }
  return null; // 조회했지만 데이터 없음 (다시 받지 않는다)
}

// ── 그 해 실적이 몇 개월치인지 (주요계정 API 의 당기 기간). undefined = 못 받음, null = 기간을 알 수 없음 ──
async function fetchMonths(corp, year) {
  const j = await dartJson("fnlttSinglAcnt.json", { corp_code: corp.code, bsns_year: String(year), reprt_code: "11011" });
  if (j == null || (j.status !== "000" && j.status !== "013")) return undefined;
  let days = 0;
  for (const it of j.list || []) {
    const m = it.sj_div === "IS" && String(it.thstrm_dt || "").match(/(\d{4})\.(\d{2})\.(\d{2})\s*~\s*(\d{4})\.(\d{2})\.(\d{2})/);
    if (m) days = Math.max(days, (Date.UTC(m[4], m[5] - 1, m[6]) - Date.UTC(m[1], m[2] - 1, m[3])) / 864e5 + 1);
  }
  return days > 0 ? Math.max(1, Math.round(days / 30.44)) : null;
}

// ── 발행주식수 (자사주 제외 유통주식수, 보통주) ──
async function fetchShares(corp, year) {
  const j = await dartJson("stockTotqySttus.json", { corp_code: corp.code, bsns_year: String(year), reprt_code: "11011" });
  if (j == null) return undefined;
  if (j.status !== "000" || !j.list?.length) return null;
  const row = j.list.find((x) => /보통주/.test(x.se || "")) || j.list.find((x) => /합계/.test(x.se || ""));
  if (!row) return null;
  const distb = num(row.distb_stock_co);
  if (distb > 0) return distb;
  const issued = num(row.now_to_isu_stock_totqy) ?? num(row.istc_totqy);
  return issued > 0 ? issued - (num(row.tesstk_co) || 0) : null;
}

// 주식수 검증: DART 주식총수 공시에 단위를 잘못 넣은 회사가 있다 (2026-12 네오팜: 15,641,256주를
// 15,641,256,000주로 공시 → 시총 363조, FCF 수익률 0%로 오판). 현재가 × 주식수 ÷ 자기자본(PBR)이
// 비현실적으로 크면 천 단위 오기로 보고 1,000으로 나눠 보고, 그래도 안 맞으면 주식수를 버린다.
const PBR_MAX = 100;
function saneShares(shares, eqWon, price, name) {
  if (!(shares > 0) || !(eqWon > 0) || !(price > 0)) return shares;
  const pbr = (price * shares) / eqWon;
  if (pbr <= PBR_MAX) return shares;
  if (shares % 1000 === 0 && pbr / 1000 <= PBR_MAX) {
    console.log(`[joker] ${name} 주식수 보정 — 공시 ${shares.toLocaleString()}주는 PBR ${Math.round(pbr)}배라 천 단위 오기로 보고 ${(shares / 1000).toLocaleString()}주로 계산`);
    return shares / 1000;
  }
  console.log(`[joker] ${name} 주식수 제외 — 공시 ${shares.toLocaleString()}주는 PBR ${Math.round(pbr)}배라 신뢰할 수 없음`);
  return null;
}

// ── 판정 재료: 연도별 재무 → 제2 원칙 숫자 (scripts/buffett-rules.mjs) ──
// opts.minYears 가 10보다 작으면(판정 시리즈 추가 판정) 최근부터 끊김 없이 이어진 연도만으로 계산한다.
const fundOf = (years, opts = {}) => fundamentals(years, YEARS, opts);

// ── 현재가 + 20일 평균 거래대금 + 52주 밴드: 야후 1년치 한 번에 (KRX 는 .KS 코스피 / .KQ 코스닥) ──
// asOf(YYYY-MM-DD, 한국 날짜)를 주면 그날까지의 종가만 본다: 이미 공개한 회차를 새 기준으로 다시 판정할 때 주가는 공개 당시 그대로 쓴다
const kstDay = (t) => new Date(t * 1000 + 9 * 3600e3).toISOString().slice(0, 10);
async function fetchPrice(stock, asOf = null) {
  for (const [suffix, market] of [[".KS", "코스피"], [".KQ", "코스닥"]]) {
    try {
      let { rows } = await yahooChart(stock + suffix, { range: asOf ? "2y" : "1y", interval: "1d" });
      if (asOf) {
        const from = `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}`;
        rows = rows.filter((r) => kstDay(r.t) >= from && kstDay(r.t) <= asOf);
      }
      const c = rows.at(-1)?.c;
      if (c > 0) {
        const vals = rows.slice(-R.liqDays).map((r) => (r.c || 0) * (r.v || 0)).filter((v) => v > 0);
        const avgValueEok = vals.length ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length / 1e8) * 10) / 10 : null;
        let lo52 = Infinity, hi52 = -Infinity;
        for (const r of rows) { if (r.c > 0) { if (r.c < lo52) lo52 = r.c; if (r.c > hi52) hi52 = r.c; } }
        // 이 가격이 어느 거래일의 것인지 (한국 날짜). 판정 근거에 '주가 …일 종가 기준' 으로 적는다
        const date = kstDay(rows.at(-1).t);
        return { price: c, date, market, avgValueEok, lo52: isFinite(lo52) ? lo52 : null, hi52: isFinite(hi52) ? hi52 : null };
      }
    } catch {}
  }
  return null;
}

// ── 감사의견 (원칙 2 회계 레드플래그): 최근 사업보고서에 실린 3개 사업연도 의견 중 한정·부적정·의견거절이 있으면 플래그 ──
// 반환: undefined = 한도 소진, null = 확인 못 함, { ok, text }
async function fetchAudit(corp, year) {
  const j = await dartJson("accnutAdtorNmNdAdtOpinion.json", { corp_code: corp.code, bsns_year: String(year), reprt_code: "11011" });
  if (j == null) return undefined;
  if (j.status !== "000" || !j.list?.length) return null;
  const ops = j.list.map((x) => String(x.adt_opinion || "").trim()).filter((o) => o && o !== "-");
  if (!ops.length) return null;
  const bad = ops.find((o) => /한정|부적정|거절/.test(o));
  return bad ? { ok: false, text: bad.slice(0, 20) } : { ok: true, text: "적정" };
}

// ── 최대주주(특수관계인 포함) 기말 지분율 % — 없거나 못 읽으면 null (제외하지 않고 검토에서 본다) ──
async function fetchMajorHolder(corp, year) {
  const j = await dartJson("hyslrSttus.json", { corp_code: corp.code, bsns_year: String(year), reprt_code: "11011" });
  if (j == null) return undefined; // 한도 소진
  if (j.status !== "000" || !j.list?.length) return null;
  const total = j.list.find((x) => /^계$|합\s*계/.test(String(x.nm || "").trim()));
  let rt = num(total?.trmend_posesn_stock_qota_rt) ?? num(total?.bsis_posesn_stock_qota_rt);
  if (rt == null) { // 합계 행이 없으면 행별 기말 지분율 합
    for (const x of j.list) { const v = num(x.trmend_posesn_stock_qota_rt); if (v != null) rt = (rt ?? 0) + v; }
  }
  return rt != null && rt > 0 && rt <= 100 ? Math.round(rt * 10) / 10 : null;
}

// ── 배당에 관한 사항: 주당 배당 삭감 플래그 + 현금배당 총액(억원 · 주주환원 수익률용) ──
async function fetchDividendInfo(corp, year) {
  const j = await dartJson("alotMatter.json", { corp_code: corp.code, bsns_year: String(year), reprt_code: "11011" });
  if (j == null) return undefined; // 한도 소진
  if (j.status !== "000" || !j.list?.length) return null;
  const row = j.list.find((x) => /주당\s*현금배당금/.test(x.se || "") && (!x.stock_knd || /보통/.test(x.stock_knd)));
  let cut = null;
  if (row) {
    const cur = num(row.thstrm), prev = num(row.frmtrm);
    if (cur != null && prev != null) cut = prev > 0 && cur < prev;
  }
  const totRow = j.list.find((x) => /현금배당금총액/.test(x.se || ""));
  const totEok = totRow ? (num(totRow.thstrm) != null ? Math.round(num(totRow.thstrm) / 100) : null) : null; // 백만원 → 억원
  // 최근 3개년 현금배당금총액 (억원, 최근 → 과거). '-' 는 배당이 없던 해라 0
  const hist = totRow ? [totRow.thstrm, totRow.frmtrm, totRow.lwfr].map((v) => Math.round((num(v) ?? 0) / 100)) : null;
  return { cut, totEok, hist };
}

const readJson = async (p, fb) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return fb; } };

// 최근 사업보고서 원문 XML. 가장 최근 것이 원문 파일이 없는 '[첨부정정]' 문서면 그 앞의 같은 사업연도 보고서를 받는다
// (2026-12-26: 한화에어로스페이스 · 삼성화재가 매주 이 이유로 실패했다)
// 반환: { xml, item } · 사업보고서를 못 찾으면 null · DART 를 못 받으면 undefined
async function fetchReport(corp) {
  const j = await dartJson("list.json", { corp_code: corp.code, bgn_de: `${LAST_YEAR}0101`, pblntf_detail_ty: "A001", page_count: "20" });
  if (!j) return undefined;
  const all = (j.list || []).filter((x) => /사업보고서/.test(x.report_nm || ""));
  if (!all.length) return null;
  const period = (x) => (x.report_nm.match(/\((\d{4}\.\d{2})\)/) || [])[1];
  for (const item of all.filter((x) => period(x) === period(all[0])).slice(0, 4)) {
    const buf = await dartDocument(item.rcept_no, corp.name);
    if (buf === false) continue; // 원문 파일이 없는 정정 문서
    if (!buf) return undefined;
    try {
      let raw;
      try { raw = unzipEntry(buf, new RegExp(`^${item.rcept_no}\\.xml$`)); } catch { raw = unzipEntry(buf, /\.xml$/i); }
      const head = raw.subarray(0, 200).toString("latin1");
      return { item, xml: /encoding=["']?(euc-kr|ks_c_5601)/i.test(head) ? new TextDecoder("euc-kr").decode(raw) : raw.toString("utf8") };
    } catch (e) {
      // 압축이 깨졌거나 형식이 다르면 회사 이름만으로 쓰지 않고 다음 실행에서 다시 받는다
      console.warn(`[joker] ${corp.name} 사업보고서 본문을 읽지 못했습니다 (${e.message}) — 다음 실행에서 다시`);
      return undefined;
    }
  }
  console.warn(`[joker] ${corp.name} 사업보고서 원문 파일이 DART 에 없습니다 — 다음 실행에서 다시`);
  return undefined;
}

// 판정 시리즈 사업 모델 설명용: 최근 사업보고서 본문에서 '사업의 개요'·'주요 제품 및 서비스'를 꺼낸다 (회사당 2건 · 연 1회)
// 반환: { overview, products, report } · 사업보고서를 못 찾으면 null · DART 를 못 받으면 undefined
async function fetchBizSource(corp) {
  const got = await fetchReport(corp);
  if (!got) return got; // 못 받았으면 설명을 만들지 않고 다음 실행에서 다시 (회사 이름만으로 쓰지 않는다)
  const { xml, item } = got, src = bizSource(xml);
  if (!src.overview) {
    // 다음에 고칠 수 있게 이 회사 보고서의 절 제목을 남긴다
    const titles = [...xml.matchAll(/<TITLE[^>]*>([\s\S]*?)<\/TITLE>/gi)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
    console.warn(`[joker] ${corp.name} 사업보고서에서 '사업의 개요'를 찾지 못했습니다 (회사 이름으로만 설명) · 제목 ${titles.length}개: ${titles.slice(0, 40).join(" / ").slice(0, 900)}`);
  }
  return { ...src, report: item.report_nm, noDoc: !src.overview };
}
// 사업보고서 본문 ZIP 은 큰 회사면 수십 MB 라 일반 조회의 30초 제한으로는 못 받는다
// (2026-12-18 첫 실행에서 40개 중 30개가 시간 초과로 회사 이름만으로 설명됨). 따로 3분 제한, 3번까지 다시 시도한다
// 반환: ZIP 버퍼 · 원문 파일이 없는 문서면 false · 못 받으면 null
let docFails = 0; // 연달아 못 받은 원문 수. 2건이면 DART 원문 서버에 문제가 있는 것으로 보고 이번 실행에서는 더 묻지 않는다
async function dartDocument(rcept, name) {
  if (docFails >= 2) return null;
  let last;
  for (let a = 0; a < 3; a++) {
    if (budgetOut || timeOut || calls >= MAX_CALLS) return null;
    calls++;
    try {
      const r = await fetch(`${DART_BASE}/api/document.xml?${new URLSearchParams({ crtfc_key: KEY, rcept_no: rcept })}`, { signal: AbortSignal.timeout(180000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      // 정상 응답은 ZIP(PK). 아니면 DART 가 HTTP 200 으로 돌려준 오류 본문이다 (2026-12-18 한화에어로스페이스)
      if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) {
        const head = buf.subarray(0, 300).toString("utf8").replace(/\s+/g, " ");
        if (/파일이 존재하지 않습니다/.test(head)) return false; // 다시 물어도 같은 답이라 재시도하지 않는다
        throw new Error(`ZIP 이 아닌 응답 ${buf.length}바이트: ${(head.match(/<message>([^<]*)/)?.[1] || head).slice(0, 120)}`);
      }
      docFails = 0;
      return buf;
    } catch (e) { last = e; if (a < 2) await sleep(5000 * (a + 1)); }
  }
  if (++docFails === 2) console.warn("[joker] 사업보고서 원문을 연달아 받지 못해 이번 실행에서는 더 묻지 않습니다");
  console.warn(`[joker] ${name} 사업보고서 본문을 받지 못했습니다 (${last?.message || last}) — 다음 실행에서 다시`);
  return null;
}

async function main() {
  await mkdir(path.join(OUT_DIR, "dart"), { recursive: true });
  // 판정 시리즈 대상 목록 + 국고채 10년물 금리 설정 (가격 게이트 허들 · DCF 할인율). 분기 점검 때 함께 갱신한다
  const topcapPath = process.env.TOPCAP_FILE || new URL("./kr-topcap.json", import.meta.url).pathname;
  const topcap = await readJson(topcapPath, null);
  if (!process.env.KTB10Y && topcap?.ktb10y > 0) KTB10Y = Number(topcap.ktb10y);
  console.log(`[joker] 가격 게이트 허들: 정상 이익수익률 + 성장률 ≥ ${hurdleOf(KTB10Y).toFixed(1)}% (국고채 10년물 ${KTB10Y}% + ${R.hurdleSpread}%p, 하한 ${R.hurdleFloor}%)`);
  const { universe, byStock, universeSource } = await fetchUniverse();
  console.log(`[joker] 유니버스 ${universe.length}개 회사 (금융·스팩·리츠·지주 제외${universeSource === "live" ? "" : ` · 목록 출처: ${universeSource}`}) · 대상 연도 ${YEARS[0]}~${LAST_YEAR}`);

  // 회사별 캐시를 한 번에 읽어둔다 (조회는 아직 안 함)
  const entries = [];
  for (const corp of universe) {
    const cachePath = path.join(OUT_DIR, "dart", `${corp.code}.json`);
    entries.push({ corp, cachePath, cache: await readJson(cachePath, { code: corp.code, stock: corp.stock, name: corp.name, years: {} }) });
  }

  // 시세·지분·배당·감사의견: 회사 캐시에 연 단위로 저장해 다시 받지 않는다 (조커픽 후보와 판정 시리즈 공용)
  const saveCache = (e) => writeFile(e.cachePath, JSON.stringify(e.cache));
  const cachedFetch = async (e, key, fn) => {
    let v = e.cache[`${key}Year`] === LAST_YEAR ? e.cache[key] : undefined;
    if (v === undefined && !budgetOut) {
      v = await fn(e.corp, LAST_YEAR);
      if (v !== undefined) { e.cache[key] = v; e.cache[`${key}Year`] = LAST_YEAR; await saveCache(e); }
    }
    return v ?? null;
  };
  // 반환: { shares, quote, mh, div, audit } (못 구한 값은 null)
  async function marketOf(e, asOf = null) {
    let shares = e.cache.sharesYear === LAST_YEAR ? e.cache.shares : null;
    if (!shares && !budgetOut) {
      shares = await fetchShares(e.corp, LAST_YEAR);
      if (shares === undefined) shares = null;
      else { e.cache.shares = shares; e.cache.sharesYear = LAST_YEAR; await saveCache(e); }
    }
    const quote = shares ? await fetchPrice(e.corp.stock, asOf).catch(() => null) : null;
    if (quote) shares = saneShares(shares, e.cache.years[LAST_YEAR]?.eq, quote.price, e.corp.name);
    const mh = await cachedFetch(e, "mh", fetchMajorHolder);
    let div = await cachedFetch(e, "div", fetchDividendInfo);
    // 3년 배당(hist)이 없는 예전 캐시는 한 번만 다시 받는다. 못 받으면 예전 값을 그대로 쓴다 (2026-12-23)
    if (div && div.hist === undefined && !budgetOut) {
      const d = await fetchDividendInfo(e.corp, LAST_YEAR);
      if (d) { div = e.cache.div = d; await saveCache(e); }
    }
    const audit = await cachedFetch(e, "audit", fetchAudit);
    return { shares: shares || null, quote, mh, div, audit };
  }
  const mktArgs = (m, ticker) => ({
    price: m.quote?.price, shares: m.shares, hi52: m.quote?.hi52, lo52: m.quote?.lo52, avgValueEok: m.quote?.avgValueEok,
    majorHolder: m.mh, divTotEok: m.div?.totEok ?? null, divHistEok: m.div?.hist ?? null, divCut: m.div?.cut ?? null, audit: m.audit, ktb: KTB10Y,
  });

  // 시세 전 게이트(원칙 1·2·3)를 통과한 종목의 시세를 받아 트랙·가격 게이트·점수까지 판정해 후보 목록에 넣는다.
  // 수집 전과 후에 각각 부르므로, 수집이 어떤 이유(한도·시간·네트워크)로 끝나도
  // 기존 캐시로 통과한 종목의 픽 후보는 항상 확보되어 있다 (5차 실행에서 굶었던 문제의 근본 해결).
  const candidates = new Map();
  const rejected = new Set(); // 판정이 끝나 후보가 못 된 종목 (다음 루프에서 다시 조회하지 않게)
  const priceCandidates = async () => {
    for (const e of entries) {
      if (candidates.has(e.corp.stock) || rejected.has(e.corp.stock) || candidates.size + rejected.size >= MAX_PRICE_LOOKUPS) continue;
      let f = fundOf(e.cache.years);
      if (!f || !prePass(f)) continue;
      // 이자보상배율 도입 전 캐시는 intExp 가 없다. 후보는 여기서 바로 최신 연도를 다시 받아 채운다
      if (e.cache.years[LAST_YEAR] && (e.cache.years[LAST_YEAR].intExp === undefined || e.cache.years[LAST_YEAR].tsBuy === undefined) && !budgetOut) {
        const got = await fetchYear(e.corp, LAST_YEAR);
        if (got) e.cache.years[LAST_YEAR] = got.data;
        else if (got === null) { e.cache.years[LAST_YEAR].intExp = null; e.cache.years[LAST_YEAR].tsBuy = null; }
        if (got !== undefined) {
          await saveCache(e);
          f = fundOf(e.cache.years);
          if (!f || !prePass(f)) { rejected.add(e.corp.stock); continue; }
        }
      }
      const m = await marketOf(e);
      if (!m.shares || !m.quote) continue;
      const j = judge(f, mktArgs(m, e.corp.stock));
      // 매매 가능성 사전 필터 (버핏 기준이 아니라, 회원이 실제로 사고팔 수 있는지)
      if (j.liq && !j.liq.pass) {
        rejected.add(e.corp.stock);
        console.log(`[joker] ${e.corp.name} 제외 — ${R.liqDays}일 평균 거래대금 ${j.liq.value}억원 < ${R.liqEok}억원`);
        continue;
      }
      if (j.verdict === "fail" || j.verdict === "nodata") { rejected.add(e.corp.stock); continue; }
      candidates.set(e.corp.stock, {
        name: e.corp.name, ticker: e.corp.stock, market: m.quote.market, price: Math.round(m.quote.price), shares: m.shares,
        ...j, source: `DART ${LAST_YEAR} 사업보고서 (연결)`,
      });
      console.log(`[joker] 후보 ${e.corp.name} — ${j.track} · 숫자 게이트 통과 · ${j.score.total}점`);
    }
  };

  // 1) 수집 전에 먼저, 지금 캐시로 통과한 종목의 가격부터 확보한다
  await priceCandidates();
  if (candidates.size) console.log(`[joker] 기존 캐시 기준 픽 후보 ${candidates.size}개 가격 확보`);

  // 2) 회사별 10년치 재무 수집 (이번 실행 한도 안에서 빈 곳만 채운다).
  // DART 가 요청당 응답을 느리게 줄 때가 있어(한 건에 수 초) 워커 여러 개로 동시에 받는다.
  const processCorp = async (e) => {
    let dirty = false;
    // 이자보상배율 도입으로 intExp 가 없는 예전 캐시는 최신 연도만 다시 받아 채운다 (회사당 1회)
    if (e.cache.years[LAST_YEAR] && (e.cache.years[LAST_YEAR].intExp === undefined || e.cache.years[LAST_YEAR].tsBuy === undefined) && !budgetOut && calls < COLLECT_CAP) {
      const got = await fetchYear(e.corp, LAST_YEAR);
      if (got) { e.cache.years[LAST_YEAR] = got.data; dirty = true; }
      else if (got === null) { e.cache.years[LAST_YEAR].intExp = null; e.cache.years[LAST_YEAR].tsBuy = null; dirty = true; } // 못 받으면 null 로 마킹해 반복 방지
    }
    // 매출·설비투자 항목 누락 보정: 옛 추출기는 '영업수익'이나 항목별 설비투자를 못 읽어 null 로
    // 저장했고, 한 해만 비어도 10년 판정이 통째로 막혔다 (약 175개 회사 · 리노공업 2016 등).
    // 보강된 추출기(x2)로 그 연도만 한 번씩 다시 받고, 그래도 비면 x2 마킹으로 반복을 막는다
    for (const y of YEARS) {
      const v = e.cache.years[y];
      if (!v || v.x2 || (v.rev != null && v.capex != null) || budgetOut || calls >= COLLECT_CAP) continue;
      const got = await fetchYear(e.corp, y);
      if (got === undefined) break; // 한도 소진 — 마킹하지 않고 다음 실행에서 이어서
      e.cache.years[y] = got ? got.data : { ...v, x2: 1 };
      dirty = true;
    }
    // 최신 연도부터 조회: 최신이 없으면(신규 상장 등) 과거 조회를 건너뛴다
    for (const y of [...YEARS].reverse()) {
      if (e.cache.years[y] !== undefined || budgetOut || calls >= COLLECT_CAP) continue;
      const got = await fetchYear(e.corp, y);
      if (got === undefined) break; // 한도 소진
      e.cache.years[y] = got ? got.data : null;
      dirty = true;
      if (y === LAST_YEAR && got === null) { for (const yy of YEARS) if (e.cache.years[yy] === undefined) { e.cache.years[yy] = null; } break; }
    }
    if (dirty) await writeFile(e.cachePath, JSON.stringify(e.cache));
  };
  // 판정 시리즈 추가 판정용: 스크리닝 유니버스 밖(금융·지주·리츠)인 시총 상위 종목도 재무를 모은다.
  // 조커픽 후보(entries)에는 넣지 않는다. 회사당 최초 1회 10건 안팎이고 이후는 캐시
  const seriesExtra = [];
  for (const t of [...(topcap?.kospi || []), ...(topcap?.kosdaq || [])]) {
    const corp = byStock.get(t.t);
    if (!corp?.excluded || corpKind(corp.name, t.k) === "spac") continue;
    const cachePath = path.join(OUT_DIR, "dart", `${corp.code}.json`);
    seriesExtra.push({ corp, cachePath, cache: await readJson(cachePath, { code: corp.code, stock: corp.stock, name: corp.name, years: {} }) });
  }
  for (const e of seriesExtra) { if (budgetOut || calls >= COLLECT_CAP) break; await processCorp(e); }

  let ci = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (ci < entries.length && !budgetOut && calls < COLLECT_CAP) await processCorp(entries[ci++]);
  }));

  // 3) 수집으로 새로 통과한 종목도 남은 한도 안에서 가격을 확보한다
  await priceCandidates();

  let complete = 0, passed = 0;
  for (const e of entries) {
    if (YEARS.every((y) => e.cache.years[y] !== undefined)) complete++;
    const f = fundOf(e.cache.years);
    if (f && prePass(f)) passed++;
  }
  const cover = complete / Math.max(universe.length, 1);
  console.log(`[joker] 10년치 수집 완료 ${complete}/${universe.length} (${(cover * 100).toFixed(1)}%) · 이번 실행 DART 호출 ${calls}건 · 시세 전 게이트(원칙 1·2·3) 통과 ${passed}개`);

  // 점수 높은 순 (같으면 안전마진 큰 순)
  const candList = [...candidates.values()].sort((a, b) => b.score.total - a.score.total || (b.internal.margin ?? -9) - (a.internal.margin ?? -9));
  await writeFile(path.join(OUT_DIR, "candidates.json"), JSON.stringify({ updated: now.toISOString(), lastYear: LAST_YEAR, coverage: cover, rules: RULES_VERSION, candidates: candList }, null, 1));

  // ── 버핏 판정 시리즈: 시총 상위 기업(scripts/kr-topcap.json)을 통과/탈락 판정 ──
  // 통과 종목만 소개하는 코너가 아니다: 탈락이면 어떤 기준에서 왜 탈락했는지를 그대로 보여준다.
  if (topcap) {
    const entryByStock = new Map([...entries, ...seriesExtra].map((e) => [e.corp.stock, e]));
    // 판정에 쓰는 재무 숫자 바로잡기 (회사당 한 번, 결과는 캐시에 남는다)
    const fixYears = async (e, kind) => {
      // 1) 예전에 별도부터 찾던 회사(cache.fs)는 연도마다 연결부터 다시 받는다
      if (e.cache.fs === "OFS") {
        let left = 0;
        const before = e.cache.years[LAST_YEAR]?.rev;
        for (const y of YEARS) {
          const v = e.cache.years[y];
          if (!v || v.fs) continue;
          const got = budgetOut ? undefined : await fetchYear(e.corp, y);
          if (got === undefined) { left++; continue; }
          e.cache.years[y] = got ? got.data : { ...v, fs: "OFS" };
        }
        const n = YEARS.filter((y) => e.cache.years[y]?.fs === "CFS").length;
        console.log(`[joker] 연결 재확인 ${e.corp.name}: 연결 ${n}년치 · ${LAST_YEAR}년 매출 ${eok(before)}억 → ${eok(e.cache.years[LAST_YEAR]?.rev)}억${left ? ` · ${left}년치는 못 받아 다음 실행에서` : ""}`);
        if (!left) delete e.cache.fs;
        await saveCache(e);
      }
      // 2) EPS 를 받기 전의 캐시는 EPS 세 항목만 채운다 (판정에 쓰는 다른 숫자는 건드리지 않는다)
      const need = usableYears(e.cache.years, YEARS, kind).map((v) => v.year).filter((y) => e.cache.years[y].eps === undefined);
      if (need.length) {
        await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
          while (need.length && !budgetOut) {
            const y = need.shift(), got = await fetchYear(e.corp, y);
            if (got === undefined) continue; // 못 받았으면 다음 실행에서
            Object.assign(e.cache.years[y], { eps: got?.data.eps ?? null, epsP: got?.data.epsP ?? null, niP: got?.data.niP ?? null });
          }
        }));
        await saveCache(e);
      }
      // 3) 가장 오래된 연도가 12개월이 안 되면 뺀다 (분할·설립 첫해)
      for (let i = 0; i < 3; i++) {
        const y = usableYears(e.cache.years, YEARS, kind)[0]?.year;
        if (!y || e.cache.years[y].mon !== undefined || budgetOut) break;
        const mon = await fetchMonths(e.corp, y);
        if (mon === undefined) break;
        e.cache.years[y].mon = mon;
        await saveCache(e);
        if (!shortYear(e.cache.years[y])) break;
        console.log(`[joker] ${e.corp.name} ${y}년은 ${mon}개월치 실적이라 판정에서 뺍니다`);
      }
    };
    // 원칙 3 재료 채우기 (2026-12-26 데이빗 결정): 최근 연도의 차입금을 새 방식으로 한 번 다시 읽고,
    // 재무제표 본표에 감가상각비 · 이자비용 · 차입금이 따로 없는 회사는 사업보고서 원문의 주석에서 찾는다.
    // 회사마다 사업연도당 한 번만 받는다 (nt: 주석을 받아 봤다는 표시). 순현금 회사는 주석이 필요 없어 받지 않는다
    const fillNotes = async (e, kind) => {
      const y = usableYears(e.cache.years, YEARS, kind).at(-1)?.year, v = e.cache.years[y];
      if (!v || kind === "fin") return;
      if (!v.bw && !budgetOut) {
        const got = await fetchYear(e.corp, y);
        if (got === undefined) return; // 못 받았으면 다음 실행에서
        const old = v.borrow, g = got?.data;
        Object.assign(v, g ? { borrow: g.borrow, fl: g.fl, cash: g.cash, fs: g.fs, bw: 1 } : { bw: 1 });
        if (g && Math.abs((old ?? 0) - v.borrow) > 1e8) console.log(`[joker] 차입금 바로잡음 ${e.corp.name} ${y}: ${eok(old)}억 → ${eok(v.borrow)}억`);
        if (v.fl) console.log(`[joker] ${e.corp.name} ${y}: 재무상태표에 차입금 줄이 없고 금융부채 ${eok(v.fl)}억 · 현금 ${eok(v.cash)}억`);
        await saveCache(e);
      }
      if (v.nt || (v.borrow || v.fl || 0) <= (v.cash ?? 0) || (!v.fl && v.dep != null && v.intExp != null)) return;
      const got = await fetchReport(e.corp);
      if (got === undefined) return;
      if (got && Number((got.item.report_nm.match(/\((\d{4})\./) || [])[1]) !== Number(y)) return; // 다른 연도 보고서의 숫자는 섞지 않는다
      const n = got ? notesOf(got.xml, y, v.fs !== "OFS") : {};
      // 단위를 잘못 읽은 것 같은 숫자는 버린다 (감가상각비가 매출의 60% 초과, 이자비용이 부채의 20% 초과거나 차입금의 0.3% 미만, 차입금이 금융부채 합계와 크게 다름)
      if (n.debt && !(n.debt <= v.fl * 1.03 && n.debt >= v.fl * 0.3)) n.debt = null;
      const okDep = (x) => (x > 0 && !(v.rev > 0 && x > v.rev * 0.6) ? x : null);
      const debt = n.debt ?? v.borrow, okInt = (x) => (x > 0 && !(v.liab > 0 && x > v.liab * 0.2) && !(x < debt * 0.003) ? x : null);
      if (v.fl && n.debt) v.debt = n.debt;
      if (v.dep == null && okDep(n.dep)) { v.dep = n.dep; v.depAlt = okDep(n.depAlt); }
      if (v.intExp == null && okInt(n.intExp)) { v.intExp = n.intExp; v.intAlt = okInt(n.intAlt); }
      v.nt = 1;
      const alt = (x) => (x ? ` (다른 표는 ${eok(x)}억)` : "");
      console.log(`[joker] 주석 확인 ${e.corp.name} ${y}: 감가상각비 ${eok(v.dep)}억${alt(v.depAlt)} · 이자비용 ${eok(v.intExp)}억${alt(v.intAlt)}${v.fl ? ` · 차입금 ${eok(v.debt)}억` : ""}`);
      await saveCache(e);
    };
    const eok = (v) => (v == null ? "–" : Math.round(v / 1e8).toLocaleString());
    const epsMiss = []; // EPS 대신 순이익으로 이익 성장을 본 종목
    const verdictRow = async (t, market) => {
      const corp = byStock.get(t.t);
      const base = { market, name: corp?.name || t.n, ticker: t.t };
      if (!corp) return { ...base, verdict: "nodata", note: "DART 상장 목록에 없음 (티커 확인 필요)" };
      const kind = corp.excluded ? corpKind(corp.name, t.k) : "normal";
      if (kind === "spac") return { ...base, verdict: "excluded", note: "스팩(기업인수목적회사)은 사업이 없어 판정 제외" };
      const e = entryByStock.get(t.t);
      // 정식 판정(10년 완비)을 먼저 보고, 안 되면 추가 판정(최근 연속 SERIES_MIN_YEARS 년 이상)으로 계산
      const fkind = kind === "fin" ? "fin" : "normal";
      const fopts = { kind: fkind, name: corp.name, infra: t.k === "infra" || t.infra === true };
      if (e) { await fixYears(e, fkind); await fillNotes(e, fkind); }
      // 가점(주주환원 3년 평균)용: 직전 2개년 자사주 매입액이 없는 예전 캐시는 그 두 항목만 한 번 채운다 (판정에 쓰는 재무 숫자는 건드리지 않는다)
      for (const y of [LAST_YEAR - 1, LAST_YEAR - 2]) {
        const v = e?.cache.years[y];
        if (!v || v.tsBuy !== undefined || budgetOut) continue;
        const got = await fetchYear(e.corp, y);
        if (got === undefined) continue; // DART 를 못 받았으면 다음 실행에서
        v.tsBuy = got?.data.tsBuy ?? null; v.tsSell = got?.data.tsSell ?? null;
        await saveCache(e);
      }
      const f = e ? (kind !== "fin" && fundOf(e.cache.years, fopts)) || fundOf(e.cache.years, { ...fopts, minYears: SERIES_MIN_YEARS }) : null;
      if (!f) {
        // 사유를 구분해 보여준다: 연도 자체가 비면 상장 이력 문제, 연도는 다 있는데 항목이 비면 공시 항목 문제
        const got = e ? YEARS.filter((y) => e.cache.years[y] && !shortYear(e.cache.years[y])).length : 0;
        const firstGot = e ? YEARS.find((y) => e.cache.years[y]) : null;
        // 금융업은 DART 전자 재무제표가 2023년치부터만 조회된다 (2026-12 KB금융·신한지주·삼성생명 등 6개사 모두 2023~2025 3년치).
        // 상장 이력 문제로 적으면 사실과 다르므로 따로 안내한다
        const note = !e || got === 0 ? "재무 데이터를 아직 모으지 못했습니다 (다음 주 실행에서 수집)"
          : kind === "fin" ? `금융업은 DART 전자 재무제표가 ${firstGot}년치부터만 조회되어 ${got}년치뿐입니다 (판정 불가 · 최소 ${SERIES_MIN_YEARS}년 · 상장 이력 문제 아님)`
          : got === YEARS.length ? `일부 연도의 매출·설비투자 항목을 확인하지 못해 연속 ${SERIES_MIN_YEARS}년치가 안 됩니다 (판정 불가)`
          : got >= SERIES_MIN_YEARS ? `일부 연도의 재무 항목이 비어 끊김 없이 이어진 사업보고서가 ${SERIES_MIN_YEARS}년치가 안 됩니다 (판정 불가)`
          : `상장 이력이 짧아 연속된 사업보고서가 ${SERIES_MIN_YEARS}년치가 안 됩니다 (판정 불가 · 최소 ${SERIES_MIN_YEARS}년)`;
        return { ...base, verdict: "nodata", note };
      }
      // 2026-12-18 데이빗 결정: 사업보고서가 연속 5년 이상인 일반 기업은 10년이 안 돼도 정식 회차로 판정한다
      // (레인보우로보틱스 6년). 추가 판정(회차 밖)은 금융·지주·리츠만
      const extra = kind !== "normal";
      const short = f.n < YEARS.length;
      const ns = usableYears(e.cache.years, YEARS, fkind).slice(-f.n);
      if (f.eg.name !== "EPS") epsMiss.push(`${corp.name}(${ns.filter((v) => !Number.isFinite(v.eps)).map((v) => v.year).join("·") || "전년 값 불일치"})`);
      const notes = [];
      if (f.n < YEARS.length) notes.push(`최근 ${f.n}년(${f.span}) 사업보고서 기준으로 계산했습니다. 10년 기준은 ${f.n}년으로 바꿔 적용합니다`);
      const cut = YEARS.find((y) => y < f.lastYear - f.n + 1 && shortYear(e.cache.years[y]));
      if (cut) notes.push(`${cut}년은 ${e.cache.years[cut].mon}개월치 실적이라 뺐습니다`);
      if (kind === "fin") notes.push(`금융주 트랙: FCF 전환율·매출 정체·이익률 추세는 판정 불가로 두고, 재무 생존은 ${f.insurer ? "보험 합산비율(계산 불가라 판정 불가)" : "ROA"}로 봅니다`);
      if (kind === "holding") notes.push("지주회사라 연결재무제표(자회사 실적 포함) 기준으로 일반 기업과 같은 기준을 적용합니다");
      if (kind === "reit") notes.push("리츠는 차입이 구조적이라 원칙 3(재무 생존) 결과를 감안해서 보세요");
      if (fopts.infra) notes.push("규제·인프라 업종이라 순차입금 ÷ EBITDA 3.5배, 이자보상배율 3배 기준을 씁니다");
      // 시세·지분·배당·감사의견. 판정 시리즈는 통과 여부와 무관하게 조회한다 (연 단위 캐시)
      const m = await marketOf(e, rejudgeDate(t.t));
      // 적정주가·안전마진은 회원에게 가는 파일에 넣지 않는다. 100점 점수도 화면에서 뺐으므로 넣지 않는다 (2026-12-18)
      const { internal, score, ...j } = judge(f, mktArgs(m, t.t));
      return {
        ...base,
        price: m.quote ? Math.round(m.quote.price) : null,
        mcapEok: j.nums.mcapEok,
        priceDate: m.quote?.date || null, // 가격 원칙에 쓴 주가의 거래일
        judgedAt: now.toISOString().slice(0, 10), // 판정을 계산한 날. 공개된 뒤에는 이 날의 판정으로 고정된다
        ...j,
        // 추가 판정: 회차를 소비하지 않고 원래 시총 자리에 붙는다 (basis 는 화면의 기준 표기용)
        ...(extra ? { extra: true } : {}),
        ...(extra || short ? { basis: { years: f.n, span: f.span, kind } } : {}),
        ...(notes.length ? { note: notes.join(". ") + "." } : {}),
        shares: m.shares ?? null,
      };
    };
    const verdicts = { kospi: [], kosdaq: [] };
    // 공개 순서 고정: 직전 실행이 남긴 published 를 이어받아, 이미 공개한 회차의 종목이 시총 변동으로
    // 바뀌거나 사라지지 않게 한다. 다음 월요일 회차(공개 회차 + 1)까지 이번 실행에서 확정한다.
    const prevVerdicts = await readJson(path.join(OUT_DIR, "joker-verdicts.json"), null);
    const published = { kospi: [], kosdaq: [] };
    const confirmed = (await readJson(new URL("./joker-confirmed.json", import.meta.url).pathname, {})).confirmed || {}; // 데이빗이 확인한 종목
    const held = []; // 자동으로 확인하지 못한 기준이 있어 데이빗의 확인을 기다리는 종목 (공개 목록에서 뺀다)
    const openEp = publishedEpisodes(now); // 이미 공개된 회차까지는 공개 시점의 판정과 숫자를 그대로 쓴다 (joker-series.mjs)
    const targetEp = openEp + 1;
    // 공개된 회차 중 새 기준으로 한 번 다시 판정할 종목이면 공개 당시 주가의 날짜, 아니면 null
    const rejudgeDate = (ticker) => {
      for (const k of ["kospi", "kosdaq"]) {
        if (!(prevVerdicts?.published?.[k] || []).slice(0, openEp).includes(ticker)) continue;
        const p = (prevVerdicts[k] || []).find((r) => r.ticker === ticker);
        return needsRejudge(p) ? p?.priceDate ?? null : null;
      }
      return null;
    };
    for (const [key, market] of [["kospi", "코스피"], ["kosdaq", "코스닥"]]) {
      const rows = [];
      for (const t of topcap[key] || []) rows.push(await verdictRow(t, market));
      // 실제 시총(주가×주식수)으로 정렬. 시총을 못 구한 회사(판정 제외·10년 이력 부족)는
      // 맨 뒤로 보내지 않고 kr-topcap.json 에 적힌 자리(대략 시총순)를 그대로 지킨다 —
      // 매주 시총 순서대로 공개하는 시리즈에서 실제 시총 상위가 뒤 회차로 밀리면 안 된다.
      const ranked = rows.filter((r) => r.mcapEok != null).sort((a, b) => b.mcapEok - a.mcapEok);
      const out = [];
      rows.forEach((r, i) => { if (r.mcapEok == null) out[i] = r; });
      let wi = 0;
      for (let i = 0; i < rows.length; i++) if (!out[i]) out[i] = ranked[wi++];
      out.forEach((r, i) => (r.rank = i + 1)); // rank 는 항상 이번 실행의 실제 시총 순위로 둔다
      // 시리즈가 새로 시작됐으면(seriesStart 가 바뀌면) 예전 공개 순서를 이어받지 않는다 (2026-12-15 제2 원칙으로 1회차부터 다시)
      const same = prevVerdicts?.seriesStart === SERIES_START && prevVerdicts?.rules === RULES_VERSION;
      const frozen = freezeSeries(out, same ? prevVerdicts?.published?.[key] ?? PUBLISHED_SEED[key] : PUBLISHED_SEED[key], same ? prevVerdicts?.[key] : null, targetEp, { open: openEp, prevDate: prevVerdicts?.updated, confirmed });
      // near: 몇 회차 안에 차례가 올 종목인지 (미리 확인을 부탁할 만큼 가까운지)
      for (const r of frozen.held) held.push({ r, retry: unchecked(r, confirmed).some((i) => i.retry), items: unchecked(r, confirmed).map((i) => i.label.split(" (")[0]), near: r.rank <= (frozen.rows.filter((x) => frozen.published.includes(x.ticker)).at(-1)?.rank ?? 0) + HELD_NOTICE_AHEAD });
      verdicts[key] = frozen.rows;
      published[key] = frozen.published;
    }
    // 사업 모델 3~4줄: 시리즈 순서(회차가 빠른 종목부터)로 없는 것만 만든다 (티커별 캐시, 새 사업보고서 연도에 다시)
    const bizFile = path.join(OUT_DIR, "joker-biz.json");
    const biz = await readJson(bizFile, { items: {} });
    biz.items ||= {};
    biz.notified ||= [];
    const order = [];
    for (let i = 0; i < Math.max(verdicts.kospi.length, verdicts.kosdaq.length); i++) for (const k of ["kospi", "kosdaq"]) if (verdicts[k][i]) order.push(verdicts[k][i]);
    // 사업보고서 본문을 근거로 만든 것만 확정. 본문에서 '사업의 개요'를 못 찾은 회사(noDoc)만 이름 기준 설명을 그대로 둔다
    // noDoc 은 본문 찾기 규칙(DOC_PARSER)이 바뀌면 다시 시도한다 (2026-12-18 현대자동차·HLB·한화에어로스페이스)
    const fresh = (b) => b && b.v === BIZ_VERSION && b.year === LAST_YEAR && (b.src === "dart" || (b.noDoc && b.parser === DOC_PARSER));
    if (!claudeReady()) console.log("[joker] ANTHROPIC_API_KEY · CLAUDE_CODE_OAUTH_TOKEN 이 없어 사업 모델 설명을 건너뜁니다");
    else {
      let made = 0, failRun = 0;
      for (const r of order) {
        if (made >= BIZ_MAX || budgetOut) break;
        if (failRun >= 3) { console.warn("[joker] 사업 모델 설명이 3번 연속 실패해 이번 실행에서는 멈춥니다 (Claude 토큰·사용량 확인)"); break; }
        const corp = byStock.get(r.ticker);
        if (!corp || r.verdict === "excluded" || fresh(biz.items[r.ticker])) continue;
        const src = await fetchBizSource(corp);
        if (src === undefined) continue; // DART 를 못 받았으면 다음 실행에서
        try {
          const out = await bizDescribe({ name: r.name, ticker: r.ticker, market: r.market, overview: src?.overview, products: src?.products });
          biz.items[r.ticker] = { v: BIZ_VERSION, text: out.text, src: src?.overview ? "dart" : "name", noDoc: !!(src?.noDoc || src === null), parser: DOC_PARSER, report: src?.report || null, year: LAST_YEAR, date: now.toISOString().slice(0, 10) };
          made++; failRun = 0;
        } catch (e) { failRun++; console.warn(`[joker] ${r.name} 사업 모델 설명 실패: ${e.message}`); }
      }
      biz.updated = now.toISOString().slice(0, 10);
      console.log(`[joker] 사업 모델 설명 ${made}개 새로 만듦 · 전체 ${Object.keys(biz.items).length}개`);
    }
    // 행에 사업 모델 문장을 붙인다 (판정에는 영향 없음)
    for (const key of ["kospi", "kosdaq"]) {
      verdicts[key] = verdicts[key].map((r) => {
        // 지금 버전이거나 사업보고서 본문을 근거로 만든 예전 설명은 새로 만들 때까지 그대로 쓴다 (본문 없이 쓴 예전 설명은 쓰지 않는다)
        const c = biz.items[r.ticker];
        const b = c && (c.v === BIZ_VERSION || c.src === "dart") ? c : null;
        return b?.text ? { ...r, biz: { text: b.text, src: b.src } } : r;
      });
    }
    // 원칙을 모두 통과한 종목 = 회원에게 추천처럼 보일 수 있는 종목. 이미 공개됐거나 다음 회차까지 확정된 종목 중
    // 아직 알리지 않은 것을 관리자에게 푸시로 먼저 알린다 (데이빗이 보고 필요하면 운영진 노트로 맥락을 덧붙인다)
    const upTo = (key) => { let last = -1; verdicts[key].forEach((r, i) => { if (published[key].includes(r.ticker)) last = i; }); return verdicts[key].slice(0, last + 1); };
    // 금융주처럼 '판정 불가' 줄이 섞여 있어도 화면에 '통과'로 나가는 종목은 모두 알린다
    const allPass = (r) => r.verdict === "pass";
    const flagged = [...upTo("kospi"), ...upTo("kosdaq")].filter(allPass);
    const newFlags = flagged.filter((r) => !biz.notified.includes(r.ticker));
    if (flagged.length) console.log(`[joker] 원칙 모두 통과 (추천처럼 보일 수 있음 · 관리자 확인): ${flagged.map((r) => `${r.name}(${r.ticker})`).join(", ")}`);
    if (newFlags.length) {
      const names = newFlags.map((r) => r.name).join(", ");
      const sent = await sendAdminPush({
        title: "버핏 판정 확인 요청",
        body: `${names}: 재무 원칙을 모두 통과했어요. 회원에게 추천처럼 보일 수 있으니 공개 전에 확인해 주세요.`,
        url: "./?go=joker", tag: "mopick-joker-check",
      }).catch((e) => { console.warn(`[joker] 관리자 알림 실패: ${e.message}`); return false; });
      if (sent) biz.notified.push(...newFlags.map((r) => r.ticker));
    }
    // 확인을 기다리는 종목: 차례가 가까운 것만 (사업보고서를 아직 못 받은 종목은 다음 실행에서 다시 받아 보고 그래도 못 찾으면) 관리자 폰으로 한 번 알린다 (2026-12-26 데이빗 결정: 확인받지 못한 종목은 올리지 않는다)
    if (held.length) console.log(`[joker] 자동으로 확인 못 해 공개를 멈춘 종목 ${held.length}개 (데이빗 확인 필요): ${held.map((h) => `${h.r.name}(${h.r.ticker} · ${h.items.join(", ")}${h.retry ? " · 사업보고서를 아직 못 받아 다음 실행에서 다시" : ""})`).join(", ")}`);
    biz.heldNotified = (biz.heldNotified || []).filter((t) => held.some((h) => h.r.ticker === t));
    const newHeld = held.filter((h) => h.near && !h.retry && !biz.heldNotified.includes(h.r.ticker));
    if (newHeld.length) {
      const sent = await sendAdminPush({
        title: "버핏 판정 확인 필요",
        body: `${newHeld.map((h) => `${h.r.name}(${h.items.join(", ")})`).join(" · ")}: 자동으로 확인하지 못했어요. 확인해 주시기 전까지 공개하지 않고 다음 종목을 먼저 올립니다.`,
        url: "./?go=joker", tag: "mopick-joker-held",
      }).catch((e) => { console.warn(`[joker] 관리자 알림 실패: ${e.message}`); return false; });
      if (sent) biz.heldNotified.push(...newHeld.map((h) => h.r.ticker));
    }
    if (claudeReady() || newFlags.length || newHeld.length) await writeFile(bizFile, JSON.stringify(biz, null, 1));
    await writeFile(path.join(OUT_DIR, "joker-verdicts.json"), JSON.stringify({
      updated: now.toISOString().slice(0, 10),
      seriesStart: SERIES_START, // 첫 공개 주의 월요일. 앱이 이 날부터 매주 코스피·코스닥 1종목씩 공개한다
      rules: RULES_VERSION, // 판정 기준 버전 (2 = 제2 버크셔 투자원칙). 앱은 이 값이 다르면 옛 데이터로 보고 표시하지 않는다
      hurdle: hurdleOf(KTB10Y), ktb10y: KTB10Y,
      published, // 공개가 확정된 회차의 시장별 티커 순서 (다음 실행이 이어받아 순서를 지킨다)
      batchSize: 10, // (구버전 앱 호환용 · 현재 앱은 사용하지 않음)
      note: "제2 버크셔 투자원칙의 재무 원칙 4개(필수 기준 10개)로 시총 상위 기업을 통과·탈락 판정합니다. 10년 뒤에도 더 강할 사업인지는 각자 판단할 몫으로 남깁니다. 통과는 추천이 아닙니다.",
      kospi: verdicts.kospi, kosdaq: verdicts.kosdaq,
    }, null, 1));
    const lockedRows = [...verdicts.kospi, ...verdicts.kosdaq].filter((r) => r.locked);
    console.log(`[joker] 공개 시점 판정으로 고정 ${lockedRows.length}개: ${lockedRows.map((r) => `${r.name}(${r.verdict}, 주가 ${r.priceDate || "날짜 없음"})`).join(", ") || "없음"}`);
    console.log(`[joker] 이익 성장을 EPS 대신 순이익으로 본 종목 ${epsMiss.length}개: ${epsMiss.join(", ") || "없음"}`);
    console.log(`[joker] 버핏 판정 시리즈: 코스피 ${verdicts.kospi.length}개 · 코스닥 ${verdicts.kosdaq.length}개 판정 저장`);
  }

  await writeFile(path.join(OUT_DIR, "meta.json"), JSON.stringify({ updated: now.toISOString(), universe: universe.length, universeSource, complete, coverage: Math.round(cover * 1000) / 1000, calls, budgetOut, timeOut, minutes: Math.round((Date.now() - T0) / 60000), passed, priced: candList.length }, null, 1));
}

main().catch((err) => { console.error("[joker] 실패:", err); process.exit(1); });
