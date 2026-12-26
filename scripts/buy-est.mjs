#!/usr/bin/env node
// 레전드 매수 단가 추정 서버 계산 (2026-12-17 데이빗 결정, 서버 이전 1단계: 앱 계산과 나란히 비교)
//
// 지금까지 '최근 매수가(추정)' 와 '추정 평균단가' 는 앱(invest/index.html)이 공개 13F·주가 파일로 직접 계산했다.
// 그래서 공식과 결과가 공개 코드에 그대로 남고, 같은 계산이 알림 스크립트(send-push-alerts.mjs)에 따로 복사돼 조금씩 어긋났다.
// 이 파일이 서버 쪽 단 하나의 계산이 된다. 결과는 Supabase paid_content 'buy-est'(Pro 이상)에 올린다.
//
// 1단계 (지금): 앱은 예전처럼 스스로 계산하고, 관리자 My Page '추정 단가 서버 비교' 카드가 두 값을 나란히 맞춰 본다.
// 2단계 (1~2주 차이 없음 확인 뒤): 앱은 서버 값을 읽기만 하고 앱 안의 계산을 지운다. 알림 스크립트도 이 파일을 import 한다.
// 그 전까지 앱의 계산을 고치면 여기도 똑같이 고친다 (아니면 비교 카드에 차이로 뜬다).
//
// 현재가와 비교한 판단(매수 적정·매수 고려·관망)은 시세가 자주 바뀌어 앱에 그대로 둔다. 여기는 분기마다 바뀌는 단가만 계산한다.
//
// 사용법: node scripts/buy-est.mjs <filings 폴더> <stocks 폴더> <guru-news.json> [--out 결과.json] [--publish]
//   filings 폴더: filings 브랜치 (berkshire.json 등 + events.json)
//   stocks 폴더: stocks 브랜치 (stocks/<티커>.json)
//   --publish: SUPABASE_URL · SUPABASE_SERVICE_ROLE 로 paid_content 'buy-est' 에 올린다
//
// 결과 형식: { updated, version, gurus: { <레전드 id>: { period, rows: { <CUSIP>: { t, n, r: { period, mid, form4?, shares?, evLabel? }, a } }, missing } } }
//   t: 티커 · n: 데이터 범위 안 매수 분기 수 · r: 최근 매수가 · a: 추정 평균단가 (계산할 수 없으면 null)

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { guessSplit } from "./split-check.mjs";

export const VERSION = 1;

