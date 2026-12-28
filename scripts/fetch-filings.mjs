#!/usr/bin/env node
// 투자 대가들의 13F-HR 보고서를 SEC EDGAR 에서 받아 분기별 보유 종목으로 정리한다.
// GitHub Actions 에서 매일 오전 6시대(KST)에 실행되어 `filings` 브랜치에 올라간다
// (13F 는 분기 종료 45일 뒤에 나오지만, Form 4 는 매매 후 2영업일 안에 나와 매일 확인한다).
//
// 결과물 (출력 폴더 기준): FILERS 에 등록된 투자자마다 JSON 하나
//   berkshire.json 버핏 · pershing.json 애크먼 · baupost.json 클라르만
//   markel.json 톰 게이너 (마켈 그룹) · tci.json 크리스 혼 · greenlight.json 아인혼
//   himalaya.json 리 루 · patient.json 매클레모어 · firsteagle.json 퍼스트 이글
//   events.json      13F 사이의 매매 공시 (Form 4 · Schedule 13D/G, 최근 200일. 이미 읽은 Form 4 는 계속 남긴다)
//   cusips.json      CUSIP → 티커 매핑 캐시 (OpenFIGI). 다음 실행에서 재사용
//   sched13-index.json  13D/G 공시별 발행사·지분율 캐시. 같은 회사의 직전 공시 지분율(prevPercent)을 찾는 데 쓴다
//   events-seen.json 읽어 봤지만 레전드의 매매가 아니었던 Form 4 · 13D/G (임원의 자사주 거래 등). 다음 실행에서 다시 받지 않는다
//   splits.json      분기 사이 주식 분할 확인 캐시 ("CUSIP|분기": 분할 배수, 1 = 분할 없음). split-check.mjs 참고
// FILERS 에서 빠진 투자자의 이전 JSON 은 실행이 끝날 때 출력 폴더에서 지운다.
//
// 보고 주체가 바뀐 경우(13F-NT 통지만 남는 경우) 통지를 따라가 실제 보고 CIK 를 자동 발견하고
// extraCiks 로 저장해 다음 실행에서 재사용한다. (예: 퍼싱 스퀘어 → 2026년 상장 모회사 Pershing Square, Inc.)
//
// 각 JSON 은 분기 오름차순(오래된 → 최근), 종목별 CUSIP·이름·티커·주식수·평가액.
//
// 사용법: node scripts/fetch-filings.mjs [출력폴더]
//   환경변수 EDGAR_BASE, FIGI_BASE 는 테스트용. EDGAR_USER_AGENT 로 SEC 에 보내는 UA 를 바꿀 수 있다.
//   QUARTERS=24 처럼 주면 최근 N개 분기만 (기본 21 = 5년 + 비교용 1분기).

import { mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { annotateSplits, decodeStock } from "./split-check.mjs";

const OUT_DIR = process.argv[2] || "filings-out";
// dollarFloor: 분기 평가액 합이 이보다 작으면 천 달러 단위 보고서로 보고 1000을 곱한다 (2023년 이전 양식)
// skipIssuers: 13F 밖 공시(Form 4 · 13D/G)에서 빼는 회사. 마켈의 헤거티는 제휴사 지분이라, 주식 종류를 바꾼 것이 Form 4 매수와 13D 지분 감소로 나온다
// expect: EDGAR 가 돌려주는 법인 이름에 반드시 포함되어야 하는 문자열 (CIK 오타로 엉뚱한 회사를 수집하는 사고 방지)
const FILERS = [
  { file: "berkshire.json", cik: "0001067983", name: "Berkshire Hathaway Inc", expect: ["berkshire"], dollarFloor: 5e9 },
  { file: "pershing.json", cik: "0001336528", name: "Pershing Square Capital Management, L.P.", expect: ["pershing"], dollarFloor: 5e8 },
  { file: "baupost.json", cik: "0001061768", name: "The Baupost Group, L.L.C.", expect: ["baupost"], dollarFloor: 5e8 },
  { file: "markel.json", cik: "0001096343", name: "Markel Group Inc.", expect: ["markel"], dollarFloor: 5e8, skipIssuers: ["hagerty"] },
  { file: "tci.json", cik: "0001647251", name: "TCI Fund Management Ltd", expect: ["tci fund"], dollarFloor: 5e9 },
  { file: "greenlight.json", cik: "0001489933", name: "DME Capital Management, LP (Greenlight Capital)", expect: ["greenlight", "dme"], dollarFloor: 5e8 },
  { file: "himalaya.json", cik: "0001709323", name: "Himalaya Capital Management LLC", expect: ["himalaya"], dollarFloor: 5e8 },
  { file: "patient.json", cik: "0001854794", name: "Patient Capital Management, LLC", expect: ["patient capital"], dollarFloor: 5e7 },
  { file: "firsteagle.json", cik: "0001325447", name: "First Eagle Investment Management, LLC", expect: ["first eagle"], dollarFloor: 5e9 },
];
const EDGAR_DATA = process.env.EDGAR_BASE || "https://data.sec.gov";
const EDGAR_WWW = process.env.EDGAR_BASE || "https://www.sec.gov";
const FIGI_BASE = process.env.FIGI_BASE || "https://api.openfigi.com";
const QUARTERS = Number(process.env.QUARTERS || 21);
// SEC 는 요청자를 식별할 수 있는 User-Agent 를 요구한다
const UA = process.env.EDGAR_USER_AGENT?.trim() || `market-desk/1.0 (${process.env.GITHUB_REPOSITORY || "personal"} via GitHub Actions)`;
if (!process.env.EDGAR_USER_AGENT?.trim()) console.warn("[13f] EDGAR_USER_AGENT 가 비어 있습니다. SEC 는 \"이름 이메일\" 형식의 User-Agent 를 요구하므로 403 이 날 수 있습니다.");

// OpenFIGI 가 막혔을 때를 위한 최소 매핑 (대형 보유 종목)
const KNOWN = {
  // 버크셔
  "037833100": "AAPL", "060505104": "BAC", "025816109": "AXP", "191216100": "KO", "166764100": "CVX", "674599105": "OXY",
  "615369105": "MCO", "500754106": "KHC", "171232101": "CB", "23918K108": "DVA", "501044101": "KR", "92826C839": "V",
  "57636Q104": "MA", "023135106": "AMZN", "172967424": "C", "14040H105": "COF", "92343E102": "VRSN", "25754A201": "DPZ",
  "73278L105": "POOL", "21036P108": "STZ", "G0408V102": "AON", "02005N100": "ALLY", "82968B103": "SIRI", "16119P108": "CHTR",
  "546347105": "LPX", "872590104": "TMUS", "47233W109": "JEF", "526057104": "LEN", "526057302": "LEN-B", "422806109": "HEI-A", "422806208": "HEI",
  // 퍼싱 스퀘어
  "169656105": "CMG", "76131D103": "QSR", "43300A203": "HLT", "44267T102": "HHH", "02079K107": "GOOG", "02079K305": "GOOGL",
  "11271J107": "BN", "90353T100": "UBER", "654106103": "NKE",
  // 해외 법인(CUSIP 이 G/H 로 시작)은 OpenFIGI 미국 거래소 조회에 안 잡히는 경우가 있어 직접 적어둔다
  "H1467J104": "CB", "G0403H108": "AON", "G85158106": "STNE", "G7709Q104": "RPRX", "G6683N103": "NU", "G6693N103": "NU",
  "G0176J109": "ALLE", "G9001E102": "LILA", "G9001E128": "LILAK", "G5480U104": "LBTYA", "G5480U120": "LBTYK",
  // 2026-12-18 레전드 연속 매수 점검에서 티커가 비어 차트로 못 가던 종목 (클라르만 · 러브)
  "G25508105": "CRH", "Y2573F102": "FLEX", "G4412G101": "HLF", "G0750C108": "AXTA",
  // 크리스 혼 (네덜란드 법인 페로비알)
  "N3168P101": "FER",
  // 테바: 2026-09-14 ADS 가 보통주로 바뀌며 새로 생긴 CUSIP (OpenFIGI 가 티커를 못 찾음)
  "M8769Q102": "TEVA",
  // 톰 게이너: 해외 법인이라 CUSIP 이 글자로 시작해 OpenFIGI 가 티커를 못 찾는 종목 (13F 1주당 가격과 2026-09-30 종가가 일치함을 확인)
  "G54950103": "LIN", "G1151C101": "ACN", "G7496G103": "RNR", "L8681T102": "SPOT",
  // 다른 레전드의 해외 법인 종목 (2026-12-26, 모두 13F 1주당 가격과 2026-09-30 종가가 일치함을 확인)
  "H01301128": "ALC", "G96629103": "WTW", "G5960L103": "MDT", "G65431127": "NE", "N5505D105": "MICC", "G0378L100": "AU", "G9600F104": "VGNT",
  "Y2065G121": "DHT", "G1890L107": "CPRI", "N20944109": "CNH", "G61188101": "LBTYA", "G76279101": "ROIV", "G66721104": "NCLH", "G7997W102": "SDRL",
  "H42097107": "UBS", "G3934V109": "GENI", "Y2106R110": "LPG", "Y62132108": "NVGS", "G87052109": "TEL", "Y7542C130": "STNG", "G9456A100": "GLNG",
  "G0692U109": "AXS", "Y8162K204": "SBLK", "G39104107": "GTES", "T9224W109": "STVN", "Y2066G104": "DSX", "B9151N105": "TTAM", "G2R11M108": "DPC",
  "H00501108": "AEBI", "L0175J138": "ASPS", "G4253H101": "JHX", "G8068L108": "SN", "G3730V105": "FTAI", "M20791105": "CAMT", "G6700G107": "NVT",
  "G8473T100": "STE", "G3323L100": "FN", "T19377109": "BSP",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
async function edgar(url, asText = false) {
  // EDGAR 는 초당 10회 제한. 넉넉히 150ms 간격
  const wait = lastCall + 150 - Date.now(); if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Encoding": "gzip, deflate", Accept: asText ? "*/*" : "application/json" }, signal: AbortSignal.timeout(30000) });
    if (res.ok) return asText ? res.text() : res.json();
    if (res.status === 429 || res.status >= 500) { await sleep(3000 * (i + 1)); continue; }
    if (res.status === 403) throw new Error(`SEC 가 요청을 거부했습니다 (403). SEC 는 자동 조회에 "이름 이메일" 형식의 User-Agent 를 요구합니다. 저장소 Settings → Secrets and variables → Actions 에 EDGAR_USER_AGENT 를 예: "Hong Gildong hong@example.com" 으로 추가하세요. 현재 UA: "${UA}"`);
    throw new Error(`${res.status} ${res.statusText} for ${url}`);
  }
  throw new Error(`EDGAR 응답 없음: ${url}`);
}

const SCHED13_XML_FROM = "2024-12-01"; // 13D/G 가 XML 로 나오기 시작한 때. 그 전 텍스트 양식은 읽지 않는다
// 제출 목록에서 13F-HR / 13F-HR/A / 13F-NT 를 추린다 (recent 에 부족하면 추가 페이지도 읽음)
// 13F-NT 는 "내 보유분은 다른 매니저가 대신 보고한다"는 통지로, 보고 주체가 바뀌면(예: 퍼싱 스퀘어가
// 2026년 상장 모회사 Pershing Square, Inc. 로 이관) 기존 CIK 에는 NT 만 남는다. 이를 따라가야 한다.
async function list13F(cik) {
  const padded = String(Number(cik)).padStart(10, "0");
  const sub = await edgar(`${EDGAR_DATA}/submissions/CIK${padded}.json`);
  const pages = [sub.filings.recent];
  for (const f of sub.filings.files || []) {
    if (pages.length > 6) break;
    try { pages.push(await edgar(`${EDGAR_DATA}/submissions/${f.name}`)); } catch (err) { console.warn(`[13f] 추가 페이지 실패 ${f.name}: ${err.message}`); }
  }
  const out = [];
  const eventForms = /^(4|4\/A|SC(HEDULE)? 13[DG](\/A)?)$/; // 분기 사이의 매매를 보여주는 공시: Form 4 (10% 보유자 거래), 13D/G (5% 지분)
  const eventCutoff = new Date(Date.now() - 200 * 86400000).toISOString().slice(0, 10);
  const events = [];
  const sched13 = []; // 직전 지분율 비교용: 200일보다 오래된 13D/G 도 (XML 양식이 시작된 2024-12 부터)
  for (const p of pages) {
    for (let i = 0; i < p.accessionNumber.length; i++) {
      const form = p.form[i];
      if (/^SC(HEDULE)? 13[DG](\/A)?$/.test(form) && p.filingDate[i] >= SCHED13_XML_FROM) {
        sched13.push({ accession: p.accessionNumber[i], form, filed: p.filingDate[i], primary: p.primaryDocument[i], cik: String(Number(cik)) });
      }
      if (eventForms.test(form) && p.filingDate[i] >= eventCutoff) {
        events.push({ accession: p.accessionNumber[i], form, filed: p.filingDate[i], primary: p.primaryDocument[i], cik: String(Number(cik)) });
        continue;
      }
      if (form !== "13F-HR" && form !== "13F-HR/A" && form !== "13F-NT" && form !== "13F-NT/A") continue;
      out.push({ accession: p.accessionNumber[i], form, filed: p.filingDate[i], period: p.reportDate[i], primary: p.primaryDocument[i], cik: String(Number(cik)) });
    }
  }
  out.sort((a, b) => a.period.localeCompare(b.period) || a.filed.localeCompare(b.filed));
  events.sort((a, b) => b.filed.localeCompare(a.filed));
  sched13.sort((a, b) => b.filed.localeCompare(a.filed));
  return { entityName: sub.name || "", filings: out, events, sched13 };
}

const text = (xml, tag) => { const m = xml.match(new RegExp(`<(?:[a-zA-Z0-9]+:)?${tag}[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9]+:)?${tag}>`)); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : null; };

async function readFiling(f) {
  const folder = `${EDGAR_WWW}/Archives/edgar/data/${f.cik}/${f.accession.replace(/-/g, "")}`;
  const idx = await edgar(`${folder}/index.json`);
  const files = (idx.directory?.item || []).map((x) => x.name);
  const xmls = files.filter((n) => /\.xml$/i.test(n));
  const primaryName = xmls.find((n) => /primary_doc/i.test(n)) || f.primary;
  const tableName = xmls.find((n) => !/primary_doc/i.test(n));
  if (!tableName) throw new Error(`정보표 XML 없음 (${f.accession})`);
  const [primary, table] = await Promise.all([edgar(`${folder}/${primaryName}`, true), edgar(`${folder}/${tableName}`, true)]);
  const amendmentType = text(primary, "amendmentType"); // RESTATEMENT | NEW HOLDINGS | null
  const period = text(primary, "periodOfReport") || f.period;
  const entries = [];
  for (const m of table.matchAll(/<(?:[a-zA-Z0-9]+:)?infoTable[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?infoTable>/g)) {
    const e = m[1];
    const cusip = (text(e, "cusip") || "").toUpperCase();
    const shares = Number(text(e, "sshPrnamt") || 0);
    const type = (text(e, "sshPrnamtType") || "SH").toUpperCase();
    const putCall = text(e, "putCall");
    if (!cusip || type !== "SH" || putCall) continue; // 옵션·채권 제외
    entries.push({ cusip, name: text(e, "nameOfIssuer") || cusip, cls: text(e, "titleOfClass") || "", shares, value: Number(text(e, "value") || 0) });
  }
  return { ...f, period: normalizeDate(period), amendmentType, entries };
}
function normalizeDate(d) {
  if (!d) return d;
  const m = d.match(/(\d{2})-(\d{2})-(\d{4})/); if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  return d.slice(0, 10);
}

// 13F-NT(통지)의 표지에서 "실제 보고하는 다른 매니저" 목록(CIK·이름)을 읽는다
async function readNoticeManagers(f) {
  const folder = `${EDGAR_WWW}/Archives/edgar/data/${f.cik}/${f.accession.replace(/-/g, "")}`;
  const idx = await edgar(`${folder}/index.json`);
  const files = (idx.directory?.item || []).map((x) => x.name);
  const primaryName = files.filter((n) => /\.xml$/i.test(n)).find((n) => /primary_doc/i.test(n)) || f.primary;
  if (!primaryName) throw new Error(`primary_doc 없음 (${f.accession})`);
  const xml = await edgar(`${folder}/${primaryName}`, true);
  const managers = [];
  for (const m of xml.matchAll(/<(?:[a-zA-Z0-9]+:)?otherManager2?>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?otherManager2?>/g)) {
    const cik = text(m[1], "cik"), name = text(m[1], "name");
    if (cik && /^\d+$/.test(cik)) managers.push({ cik: String(Number(cik)), name: name || cik });
  }
  return managers;
}

// 같은 CUSIP(여러 계정)을 합치고, 값 단위(2023년 이전 천 달러)를 달러로 통일
function aggregate(entries, dollarFloor) {
  const byCusip = new Map();
  for (const e of entries) {
    const cur = byCusip.get(e.cusip) || { cusip: e.cusip, name: e.name, cls: e.cls, shares: 0, value: 0 };
    cur.shares += e.shares; cur.value += e.value;
    byCusip.set(e.cusip, cur);
  }
  const holdings = [...byCusip.values()].filter((h) => h.shares > 0);
  const total = holdings.reduce((s, h) => s + h.value, 0);
  const thousands = total > 0 && total < dollarFloor; // 실제 포트폴리오는 이 바닥값보다 크다 → 이보다 작으면 천 달러 단위
  if (thousands) for (const h of holdings) h.value *= 1000;
  holdings.sort((a, b) => b.value - a.value);
  return { holdings, totalValue: holdings.reduce((s, h) => s + h.value, 0), unitAdjusted: thousands };
}

async function loadCache(name) { try { return JSON.parse(await readFile(path.join(OUT_DIR, name), "utf8")); } catch { return null; } }

// CUSIP → 티커 (OpenFIGI, 키 없이 분당 25회 · 요청당 10건)
// 글자로 시작하는 해외 법인 번호(CINS)는 ID_CUSIP 으로는 안 나와 ID_CINS 로 묻는다. 이때 미국 상장이 없으면 해외 거래소 티커를 쓰지 않고 KNOWN 만 본다 (2026-12-26)
async function mapTickers(cusips, cache) {
  const map = { ...(cache || {}) };
  const todo = cusips.filter((c) => !map[c]?.ticker);
  for (let i = 0; i < todo.length; i += 10) {
    const batch = todo.slice(i, i + 10);
    try {
      const res = await fetch(`${FIGI_BASE}/v3/mapping`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch.map((c) => ({ idType: /^[A-Z]/.test(c) ? "ID_CINS" : "ID_CUSIP", idValue: c }))), signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${res.status}`);
      const data = await res.json();
      batch.forEach((c, k) => {
        const hits = data[k]?.data || [];
        const pick = hits.find((h) => h.exchCode === "US") || (/^[A-Z]/.test(c) ? null : hits[0]);
        map[c] = pick?.ticker ? { ticker: pick.ticker.replace(/\//g, "-"), name: pick.name || null } : { ticker: KNOWN[c] || null, name: null };
      });
    } catch (err) {
      console.warn(`[13f] OpenFIGI 실패 (${err.message}) → 내장 매핑으로 대체`);
      batch.forEach((c) => { map[c] = { ticker: KNOWN[c] || null, name: null }; });
    }
    if (i + 10 < todo.length) await sleep(3000);
  }
  return map;
}

// '추가 보유분(NEW HOLDINGS)' 이라고 표시했지만 실제로는 전체 목록을 다시 낸 정정 보고서인지 (2026-12-26).
// 퍼스트 이글 2026년 2분기: 빠뜨린 엑슨모빌을 넣으며 424종목 전부를 다시 내, 원본에 더하면 모든 종목이 두 배가 되고 다음 분기는 전부 '절반 매도' 로 보였다.
// 원본 종목의 80% 이상이 그대로 들어 있으면 전체 목록으로 보고 교체한다 (진짜 추가분은 1~4종목이라 겹치지 않는다)
function isFullList(entries, added) {
  const have = new Set(entries.map((e) => e.cusip)), more = new Set(added.map((e) => e.cusip));
  return have.size > 0 && [...have].filter((c) => more.has(c)).length >= have.size * 0.8;
}
// 한 filer 의 13F 를 모아 분기별로 정리 (티커는 아직 없음)
async function buildFiler(filer) {
  const prev = await loadCache(filer.file);
  const prevByAcc = new Map((prev?.filings || []).map((f) => [f.accession, f]));
  const seen = new Set(); // 이미 목록을 받은 CIK
  const extraCiks = new Set(prev?.extraCiks || []); // 이전 실행에서 NT 를 따라가 발견한 CIK
  let all = [];
  const rawEvents = []; // Form 4 · 13D/G 등 분기 사이의 매매 공시 (events.json 용)
  const rawSched13 = []; // 직전 지분율 비교용 13D/G 전체 목록
  const addCik = async (cik, expect, label) => {
    const key = String(Number(cik));
    if (seen.has(key)) return;
    seen.add(key);
    const { entityName, filings, events, sched13 } = await list13F(cik);
    if (expect && !expect.some((e) => entityName.toLowerCase().includes(e))) {
      throw new Error(`CIK ${cik} 이름 불일치: EDGAR="${entityName}", 기대="${expect.join(" / ")}" — 수집을 건너뜁니다`);
    }
    console.log(`[13f] ${label || filer.name}: ${entityName} (CIK ${key}) 13F 제출 ${filings.length}건`);
    all.push(...filings);
    rawEvents.push(...events);
    rawSched13.push(...sched13);
  };
  await addCik(filer.cik, filer.expect);
  for (const c of [...extraCiks]) {
    try { await addCik(c, null, `${filer.name} (승계 CIK)`); } catch (err) { console.warn(`[13f] ${filer.name} 승계 CIK ${c} 실패: ${err.message}`); }
  }
  // 13F-HR 이 없고 13F-NT 만 있는 분기 = 다른 매니저가 대신 보고 → 그 매니저의 CIK 를 따라가 수집
  for (let pass = 0; pass < 3; pass++) {
    const hrPeriods = new Set(all.filter((f) => f.form.startsWith("13F-HR")).map((f) => f.period));
    const orphanNts = all.filter((f) => f.form.startsWith("13F-NT") && !hrPeriods.has(f.period));
    let followed = false;
    for (const nt of orphanNts.slice(-3)) { // 최근 통지만 확인하면 충분
      let managers = [];
      try { managers = await readNoticeManagers(nt); } catch (err) { console.warn(`[13f] ${filer.name} 13F-NT ${nt.period} 읽기 실패: ${err.message}`); continue; }
      for (const m of managers) {
        if (seen.has(m.cik)) continue;
        console.log(`[13f] ${filer.name}: ${nt.period} 분기는 13F-NT → "${m.name}" (CIK ${m.cik}) 가 대신 보고. 따라갑니다`);
        try { await addCik(m.cik, null, `${filer.name} → ${m.name}`); extraCiks.add(m.cik); followed = true; }
        catch (err) { console.warn(`[13f] ${filer.name} → CIK ${m.cik} 수집 실패: ${err.message}`); }
      }
    }
    if (!followed) break;
  }
  // 같은 보고서가 recent + 추가 페이지 양쪽에 있을 수 있으니 accession 으로 중복 제거
  all = [...new Map(all.map((f) => [f.accession + f.form, f])).values()]
    .sort((a, b) => a.period.localeCompare(b.period) || a.filed.localeCompare(b.filed));
  const periods = [...new Set(all.filter((f) => f.form.startsWith("13F-HR")).map((f) => f.period))].sort().slice(-QUARTERS);
  const wanted = all.filter((f) => f.form.startsWith("13F-HR") && periods.includes(f.period));
  const filings = [];
  for (const f of wanted) {
    const cached = prevByAcc.get(f.accession);
    if (cached) { filings.push({ ...cached, cik: cached.cik || f.cik }); continue; } // 이미 읽은 보고서는 다시 받지 않음
    try {
      const r = await readFiling(f);
      filings.push({ accession: r.accession, form: r.form, filed: r.filed, period: r.period, amendmentType: r.amendmentType, cik: f.cik, entries: r.entries });
      console.log(`[13f] ${filer.name} ${r.form} ${r.period} (${r.filed}) 항목 ${r.entries.length}개${r.amendmentType ? " · " + r.amendmentType : ""}`);
    } catch (err) {
      console.warn(`[13f] ${filer.name} ${f.form} ${f.period} 실패: ${err.message}`);
    }
  }
  // 분기별로 원본에 정정 보고서를 적용 (RESTATEMENT 는 교체, NEW HOLDINGS 는 추가)
  const quarters = [];
  for (const period of periods) {
    const group = filings.filter((f) => f.period === period).sort((a, b) => a.filed.localeCompare(b.filed));
    const original = group.find((f) => f.form === "13F-HR");
    if (!original) continue;
    let entries = [...original.entries]; let filed = original.filed; let amended = false;
    for (const a of group.filter((f) => f.form === "13F-HR/A")) {
      amended = true; filed = a.filed;
      if (a.amendmentType === "NEW HOLDINGS" && !isFullList(entries, a.entries)) entries = [...entries, ...a.entries];
      else if (a.entries.length) entries = [...a.entries];
    }
    const agg = aggregate(entries, filer.dollarFloor);
    quarters.push({ period, filed, accession: original.accession, amended, totalValue: agg.totalValue, count: agg.holdings.length, holdings: agg.holdings });
  }
  if (!quarters.length) throw new Error(`${filer.name}: 정리된 분기가 없음`);
  return { filer, quarters, filings, extraCiks: [...extraCiks], rawEvents, rawSched13 };
}

// ── 13F 사이의 매매 공시 (events.json) ──
// Form 4: 지분 10% 이상 보유자는 매매 후 이틀 안에 날짜·주식수·단가까지 신고한다 (버크셔의 레너·OXY 매수가 이렇게 공개됐다).
// Schedule 13D/G: 5% 지분을 넘길 때의 공시. 두 가지를 모아 앱의 공통 매수 화면에 "13F 밖 소식"으로 보여준다.
// Form 4 securityTitle → "common"(보통주) 또는 "preferred"(우선주) 또는 "other"(워런트·채권 등)
function securityKind(title) {
  const t = String(title || "").toLowerCase();
  if (/preferred|preference/.test(t)) return "preferred";
  if (/warrant|note|debenture|bond|right|unit|option/.test(t)) return "other";
  return "common";
}
async function readForm4(ev) {
  const folder = `${EDGAR_WWW}/Archives/edgar/data/${ev.cik}/${ev.accession.replace(/-/g, "")}`;
  const idx = await edgar(`${folder}/index.json`);
  const files = (idx.directory?.item || []).map((x) => x.name);
  const xmlName = files.find((n) => /\.xml$/i.test(n) && !/^primary_doc/i.test(n) && !/xsl/i.test(n)) || files.find((n) => /\.xml$/i.test(n));
  if (!xmlName) return null; // 아직 읽을 수 없음 (빈 배열 = 읽었는데 레전드의 매매가 아님)
  const xml = await edgar(`${folder}/${xmlName}`, true);
  const ticker = text(xml, "issuerTradingSymbol"), issuer = text(xml, "issuerName");
  // 발행사가 filer 자신이면(예: 버크셔 임원의 BRK 매매, 퍼싱 스퀘어 내부자의 PS 매매) 대가의 매매가 아니므로 제외
  const issuerCik = text(xml, "issuerCik");
  if (issuerCik && /\d/.test(issuerCik) && String(Number(issuerCik)) === ev.cik) return [];
  const sides = {};
  for (const m of xml.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/g)) {
    const b = m[1];
    const val = (tag) => { const seg = text(b, tag); return seg == null ? null : (text(seg, "value") ?? seg).trim(); };
    const code = val("transactionAcquiredDisposedCode");
    if (code !== "A" && code !== "D") continue;
    const shares = Number(val("transactionShares")) || 0, price = Number(val("transactionPricePerShare")) || null, date = val("transactionDate");
    // 보통주가 아닌 증권(우선주 등)은 단가 단위가 달라 보통주 매수가와 섞으면 안 된다.
    // 2026-06-04 퍼싱 스퀘어의 HHH 우선주 14만주(약 $10억, 주당 $7,142.86)가 보통주 매수가로 잡혀
    // 애크먼 HHH 최근 매수가가 $7,142.86 로 보이던 사례. 증권 종류별로 따로 묶는다.
    const security = securityKind(val("securityTitle"));
    const key = `${code}|${security}`;
    const s = sides[key] || (sides[key] = { code, security, shares: 0, priceLow: null, priceHigh: null, from: null, to: null });
    s.shares += shares;
    if (price > 0) { s.priceLow = s.priceLow == null ? price : Math.min(s.priceLow, price); s.priceHigh = s.priceHigh == null ? price : Math.max(s.priceHigh, price); }
    if (date) { if (!s.from || date < s.from) s.from = date; if (!s.to || date > s.to) s.to = date; }
  }
  return Object.values(sides).filter((s) => s.shares > 0).map((s) => ({
    form: ev.form, filed: ev.filed, url: folder, ticker: ticker || null, issuer: issuer || null,
    side: s.code === "A" ? "buy" : "sell", security: s.security, shares: s.shares, priceLow: s.priceLow, priceHigh: s.priceHigh, from: s.from, to: s.to,
  }));
}
async function readSched13(ev) {
  const folder = `${EDGAR_WWW}/Archives/edgar/data/${ev.cik}/${ev.accession.replace(/-/g, "")}`;
  const idx = await edgar(`${folder}/index.json`);
  const files = (idx.directory?.item || []).map((x) => x.name);
  const primaryName = files.filter((n) => /\.xml$/i.test(n)).find((n) => /primary_doc/i.test(n));
  if (!primaryName) return null; // 옛 텍스트 양식은 건너뛴다 (2024년 말부터 XML)
  const xml = await edgar(`${folder}/${primaryName}`, true);
  const issuer = text(xml, "issuerName");
  if (!issuer) return null;
  // 자기 회사에 대한 지분 공시(내부자가 낸 PS·BRK 13G 등)는 대가의 매매가 아니므로 제외
  const issuerCik = text(xml, "issuerCik");
  if (issuerCik && /\d/.test(issuerCik) && String(Number(issuerCik)) === ev.cik) return false; // null 은 아직 읽을 수 없음
  const pm = xml.match(/<(?:[a-zA-Z0-9]+:)?[a-zA-Z]*[pP]ercent[a-zA-Z]*>[^<0-9]*([\d.]+)/);
  return { form: ev.form, filed: ev.filed, url: folder, ticker: null, issuer, issuerCik: issuerCik && /\d/.test(issuerCik) ? String(Number(issuerCik)) : null, side: "stake", percent: pm ? Number(pm[1]) : null };
}
// 최근 소식으로 읽는 공시는 filer 당 최근 EVENT_RECENT 건이면 충분하다. 다만 Form 4 는 실제 매매 단가가 있어
// '최근 매수가' · '추정 평균단가' 계산에 계속 필요하므로, 그보다 오래됐어도(200일 안) 모두 남긴다.
// 전에는 Form 4 도 최근 12건 밖이면 이미 읽은 것까지 지워져, 버크셔의 레나 매수(2026-09-17 ~ 10-02)가 11월 공시들에 밀려 빠지고
// 최근 매수가가 실제 단가 대신 13F 추정치로 돌아가 있었다 (2026-12-27).
// 아직 읽지 않은 오래된 Form 4 는 filer 당 한 번에 EVENT_BACKFILL 건까지만 새로 받는다 (SEC 요청을 아끼려고 나머지는 다음 실행에서 이어서).
const EVENT_RECENT = 12;
const EVENT_BACKFILL = 20;
const isForm4 = (e) => /^4/.test(e.form || "");
// seen: { "레전드 파일|공시 주소|양식": 제출일 }. 끝까지 읽었는데 남길 매매가 없던 공시만 적는다. 읽기에 실패한 공시는 적지 않아 다음 날 다시 읽는다
async function collectEvents(results, prevEvents = [], seen = {}) {
  // 매일 실행 대비: 지난 실행(events.json)에서 이미 파싱한 공시는 EDGAR 를 다시 받지 않고 그대로 쓴다
  const prevByKey = new Map();
  for (const e of prevEvents) {
    const k = `${e.guru}|${e.url}|${e.form}`;
    if (!prevByKey.has(k)) prevByKey.set(k, []);
    prevByKey.get(k).push(e);
  }
  const out = [];
  for (const r of results) {
    // 발행사 이름이 filer 자신을 가리키면(예: 버크셔 주식에 대한 내부자 13D) 대가의 매매가 아니다.
    // CIK 비교가 놓치는 표기 차이를 이름(expect 부분 문자열)으로 한 번 더 거른다.
    const selfWords = [...(r.filer.expect || []), ...(r.filer.skipIssuers || [])];
    const isSelf = (e) => selfWords.some((w) => `${e.issuer || ""} ${e.ticker || ""}`.toLowerCase().includes(w));
    let backfill = 0;
    for (const [i, ev] of (r.rawEvents || []).entries()) {
      const old = i >= EVENT_RECENT;
      if (old && !isForm4(ev)) continue;
      const folder = `${EDGAR_WWW}/Archives/edgar/data/${ev.cik}/${ev.accession.replace(/-/g, "")}`;
      const key = `${r.filer.file}|${folder}|${ev.form}`;
      if (seen[key]) continue;
      const cached = prevByKey.get(key);
      // 증권 종류(security)를 기록하기 전에 저장된 Form 4 는 한 번 다시 읽는다
      if (cached && !(/^4/.test(ev.form) && cached.some((e) => e.side !== "stake" && !e.security))) { out.push(...cached); continue; }
      if (old && ++backfill > EVENT_BACKFILL) { if (cached) out.push(...cached); continue; }
      try {
        let found; // null = 아직 읽을 수 없음
        if (/^4/.test(ev.form)) found = await readForm4(ev);
        else { const s = await readSched13(ev); found = s ? [s] : s === false ? [] : null; }
        if (!found) continue;
        const mine = found.filter((e) => !isSelf(e)).map((e) => ({ guru: r.filer.file, ...e }));
        if (mine.length) out.push(...mine); else seen[key] = ev.filed;
      } catch (err) { console.warn(`[13f] 이벤트 공시 ${ev.form} ${ev.accession} 파싱 실패: ${err.message}`); }
    }
  }
  // 200일이 지났거나 이번에 제출 목록·공시를 받지 못했어도, 이미 읽어 둔 Form 4 는 다시 받지 않고 그대로 둔다
  const have = new Set(out.map((e) => `${e.guru}|${e.url}|${e.form}`));
  const files = new Set(FILERS.map((f) => f.file));
  for (const [k, list] of prevByKey) if (!have.has(k) && isForm4(list[0]) && files.has(list[0].guru)) out.push(...list);
  out.sort((a, b) => b.filed.localeCompare(a.filed));
  return out.filter((e, i) => i < 60 || isForm4(e));
}

// ── 13D/G 직전 지분율 (2026-12-14) ──
// 앱에서 "지분 9.8% → 6.6% (−3.2%p)" 처럼 증감을 보여 주려고, 같은 레전드가 같은 회사에 낸 바로 앞 13D/G 의 지분율을
// prevPercent·prevFiled 로 붙인다. 13G/A 는 1년에 한 번 이상 나오므로 앞 공시가 200일 밖에 있을 때가 많아,
// 제출 목록의 13D/G 전체(2024-12 이후 XML)를 최신부터 읽어 내려가며 sched13-index.json 에 공시별 발행사·지분율을 쌓는다.
// 한 번 읽은 공시는 다시 받지 않고, 한 번에 filer 당 SCHED13_FETCH_MAX 건까지만 새로 읽는다 (못 찾은 건 다음 날 이어서).
const SCHED13_FETCH_MAX = 60;
const stakeName = (s) => String(s || "").toUpperCase().replace(/&/g, " AND ").replace(/[^A-Z0-9 ]+/g, " ")
  .split(/\s+/).filter((w) => w && !["INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "PLC", "LTD", "LIMITED", "THE", "SA", "NV", "AG", "SPA", "S", "P", "A"].includes(w)).join(" ");
const sameIssuer = (a, b) => (a.issuerCik && b.issuerCik ? a.issuerCik === b.issuerCik : !!stakeName(a.issuer) && stakeName(a.issuer) === stakeName(b.issuer));
async function addPrevStakes(events, results, index) {
  for (const e of events) if (e.side === "stake" && e.url && !index[e.url]) index[e.url] = { guru: e.guru, issuer: e.issuer, issuerCik: e.issuerCik || null, percent: e.percent, filed: e.filed };
  for (const r of results) {
    const mine = events.filter((e) => e.guru === r.filer.file && e.side === "stake");
    if (!mine.length) continue;
    const entries = () => Object.entries(index).filter(([, x]) => x.guru === r.filer.file && !x.skip);
    // 같은 공시가 공동 제출자 CIK 마다 다른 주소로 잡히므로(퍼싱 스퀘어 두 법인) 공시 번호로 비교한다
    const acc = (url) => String(url || "").split("/").filter(Boolean).pop() || "";
    const findPrev = (e) => entries().filter(([url, x]) => acc(url) !== acc(e.url) && sameIssuer(x, e) && (x.filed < e.filed || (x.filed === e.filed && acc(url) < acc(e.url))))
      .sort(([ua, a], [ub, b]) => b.filed.localeCompare(a.filed) || acc(ub).localeCompare(acc(ua)))[0]?.[1] || null;
    const oldest = mine.reduce((m, e) => (e.filed < m ? e.filed : m), mine[0].filed);
    let fetched = 0;
    const list = [...new Map((r.rawSched13 || []).map((ev) => [ev.accession, ev])).values()].sort((a, b) => b.filed.localeCompare(a.filed));
    for (const ev of list) {
      if (mine.every((e) => findPrev(e))) break; // 모두 찾았으면 그만
      if (ev.filed > oldest && mine.every((e) => e.filed < ev.filed || findPrev(e))) continue; // 찾을 공시보다 최신이면 읽을 필요 없음
      const url = `${EDGAR_WWW}/Archives/edgar/data/${ev.cik}/${ev.accession.replace(/-/g, "")}`;
      if (index[url]) continue;
      if (fetched >= SCHED13_FETCH_MAX) { console.log(`[13f] ${r.filer.name} 직전 지분 공시 탐색 ${fetched}건에서 멈춤 (다음 실행에서 이어서)`); break; }
      fetched++;
      try {
        const s = await readSched13(ev);
        index[url] = s ? { guru: r.filer.file, issuer: s.issuer, issuerCik: s.issuerCik, percent: s.percent, filed: s.filed } : { guru: r.filer.file, filed: ev.filed, skip: true };
      } catch (err) { console.warn(`[13f] 13D/G ${ev.accession} 읽기 실패: ${err.message}`); }
    }
    for (const e of mine) {
      const p = findPrev(e);
      if (p && p.percent != null) { e.prevPercent = p.percent; e.prevFiled = p.filed; }
      else { delete e.prevPercent; delete e.prevFiled; }
    }
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const results = [];
  for (const filer of FILERS) {
    try { results.push(await buildFiler(filer)); }
    catch (err) {
      // 한 filer 가 실패해도 나머지는 저장한다. 단 전부 실패하면 아래에서 에러
      console.warn(`[13f] ${filer.name} 수집 실패: ${err.message}`);
    }
  }
  if (!results.length) throw new Error("모든 filer 수집 실패");
  const cusips = [...new Set(results.flatMap((r) => r.quarters.flatMap((q) => q.holdings.map((h) => h.cusip))))];
  const tickerMap = await mapTickers(cusips, await loadCache("cusips.json"));
  for (const r of results) for (const q of r.quarters) for (const h of q.holdings) { h.ticker = tickerMap[h.cusip]?.ticker?.replace(/\//g, "-") || null; }
  // 주식 분할 확인 (2026-12-18): stocks 브랜치의 분할 반영 종가와 13F 의 1주당 가격 변화를 맞춰 h.split 을 적는다
  const splitCache = (await loadCache("splits.json")) || {};
  try {
    const stocksBase = process.env.STOCKS_BASE || `https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY || "geniusbyun-kaka/app"}/stocks/`;
    const loadStock = async (t) => {
      const res = await fetch(`${stocksBase}stocks/${encodeURIComponent(t)}.json`, { signal: AbortSignal.timeout(20000) });
      return res.ok ? decodeStock(await res.json()) : null;
    };
    const st = await annotateSplits(results, loadStock, splitCache);
    console.log(`[13f] 분할 확인: 의심 ${st.checked}건 중 분할 ${st.split} · 분할 아님 ${st.confirmedNone} · 주가 기록 없음 ${st.unknown}`);
  } catch (err) { console.warn(`[13f] 분할 확인 실패 (앱이 추정으로 대신함): ${err.message}`); }
  await writeFile(path.join(OUT_DIR, "splits.json"), JSON.stringify(splitCache));
  for (const r of results) {
    const out = { updated: new Date().toISOString(), cik: r.filer.cik, extraCiks: r.extraCiks, filer: r.filer.name, source: "SEC EDGAR 13F-HR · 티커: OpenFIGI", quarters: r.quarters, filings: r.filings };
    await writeFile(path.join(OUT_DIR, r.filer.file), JSON.stringify(out));
    const last = r.quarters.at(-1);
    console.log(`[13f] ${r.filer.name} 완료: ${r.quarters.length}분기 (${r.quarters[0]?.period} ~ ${last?.period}), 최근 분기 ${last?.count}종목, 평가액 $${(last?.totalValue / 1e9).toFixed(1)}B → ${r.filer.file}`);
  }
  await writeFile(path.join(OUT_DIR, "cusips.json"), JSON.stringify(tickerMap));
  // 13F 사이의 매매 공시(Form 4 · 13D/G) → events.json
  try {
    const prevEvents = (await loadCache("events.json"))?.events || [];
    const seen = (await loadCache("events-seen.json")) || {};
    const seenFrom = new Date(Date.now() - 210 * 86400000).toISOString().slice(0, 10); // 이벤트로 보는 200일보다 오래된 기록은 지운다
    const files = new Set(FILERS.map((f) => f.file)); // 목록에서 빠진 투자자의 기록도 지운다
    for (const [k, filed] of Object.entries(seen)) if (!(filed >= seenFrom) || !files.has(k.split("|")[0])) delete seen[k];
    const events = await collectEvents(results, prevEvents, seen);
    await writeFile(path.join(OUT_DIR, "events-seen.json"), JSON.stringify(seen));
    try {
      const index = (await loadCache("sched13-index.json")) || {};
      for (const [k, x] of Object.entries(index)) if (!files.has(x.guru)) delete index[k];
      await addPrevStakes(events, results, index);
      await writeFile(path.join(OUT_DIR, "sched13-index.json"), JSON.stringify(index));
      console.log(`[13f] 13D/G 직전 지분율 ${events.filter((e) => e.prevPercent != null).length}/${events.filter((e) => e.side === "stake").length}건 연결`);
    } catch (err) { console.warn(`[13f] 13D/G 직전 지분율 계산 실패: ${err.message}`); }
    await writeFile(path.join(OUT_DIR, "events.json"), JSON.stringify({ updated: new Date().toISOString(), source: "SEC EDGAR Form 4 · Schedule 13D/G", events }));
    console.log(`[13f] 13F 밖 매매 공시 ${events.length}건 → events.json`);
  } catch (err) {
    console.warn(`[13f] events.json 생성 실패: ${err.message}`);
  }
  // FILERS 에서 빠진 투자자의 이전 스냅샷은 지운다 (filings 브랜치에 남아 있지 않도록)
  const keep = new Set([...FILERS.map((f) => f.file), "cusips.json", "events.json", "events-seen.json", "sched13-index.json", "splits.json"]);
  for (const name of await readdir(OUT_DIR)) {
    if (name.endsWith(".json") && !keep.has(name)) { await rm(path.join(OUT_DIR, name)); console.log(`[13f] 목록에서 빠진 파일 삭제: ${name}`); }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