// ── 레전드 목록 (앱 GURUS 의 id·file, GURU_SHORT 와 같음) ──
export const GURUS = [
  { id: "buffett", file: "berkshire.json", short: "버핏", name: "워렌 버핏" },
  { id: "ackman", file: "pershing.json", short: "애크먼", name: "빌 애크먼" },
  { id: "klarman", file: "baupost.json", short: "클라르만", name: "세스 클라르만" },
  { id: "loeb", file: "thirdpoint.json", short: "러브", name: "대니얼 러브" },
  { id: "einhorn", file: "greenlight.json", short: "아인혼", name: "데이비드 아인혼" },
  { id: "lilu", file: "himalaya.json", short: "리 루", name: "리 루" },
  { id: "mclemore", file: "patient.json", short: "매클레모어", name: "서맨사 매클레모어" },
  { id: "firsteagle", file: "firsteagle.json", short: "퍼스트 이글", name: "퍼스트 이글" },
  { id: "tci", file: "tci.json", short: "크리스 혼", name: "크리스 혼" }, // short 를 "혼" 으로 줄이지 않는다: 수기 뉴스의 "아인혼" 에도 걸린다
  { id: "gayner", file: "markel.json", short: "게이너", name: "톰 게이너" },
];
export const SHARE_CLASS_ALIAS = { GOOG: "GOOGL", "LEN-B": "LEN", "HEI-A": "HEI", "BRK-A": "BRK-B", LILAK: "LILA", LLYVK: "LLYVA" };
export const myAlias = (t) => SHARE_CLASS_ALIAS[t] || t;
// 13F 에 티커가 비어 오는 CUSIP 보정 (앱 CUSIP_TICKER 와 같음)
export const CUSIP_TICKER = { T19377109: "BSP" };
// 회사가 그대로인데 CUSIP 만 1대1 로 바뀐 종목 (2026-12-26): 옛 CUSIP → [새 CUSIP, 티커]. 고치지 않으면 '전량 매도 + 신규 매수' 로 읽힌다
// (퍼스트 이글 2026년 3분기: 거의 그대로 둔 ONEOK 가 $1.0B, 16% 판 엑슨모빌이 $828M 신규 매수로 보이던 문제).
// 1대1 교환이고 분사가 섞이지 않은 것만 확인해 넣는다. 앱 CUSIP_SAME 과 같음
export const CUSIP_SAME = {
  "30231G102": ["30233Q108", "XOM"], // 2026년 엑슨모빌 텍사스 지주회사 전환
  "682680103": ["30609A109", "OKE"], // 2026-09-10 ONEOK 지주회사 전환
  "881624209": ["M8769Q102", "TEVA"], // 2026-09-14 테바 ADS → 보통주
  "067901108": ["06849F108", "B"], // 2025년 5월 배릭 골드 → 배릭 마이닝
  "09247X101": ["09290D101", "BLK"], // 2024년 10월 블랙록 지주회사 전환 (GIP 인수)
};
export function joinSameCusip(f) {
  for (const q of f.quarters) {
    for (const h of [...q.holdings]) {
      const to = CUSIP_SAME[h.cusip]; if (!to) continue;
      const x = q.holdings.find((y) => y.cusip === to[0]);
      if (x) { x.shares += h.shares; x.value += h.value; q.holdings.splice(q.holdings.indexOf(h), 1); } // 바뀌는 분기에 둘 다 적힌 경우
      else { h.cusip = to[0]; h.ticker = to[1]; }
    }
  }
}
// 평균단가를 계산하지 않는 종목 · 분기 단가 직접 지정 (앱 AVG_COST_UNKNOWN · AVG_COST_QTR 와 같음, 사연은 앱 주석 참고)
export const AVG_COST_UNKNOWN = {
  buffett: ["SIRI", "LLYVK", "LLYVA"],
  ackman: ["HHH", "PS"],
  // 크리스 혼 CP: 2023년 캔자스시티서던 합병 뒤 CUSIP 만 바뀐 주식 · FER: 2024년 미국 상장 전부터 유럽에서 보유 (13F 에는 상장 뒤 처음 잡혀 신규 매수처럼 보임)
  // MBGL: 2026년 7월 S&P 글로벌이 분사하면서 받은 주식 (시장 매수 아님)
  tci: ["CP", "FER", "MBGL"],
  // 톰 게이너 BN: 2022년 12월 브룩필드 분사 때 CUSIP 만 바뀐 주식 · SUNB: 2026년 3월 런던의 애시테드가 뉴욕으로 상장을 옮기며 13F 에 처음 잡힘
  // HGTY: 2021년 상장 전부터 투자 · MBGL: S&P 글로벌이 분사하면서 받은 주식
  gayner: ["BN", "SUNB", "HGTY", "MBGL"],
};
export const AVG_COST_QTR = { buffett: { OXY: { "2022-03-31": 51.8 } } };

// ── 13F 분석 (앱 analyzeFilings 와 같음) ──
export function analyzeFilings(f) {
  joinSameCusip(f);
  for (const q of f.quarters) for (const h of q.holdings) if (!h.ticker && CUSIP_TICKER[h.cusip]) h.ticker = CUSIP_TICKER[h.cusip];
  const qs = f.quarters.map((q) => ({ ...q, map: new Map(q.holdings.map((h) => [h.cusip, h])) }));
  qs.forEach((q, i) => {
    const prev = qs[i - 1];
    q.exits = [];
    for (const h of q.holdings) {
      h.weight = q.totalValue ? h.value / q.totalValue : 0;
      const p = prev?.map.get(h.cusip);
      if (!prev) { h.change = "first"; h.pct = null; continue; }
      if (!p) { h.change = "new"; h.pct = null; continue; }
      const r = h.shares / p.shares, vr = p.value ? h.value / p.value : null;
      // 분할이 있었으면 분할 배수만큼 직전 주식수를 맞춘 뒤 증감을 본다 (2026-12-18, split-check.mjs 설명)
      const k = h.split > 0 ? h.split : guessSplit(r, vr);
      if (k !== 1) h.splitRatio = k; else delete h.splitRatio;
      h.pct = r / k - 1;
      h.change = h.pct > 0.005 ? "inc" : h.pct < -0.005 ? "dec" : "same";
    }
    if (prev) for (const p of prev.holdings) if (!q.map.has(p.cusip)) q.exits.push(p);
    const nameKey = (n) => String(n || "").toUpperCase().replace(/&AMP;/g, "&").replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !/^(OF|THE|AND|A)$/.test(w)).slice(0, 2).join(" ");
    const isFund = (n) => /\b(ISHARES|SPDR|VANGUARD|INVESCO|PROSHARES|DIREXION|SELECT SECTOR|SCHWAB|ETF|TRUST|TR)\b/i.test(String(n || ""));
    for (const h of q.holdings) {
      if (h.change !== "new" || isFund(h.name)) continue;
      const from = q.exits.find((e) => !isFund(e.name) && (e.cusip.slice(0, 6) === h.cusip.slice(0, 6) || (nameKey(e.name).includes(" ") && nameKey(e.name) === nameKey(h.name))));
      if (from) h.corpFrom = from.cusip;
    }
  });
  const latest = qs.at(-1);
  const isBuy = (c) => c === "inc" || c === "new";
  for (const h of latest.holdings) {
    let streak = 0;
    for (let i = qs.length - 1; i >= 0; i--) { const x = qs[i].map.get(h.cusip); if (x && isBuy(x.change)) streak++; else break; }
    h.streak = streak;
    const last8 = qs.slice(-8).map((q) => q.map.get(h.cusip)?.change || "none");
    h.hist = last8;
    h.buys8 = last8.filter(isBuy).length;
    h.lastBuy = [...qs].reverse().find((q) => isBuy(q.map.get(h.cusip)?.change))?.period || null;
    h.sold8 = last8.some((c, i) => c === "dec" || (c === "none" && last8.slice(0, i).some((x) => x !== "none")));
    h.since = qs.find((q) => q.map.has(h.cusip))?.period || null;
  }
  return { ...f, quarters: qs, latest };
}

// ── 분기 단가 추정 (앱 quarterStart · quarterBuyEst · quarterRange 와 같음) ──
export function quarterStart(period) { const m = { "03": "01", "06": "04", "09": "07", "12": "10" }[period.slice(5, 7)] || "01"; return `${period.slice(0, 4)}-${m}-01`; }
export function quarterBuyEst(stock, period) {
  const a = quarterStart(period), { dates, close } = stock.daily;
  let lo = Infinity;
  for (let i = 0; i < dates.length; i++) { const d = dates[i]; if (d >= a && d <= period) { const c = close[i]; if (c < lo) lo = c; } }
  return isFinite(lo) ? lo * 1.05 : null;
}
export function quarterRange(stock, period) {
  const a = quarterStart(period), { dates, close } = stock.daily;
  let lo = Infinity, hi = 0;
  for (let i = 0; i < dates.length; i++) { const d = dates[i]; if (d >= a && d <= period) { const c = close[i]; if (c < lo) lo = c; if (c > hi) hi = c; } }
  return isFinite(lo) ? { lo, hi } : null;
}
// ── 분기별 순매수 (앱 guruBuys 와 같음) ──
export function guruBuys(f, h) {
  const buys = []; let prevShares = null, preData = false, inherited = false;
  for (const q of f.quarters) {
    const x = q.map.get(h.cusip);
    if (!x) { prevShares = null; buys.length = 0; preData = false; inherited = false; continue; }
    if (x.change === "first") preData = true;
    if (x.corpFrom) inherited = true;
    if (x.splitRatio) { for (const b of buys) b.shares *= x.splitRatio; if (prevShares != null) prevShares *= x.splitRatio; }
    if (x.change === "new") buys.push({ period: q.period, shares: x.shares });
    else if (x.change === "inc" && prevShares != null) buys.push({ period: q.period, shares: x.shares - prevShares });
    prevShares = x.shares;
  }
  const out = buys.filter((b) => b.shares > 0);
  out.preData = preData; out.inherited = inherited;
  return out;
}

// ── 실단가 공시·뉴스 (앱 pricedBuyEvents · applyPricedEvents · dedupeGuruEvents 와 같음) ──
export const isCommonEv = (e) => !e.security || e.security === "common";
const evTickerMatch = (evTicker, ticker) => String(evTicker || "").split(/[,\s]+/).some((t) => t && myAlias(t.replace(/\./g, "-")) === myAlias(ticker));
const evTickerExact = (evTicker, ticker) => String(evTicker || "").split(/[,\s]+/).some((t) => t && t.replace(/\./g, "-") === ticker);
export function dedupeGuruEvents(list) {
  const seen = new Set();
  return list.filter((e) => {
    const acc = String(e.url || "").split("/").filter(Boolean).pop() || "";
    const k = [e.guru, acc, e.ticker, e.side, e.shares, e.from, e.to].join("|");
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}
export function pricedBuyEvents(evs, g, ticker) {
  if (!ticker) return [];
  const all = [
    ...(evs.auto || []).filter((e) => e.guru === g.file && e.side === "buy" && e.priceLow != null && isCommonEv(e) && evTickerMatch(e.ticker, ticker)),
    ...(evs.manual || []).filter((e) => e.side === "buy" && e.priceLow != null && isCommonEv(e) && evTickerMatch(e.ticker, ticker) && (String(e.guru || "").includes(g.short) || String(e.guru || "").includes(g.name))).map((e) => ({ ...e, manual: true })),
  ];
  const exact = all.filter((e) => evTickerExact(e.ticker, ticker));
  return exact.length ? exact : all;
}
export const pricedEvDate = (e) => String(e.to || e.from || e.filed || e.date || "").slice(0, 10);
export const evMid = (e) => (e.priceHigh > e.priceLow ? (e.priceLow + e.priceHigh) / 2 : e.priceLow);
export function applyPricedEvents(rec, events) {
  const cutoff = rec ? quarterStart(rec.period) : "";
  let newer = events.filter((e) => pricedEvDate(e) >= cutoff && pricedEvDate(e));
  if (rec) { const after = newer.filter((e) => pricedEvDate(e) > rec.period); if (after.length) newer = after; }
  if (!newer.length) return rec;
  let sh = 0, cost = 0, sum = 0, lastDate = "";
  for (const e of newer) {
    const mid = evMid(e);
    sum += mid;
    if (e.shares > 0) { sh += e.shares; cost += mid * e.shares; }
    if (pricedEvDate(e) > lastDate) lastDate = pricedEvDate(e);
  }
  return { period: lastDate, mid: sh > 0 ? cost / sh : sum / newer.length, form4: true, shares: sh || null,
    evLabel: newer.some((e) => e.manual) ? "매입 공시·뉴스" : "Form 4" };
}

// ── 추정 평균단가 (앱 avgBuyCost 와 같음) ──
export function avgBuyCost(stock, buys, events, lastPeriod, gid, ticker) {
  if (buys.preData || buys.inherited || (gid && ticker && AVG_COST_UNKNOWN[gid]?.includes(ticker))) return null;
  const qtrFix = (gid && ticker && AVG_COST_QTR[gid]?.[ticker]) || {};
  const priced = events.filter((e) => e.shares > 0 && pricedEvDate(e));
  const total = buys.reduce((s, b) => s + b.shares, 0);
  let cost = 0, sh = 0;
  for (const b of buys) {
    const inQ = priced.filter((e) => pricedEvDate(e) >= quarterStart(b.period) && pricedEvDate(e) <= b.period);
    const evSh = inQ.reduce((s, e) => s + e.shares, 0), evCost = inQ.reduce((s, e) => s + evMid(e) * e.shares, 0);
    if (stock && qtrFix[b.period] == null && evSh < b.shares && total > 0) {
      const part = (b.shares - evSh) / total;
      const from = stock.daily.from || stock.daily.dates?.[0];
      if (part >= 0.1 && from >= quarterStart(b.period) && from <= b.period) return null;
      const rg = quarterRange(stock, b.period);
      if (part >= 0.25 && rg && rg.hi >= rg.lo * 2) return null;
    }
    const est = qtrFix[b.period] ?? (stock ? quarterBuyEst(stock, b.period) : null);
    if (evSh >= b.shares || (evSh > 0 && est == null)) { cost += (evCost / evSh) * b.shares; sh += b.shares; }
    else if (est != null) { cost += evCost + est * (b.shares - evSh); sh += b.shares; }
  }
  for (const e of priced) if (pricedEvDate(e) > (lastPeriod || "")) { cost += evMid(e) * e.shares; sh += e.shares; }
  return sh > 0 ? cost / sh : null;
}

// ── 한 종목 (앱 guruFollowRows 의 rowOf 와 같은 순서) ──
// 최근 매수가 = 주가 이력이 있는 마지막 매수 분기의 추정 단가, 그 위에 실단가 공시·뉴스. 평균단가는 실단가 반영 전 rec 와 무관하게 계산
export function estimateHolding(g, f, h, stock, evs) {
  const buys = h.cusip ? guruBuys(f, h) : [];
  if (!buys.length || !h.ticker || !stock) return null;
  let recent = null;
  for (const b of buys) { const mid = quarterBuyEst(stock, b.period); if (mid != null) recent = { period: b.period, mid }; }
  if (!recent) return null;
  const pev = pricedBuyEvents(evs, g, h.ticker);
  const avg = avgBuyCost(stock, buys, pev, f.latest.period, g.id, h.ticker);
  recent = applyPricedEvents(recent, pev);
  return { t: h.ticker, n: buys.length, r: recent, a: avg };
}

export function expandDates(d0, gaps) {
  const out = [d0]; let t = new Date(d0 + "T00:00:00Z").getTime();
  for (const g of gaps) { t += g * 86400000; out.push(new Date(t).toISOString().slice(0, 10)); }
  return out;
}
const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));

// 모든 레전드의 최신 13F 보유 종목 중 데이터 범위 안에서 산 적이 있고 주가 이력이 있는 종목 전부
export async function computeAll(filingsDir, stocksDir, newsPath) {
  let auto = [], manual = [];
  try { auto = dedupeGuruEvents((await readJson(path.join(filingsDir, "events.json"))).events || []); } catch (err) { console.warn(`[buy-est] events.json 없음: ${err.message}`); }
  try { manual = (await readJson(newsPath)).items || []; } catch (err) { console.warn(`[buy-est] guru-news.json 없음: ${err.message}`); }
  const evs = { auto, manual };
  const stockCache = new Map();
  const loadStock = async (sym) => {
    if (stockCache.has(sym)) return stockCache.get(sym);
    let d = null;
    try { d = await readJson(path.join(stocksDir, "stocks", `${sym}.json`)); d.daily.dates = expandDates(d.daily.d0, d.daily.gaps); } catch { d = null; }
    stockCache.set(sym, d);
    return d;
  };
  const gurus = {};
  for (const g of GURUS) {
    let f;
    try { f = analyzeFilings(await readJson(path.join(filingsDir, g.file))); } catch (err) { console.warn(`[buy-est] ${g.file} 실패: ${err.message}`); continue; }
    const rows = {}, missing = [];
    for (const h of f.latest.holdings) {
      if (!h.cusip || !guruBuys(f, h).length) continue;
      if (!h.ticker) { missing.push(h.name); continue; }
      const stock = await loadStock(h.ticker);
      const row = stock && estimateHolding(g, f, h, stock, evs);
      if (row) rows[h.cusip] = row; else missing.push(h.ticker);
    }
    gurus[g.id] = { period: f.latest.period, rows, missing: [...new Set(missing)] };
  }
  return { updated: new Date().toISOString(), version: VERSION, gurus };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (n) => args.includes(n);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const [filingsDir, stocksDir, newsPath] = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1] === "--out"));
  if (!filingsDir || !stocksDir || !newsPath) { console.error("사용법: node scripts/buy-est.mjs <filings 폴더> <stocks 폴더> <guru-news.json> [--out 결과.json] [--publish]"); process.exit(2); }
  const out = await computeAll(filingsDir, stocksDir, newsPath);
  for (const [id, g] of Object.entries(out.gurus)) console.log(`[buy-est] ${id} ${g.period}: ${Object.keys(g.rows).length}종목 · 주가 이력 없음 ${g.missing.length}`);
  if (opt("--out")) await writeFile(opt("--out"), JSON.stringify(out));
  if (flag("--publish")) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE) { console.log("::warning::SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE 이 없어 buy-est 를 올리지 않습니다"); process.exit(0); }
    if (!Object.keys(out.gurus).length) { console.error("[buy-est] 계산된 레전드가 없어 올리지 않습니다 (빈 값으로 덮어쓰지 않음)"); process.exit(1); }
    const { putRows } = await import("./paid-content.mjs");
    await putRows([{ key: "buy-est", min_plan: "pro", data: out }]);
  }
}
