#!/usr/bin/env node
// 평일 아침 푸시 알림: 미국 장 마감 뒤 회원별로 두 가지만 보낸다.
//   1) 원하는 매입 가격 알림: 종가가 회원이 등록한 목표가 이하이면 (Supabase price_alerts, 2026-12-07)
//   2) 보유·관심 종목 레전드 매수·매도 알림: 회원의 관심 종목·보유 종목을 레전드가 사거나 팔면 (2026-12-12)
// 레전드 매수가보다 싼 종목을 골라 모든 기기로 보내던 '매수 추천(★ 매수 적정)' 알림은 2026-12-24 데이빗 결정으로 없앴다.
// 매수 적정·매수 고려 판단은 앱의 '레전드 픽 매수 가격 따라가기' 화면에서만 보여 준다.
//
// 필요 환경변수: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT(mailto:...),
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE (구독 목록 읽기·죽은 구독 정리용)
// 테스트: PUSH_TEST=true 면 모든 구독 기기로 시험 알림 한 통만 보낸다. DRY_RUN=1 이면 발송하지 않고 메시지만 출력. RAW_BASE 로 데이터 소스 교체 가능.

import { readFile } from "node:fs/promises";
import { yahooChart } from "./yahoo.mjs";
import { guessSplit } from "./split-check.mjs";
import { CUSIP_TICKER, joinSameCusip } from "./buy-est.mjs";
import { alertTickers, tradeAlertMessage } from "./trade-alert.mjs";
// web-push 는 실제 발송 때만 동적 로드 (DRY_RUN·시크릿 미설정이면 설치 없이도 계산까지 돌아가게)

const REPO = process.env.GITHUB_REPOSITORY || "geniusbyun-kaka/app";
const RAW = process.env.RAW_BASE || `https://raw.githubusercontent.com/${REPO}`;
const DRY = !!process.env.DRY_RUN;
const TEST = process.env.PUSH_TEST === "true" || process.env.PUSH_TEST === "1";

const GURUS = [
  { id: "buffett", file: "berkshire.json", short: "버핏", name: "워렌 버핏" },
  { id: "ackman", file: "pershing.json", short: "애크먼", name: "빌 애크먼" },
  { id: "klarman", file: "baupost.json", short: "클라르만", name: "세스 클라르만" },
  { id: "loeb", file: "thirdpoint.json", short: "러브", name: "대니얼 러브" },
  { id: "einhorn", file: "greenlight.json", short: "아인혼", name: "데이비드 아인혼" },
  { id: "lilu", file: "himalaya.json", short: "리 루", name: "리 루" },
  { id: "mclemore", file: "patient.json", short: "매클레모어", name: "서맨사 매클레모어" },
  { id: "firsteagle", file: "firsteagle.json", short: "퍼스트 이글", name: "퍼스트 이글" },
  { id: "tci", file: "tci.json", short: "크리스 혼", name: "크리스 혼" }, // short 를 "혼" 으로 줄이지 않는다: 수기 뉴스의 "아인혼" 에도 걸린다
  { id: "gayner", file: "markel.json", short: "게이너", name: "톰 게이너", minBuy: 10e6 }, // 100종목 넘게 수백만 달러씩 사 모아, 13F 매수는 $10M 이상만 알린다
];
const SHARE_CLASS_ALIAS = { GOOG: "GOOGL", "LEN-B": "LEN", "HEI-A": "HEI", "BRK-A": "BRK-B", LILAK: "LILA", LLYVK: "LLYVA" };
const alias = (t) => SHARE_CLASS_ALIAS[t] || t;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.json();
}

// ── 앱 공용 로직 포팅 ──
function analyzeFilings(f) {
  joinSameCusip(f); // CUSIP 만 바뀐 종목을 매도·신규 매수로 알리지 않는다 (2026-12-26)
  // 13F 에 티커가 비어 오는 종목 보정 (앱과 같음). 없으면 BSP 를 관심 종목으로 둔 회원에게 13F 매매 알림이 가지 않는다 (2026-12-24)
  for (const q of f.quarters) for (const h of q.holdings) if (!h.ticker && CUSIP_TICKER[h.cusip]) h.ticker = CUSIP_TICKER[h.cusip];
  const qs = f.quarters.map((q) => ({ ...q, map: new Map(q.holdings.map((h) => [h.cusip, h])) }));
  qs.forEach((q, i) => {
    const prev = qs[i - 1];
    for (const h of q.holdings) {
      const p = prev?.map.get(h.cusip);
      if (!prev) { h.change = "first"; continue; }
      if (!p) { h.change = "new"; continue; }
      const r = h.shares / p.shares, vr = p.value ? h.value / p.value : null;
      // 분할이 있었으면 분할 배수만큼 직전 주식수를 맞춘 뒤 증감을 본다 (앱과 동일 · split-check.mjs 설명, 2026-12-18)
      const k = h.split > 0 ? h.split : guessSplit(r, vr);
      const pct = r / k - 1;
      h.pct = pct;
      h.change = pct > 0.005 ? "inc" : pct < -0.005 ? "dec" : "same";
    }
  });
  return { quarters: qs };
}
// 우선주·워런트 등은 보통주 매매와 구분해 적는다 (앱 invest/index.html 의 isCommonEv 와 동일)
const isCommonEv = (e) => !e.security || e.security === "common";

// ── 뉴욕 장 마감 15분 뒤 발송용 종가 (2026-12-09) ──
// 뉴욕 오후 4:15(한국 06:15, 서머타임 05:15)에 발송한다. 종가 스냅샷(stocks 브랜치)은 06:25 KST 에 시작해 06:40 쯤 끝나므로
// 그걸 기다리지 않고, 알림에 필요한 종목만 야후에서 방금 마감한 거래일의 종가를 직접 받는다. 못 받은 종목은 스냅샷 가격으로 대신한다.
const nyDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const nyMinutes = (ms) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  return Number(p.find((x) => x.type === "hour").value) * 60 + Number(p.find((x) => x.type === "minute").value);
};
// 뉴욕 16:05 전이면 오늘 장은 아직 확정 전으로 본다 (종가 정정이 몇 분 걸림)
const closedDate = (now = Date.now()) => (nyMinutes(now) >= 16 * 60 + 5 ? nyDate(now) : nyDate(now - 86400e3));
let tradeDate = null; // 이번 알림의 기준 거래일 (야후 S&P 500 마지막 확정 일봉)
const closeCache = new Map();
async function yahooClose(t) {
  if (!closeCache.has(t)) closeCache.set(t, (async () => {
    try {
      const { rows } = await yahooChart(t, { range: "5d", interval: "1d" });
      const last = rows.filter((r) => nyDate(r.t * 1000) <= closedDate()).at(-1);
      return last ? { price: last.c, date: nyDate(last.t * 1000) } : null;
    } catch { return null; }
  })());
  return closeCache.get(t);
}
let snapIdx = null;
async function curPrice(t) {
  if (!snapIdx) snapIdx = await getJson(`${RAW}/stocks/index.json`).catch(() => ({ items: [] }));
  const y = await yahooClose(t);
  if (y && (!tradeDate || y.date === tradeDate)) return y.price;
  return snapIdx.items.find((x) => x.symbol === t)?.price ?? null;
}

// FILINGS_DIR: 워크플로가 방금 받은 filings 브랜치 사본. raw.githubusercontent 는 푸시 직후 몇 분간
// 예전 파일을 줄 수 있어, 알림 직전에 새로 수집한 공시를 확실히 쓰려고 로컬 사본을 먼저 읽는다.
const FILINGS_DIR = process.env.FILINGS_DIR || "";
async function filingsJson(file) {
  if (FILINGS_DIR) {
    try { return JSON.parse(await readFile(`${FILINGS_DIR}/${file}`, "utf8")); } catch {}
  }
  return getJson(`${RAW}/filings/${file}`);
}
const filingsCache = new Map();
const loadFilings = (file) => { if (!filingsCache.has(file)) filingsCache.set(file, filingsJson(file)); return filingsCache.get(file); };
let evsCache = null;
async function loadEvents() {
  if (!evsCache) evsCache = (async () => {
    const auto = (await filingsJson("events.json").catch(() => ({ events: [] }))).events || [];
    let manual = [];
    try { manual = JSON.parse(await readFile("invest/guru-news.json", "utf8")).items || []; } catch {}
    return { auto, manual };
  })();
  return evsCache;
}

// ── Supabase 구독 목록 · 웹 푸시 발송 ──
async function supabase(pathPart, init = {}) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/${pathPart}`;
  const headers = { apikey: process.env.SUPABASE_SERVICE_ROLE, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}`, "Content-Type": "application/json", ...init.headers };
  const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  // return=minimal 로 저장하면 201 에 본문이 비어 온다. 그대로 json() 하면 저장됐는데도 '저장 실패' 로 로그에 남았다 (2026-12-24)
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// ── 원하는 매입 가격 알림: 회원별 목표가와 종가 비교 ──
// 종가가 목표가 이하이면 그날 아침마다 알린다 (2026-12-09 David 결정: 하루 한 번 아침 알림이라 매일 울려도 됨).
// 같은 날 두 번은 보내지 않는다: 아침 실행 뒤 몇 시간 늦게 도는 GitHub 예약(백업)이 또 돌 수 있어서, notified_at 이 오늘(한국 날짜)이면 건너뛴다.
// hit 는 마지막 확인 때 목표가 이하였는지 기록만 한다 (종가가 목표가 위로 올라가면 false).
const kstDay = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
async function priceAlertHits(alerts) {
  const hits = [], resets = [], today = kstDay(Date.now());
  for (const a of alerts) {
    const cur = await curPrice(a.ticker);
    if (cur == null) continue; // 종가를 모르는 종목은 판단하지 않는다
    const below = cur <= Number(a.target);
    const sentToday = a.notified_at && kstDay(Date.parse(a.notified_at)) === today;
    if (below && !sentToday) hits.push({ ...a, cur });
    else if (!below && a.hit) resets.push(a);
  }
  return { hits, resets };
}

// ── 보유·관심 종목 레전드 매수·매도 알림 (2026-12-12 매도, 2026-12-14 매수, 2026-12-23 보유 종목 추가) ──
// 회원이 My Page 에 관심 종목(☆)으로 등록했거나 나의 포트폴리오에 보유 종목으로 적은 종목을, 추적 중인 레전드가 사거나 팔았다는 소식이 나오면 그 회원의 기기로 알린다.
// 소식 네 가지:
//   13F      새 분기 보고서(제출 14일 이내)에서 직전 분기보다 보유 주식이 5% 이상 줄었거나 전량 매도 / 신규 편입 또는 5% 이상 늘림
//   Form 4   매도·매수 공시 (공시일 7일 이내)
//   13D/G    지분율이 같은 회사의 직전 공시(events.json prevPercent, 없으면 events.json 안의 앞 공시)보다 낮아졌거나,
//            직전 공시 없이 수정 공시가 5% 미만 / 높아졌거나 처음 낸 13G·13D(5% 신규 취득) (공시일 7일 이내)
//   뉴스     invest/guru-news.json 에 side: "sell" 또는 "buy" 로 등록한 뉴스 (뉴스 날짜 7일 이내)
// Supabase push_log 의 kind 는 DB 제약을 바꾸지 않으려고 매수가 섞여도 'sell' 그대로 쓴다 (앱은 제목으로 매수·매도 아이콘을 고른다).
// 이미 보낸 소식은 push_log.refs 에 남긴 키로 걸러 회원마다 한 번만 보낸다. push_log.refs 를 읽지 못하면
// (Supabase 에 schema.sql 최신본을 아직 실행하지 않았으면) 매일 같은 소식을 다시 보내지 않도록 이 알림은 통째로 건너뛴다.
// 문구는 공시 사실만 적는다 (매도 권유가 아님 · 유사투자자문 원칙).
const SELL_RECENT_DAYS = 7;
const SELL_13F_DAYS = 14;
const SELL_13F_MIN_CUT = 0.05; // 5% 미만 소폭 축소는 알리지 않는다
const daysAgoDay = (n) => kstDay(Date.now() - n * 86400e3);
const firstTicker = (t) => { const x = String(t || "").split(/[,\s]+/).find(Boolean); return x ? alias(x.replace(/\./g, "-").toUpperCase()) : null; };
// 알림에 적는 종목 코드: 묶음 키(alias)가 아니라 실제로 사고판 클래스 (LEN-B 매매가 'LEN' 으로 나가던 문제 · 2026-12-22)
const showTicker = (t) => String(t || "").split(/[,\s]+/).filter(Boolean).map((x) => x.replace(/\./g, "-").toUpperCase()).join("·");
const monthEnd = (period) => `${Number(String(period).slice(5, 7))}월 말`;
const mmdd = (d) => { const s = String(d || ""); return s.length >= 10 ? `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}` : s; };
const fmtSh = (n) => Number(n || 0).toLocaleString("en-US");
const NAME_STOP = new Set(["INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COMPANY", "PLC", "LTD", "LIMITED", "THE", "HOLDINGS", "HOLDING", "NEW", "COM", "CL", "CLASS", "SA", "NV", "AG", "SPA", "GROUP", "DEL"]);
const normName = (s) => String(s || "").toUpperCase().replace(/&/g, " AND ").replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !NAME_STOP.has(w)).join(" ");
// 13D/G 는 티커 없이 발행사 이름만 올 때가 많아, 그 레전드의 최근 13F 보유 종목 이름으로 티커를 찾는다
function issuerTicker(issuer, qs) {
  const n = normName(issuer); if (n.length < 3) return null;
  for (const q of [...qs].reverse().slice(0, 3)) for (const h of q.holdings) {
    if (!h.ticker) continue;
    const m = normName(h.name);
    if (m && (m === n || (Math.min(m.length, n.length) >= 4 && (m.startsWith(n) || n.startsWith(m))))) return alias(h.ticker);
  }
  return null;
}
async function legendTradeEvents() {
  const evs = await loadEvents();
  const out = [];
  const recent = daysAgoDay(SELL_RECENT_DAYS), recent13f = daysAgoDay(SELL_13F_DAYS);
  for (const g of GURUS) {
    let qs = [];
    try { qs = analyzeFilings(structuredClone(await loadFilings(g.file))).quarters; } catch (err) { console.warn(`[sell] ${g.file} 실패: ${err.message}`); }
    // 13F: 최신 분기와 직전 분기 비교
    const q = qs.at(-1), prev = qs.at(-2);
    if (q && prev && String(q.filed || "") >= recent13f) {
      for (const p of prev.holdings) {
        if (!p.ticker) continue;
        const c = q.map.get(p.cusip);
        if (!c) out.push({ key: `13f|${g.id}|${q.period}|${alias(p.ticker)}`, side: "sell", ticker: alias(p.ticker), show: p.ticker, date: q.filed, line: `${g.short} 13F(${monthEnd(q.period)} 기준): 전량 매도` });
        else if (c.change === "dec" && c.shares / p.shares - 1 <= -SELL_13F_MIN_CUT) out.push({ key: `13f|${g.id}|${q.period}|${alias(p.ticker)}`, side: "sell", ticker: alias(p.ticker), show: p.ticker, date: q.filed, line: `${g.short} 13F(${monthEnd(q.period)} 기준): 보유 주식 ${((1 - c.shares / p.shares) * 100).toFixed(0)}% 줄임` });
      }
      for (const h of q.holdings) {
        if (!h.ticker) continue;
        if (g.minBuy && (h.change === "new" ? h.value : h.change === "inc" ? h.value * (h.pct / (1 + h.pct)) : 0) < g.minBuy) continue;
        const key = `13fb|${g.id}|${q.period}|${alias(h.ticker)}`; // 클래스 주식(LEN·LEN-B)은 한 줄로 (금액이 큰 클래스 것을 그 클래스 이름으로)
        if (h.change === "new") out.push({ key, side: "buy", ticker: alias(h.ticker), show: h.ticker, date: q.filed, line: `${g.short} 13F(${monthEnd(q.period)} 기준): 신규 매수` });
        else if (h.change === "inc" && h.pct >= SELL_13F_MIN_CUT) out.push({ key, side: "buy", ticker: alias(h.ticker), show: h.ticker, date: q.filed, line: `${g.short} 13F(${monthEnd(q.period)} 기준): 보유 주식 ${(h.pct * 100).toFixed(0)}% 늘림` });
      }
    }
    // Form 4 매도
    for (const e of evs.auto) {
      if (e.guru !== g.file || (e.side !== "sell" && e.side !== "buy") || String(e.filed || "") < recent) continue;
      const t = firstTicker(e.ticker); if (!t) continue;
      const price = e.priceLow != null ? ` · 단가 $${Number(e.priceLow).toFixed(2)}${e.priceHigh > e.priceLow ? `~$${Number(e.priceHigh).toFixed(2)}` : ""}` : "";
      const sec = isCommonEv(e) ? "" : e.security === "preferred" ? "우선주 " : "보통주 외 증권 ";
      const buy = e.side === "buy";
      // 매도 키는 2026-12-12 형식 그대로 (이미 보낸 소식을 다시 보내지 않도록), 매수는 f4b
      out.push({ key: `${buy ? "f4b" : "f4"}|${e.url || e.filed}|${t}${isCommonEv(e) ? "" : `|${e.security}`}`, side: e.side, ticker: t, show: showTicker(e.ticker), date: e.filed, line: `${g.short} ${sec}${fmtSh(e.shares)}주 ${buy ? "매수" : "매도"}${price} (Form 4, ${mmdd(e.to || e.from || e.filed)} 거래)` });
    }
    // 13D/G 지분율 변화: 낮아지면 매도, 높아지거나 처음 낸 13G·13D(5% 신규 취득)면 매수
    const stakes = evs.auto.filter((e) => e.guru === g.file && e.side === "stake" && e.percent != null);
    for (const e of stakes) {
      if (String(e.filed || "") < recent) continue;
      const amend = /\/A/.test(e.form || "");
      const n = normName(e.issuer);
      const inList = stakes.filter((x) => x !== e && normName(x.issuer) === n && String(x.filed || "") < String(e.filed || "")).sort((a, b) => String(b.filed).localeCompare(String(a.filed)))[0];
      const beforePct = e.prevPercent != null ? Number(e.prevPercent) : inList ? Number(inList.percent) : null;
      const form = e.form.replace(/^SCHEDULE\s+/i, "");
      let line = null, side = null;
      if (beforePct != null && Number(e.percent) < beforePct) { side = "sell"; line = `${g.short} 지분 ${beforePct}% → ${e.percent}% (${form} 공시)`; }
      else if (beforePct != null && Number(e.percent) > beforePct) { side = "buy"; line = `${g.short} 지분 ${beforePct}% → ${e.percent}%로 늘림 (${form} 공시)`; }
      else if (beforePct == null && amend && Number(e.percent) < 5) { side = "sell"; line = `${g.short} 지분 ${e.percent}%로 5% 미만 (${form} 공시)`; }
      else if (beforePct == null && !amend) { side = "buy"; line = `${g.short} 지분 ${e.percent}% 신규 취득 (${form} 공시)`; }
      if (!line) continue;
      const t = firstTicker(e.ticker) || issuerTicker(e.issuer, qs); if (!t) continue;
      out.push({ key: `${side === "buy" ? "13dgb" : "13dg"}|${e.url || `${e.filed}|${n}`}`, side, ticker: t, show: showTicker(e.ticker) || t, date: e.filed, line });
    }
    // 수기 등록 매도 뉴스
    for (const e of evs.manual) {
      if ((e.side !== "sell" && e.side !== "buy") || String(e.date || "") < recent) continue;
      if (!(String(e.guru || "").includes(g.short) || String(e.guru || "").includes(g.name))) continue;
      const t = firstTicker(e.ticker); if (!t) continue;
      const buy = e.side === "buy";
      out.push({ key: `${buy ? "newsb" : "news"}|${e.date}|${g.id}|${t}`, side: e.side, ticker: t, show: showTicker(e.ticker), date: e.date, line: `${g.short} ${buy ? "매수" : "매도"} 소식: ${String(e.title || "").slice(0, 80)} (${mmdd(e.date)})` });
    }
  }
  const seen = new Set();
  return out.filter((x) => !seen.has(x.key) && seen.add(x.key)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

const SELL_PLANS = new Set(["pro", "max"]); // 레전드 매수·매도 알림을 받는 계정 등급
async function sendSellAlerts(subs, send, logRows, day) {
  const events = await legendTradeEvents();
  console.log(`[sell] 최근 레전드 매수·매도 소식 ${events.length}건`);
  if (!events.length) return;
  // 이미 보낸 소식 (회원별). refs 열이 없으면 여기서 실패해 통째로 건너뛴다
  const since = new Date(Date.now() - 45 * 86400e3).toISOString();
  const sentRows = await supabase(`push_log?select=user_id,refs&kind=eq.sell&sent_at=gte.${since}`);
  const sent = new Map();
  for (const r of sentRows) { if (!sent.has(r.user_id)) sent.set(r.user_id, new Set()); for (const k of r.refs || []) sent.get(r.user_id).add(k); }
  // Pro 이상 전용 (2026-12-12 데이빗 결정): 계정 등급(profiles.plan)이 pro·max 이거나 관리자인 회원만.
  // 정식 출시 전에는 요금제 창에서 고른 등급이 그 기기에만 저장되므로, 서버는 관리자가 지정한 계정 등급만 본다
  const profiles = await supabase("profiles?select=id,favorites,plan,is_admin&favorites=not.is.null");
  const subUsers = new Set(subs.map((s) => s.user_id).filter(Boolean));
  let users = 0;
  for (const p of profiles) {
    if (!subUsers.has(p.id)) continue; // 알림 켠 기기가 없는 회원
    if (!SELL_PLANS.has(p.plan) && !p.is_admin) continue; // Pro 미만 회원
    const { watch, held } = alertTickers(p.favorites, alias);
    if (!watch.size) continue;
    const mine = events.filter((e) => watch.has(e.ticker) && !sent.get(p.id)?.has(e.key));
    if (!mine.length) continue;
    const { title, body, full, hasBuy } = tradeAlertMessage(mine, held);
    const msg = { title, body, tag: "mopick-legend-trade", url: hasBuy ? "./?go=alerts" : "./?go=my" }; // 매수 소식은 원하는 매입 가격 알림 카드로, 매도만 있으면 My Page (2026-12-22)
    let ok = false;
    for (const s of subs.filter((x) => x.user_id === p.id)) ok = (await send(s, msg)) || ok;
    if (ok) { users++; logRows.push({ user_id: p.id, kind: "sell", title, body: full, url: msg.url, trade_date: tradeDate, refs: mine.map((e) => e.key) }); }
  }
  console.log(`[sell] ${users}명에게 레전드 매수·매도 알림 발송 (${day})`);
}

async function main() {
  if (!TEST) {
    try {
      const { rows } = await yahooChart("^GSPC", { range: "10d", interval: "1d" });
      tradeDate = [...new Set(rows.map((r) => nyDate(r.t * 1000)))].filter((d) => d <= closedDate()).sort().at(-1) || null;
    } catch (err) { console.warn(`[push] 야후 S&P 500 조회 실패, 종가 스냅샷 가격으로 계산: ${err.message}`); }
    console.log(`[push] 기준 거래일 ${tradeDate || "(스냅샷 기준)"}`);
  }
  const td = tradeDate ? new Date(tradeDate + "T12:00:00Z") : new Date(Date.now() - 15 * 3600e3);
  const day = `${td.getUTCMonth() + 1}/${td.getUTCDate()}`;
  const fmt$ = (v) => "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtPx = (t, v) => (/\.(KS|KQ)$/.test(t) ? `${Math.round(Number(v)).toLocaleString("en-US")}원` : fmt$(v)); // 한국 종목은 원

  if (DRY) {
    const sells = TEST ? [] : await legendTradeEvents();
    console.log(`[sell] 최근 레전드 매수·매도 소식 ${sells.length}건${sells.length ? "\n" + sells.map((x) => `  ${x.ticker} · ${x.line}`).join("\n") : ""}`);
    console.log("[push] DRY_RUN → 발송 생략 (매입 가격 알림·매도 알림 대상 회원은 Supabase 목록이 있어야 계산)"); return;
  }
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE"]) {
    if (!process.env[k]) { console.log(`[push] ${k} 미설정 → 발송 생략 (저장소 Secrets 에 등록하면 켜집니다)`); return; }
  }
  const wpMod = await import("web-push");
  const webpush = wpMod.default || wpMod; // 3.x(CommonJS)는 default 로, 4.x(ESM)는 이름 붙은 내보내기로만 나온다. 4.x 에서 default 가 없어 발송이 멈추던 문제 (2026-12-07)
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const subs = await supabase("push_subscriptions?select=id,user_id,endpoint,p256dh,auth");
  console.log(`[push] 구독 기기 ${subs.length}개`);
  let sent = 0, dead = 0, failed = 0;
  const deadIds = new Set();
  // 한 기기로 보내고 성공 여부를 돌려준다. 앱 삭제·구독 만료(404/410)는 목록에서 정리
  async function send(s, msg) {
    if (deadIds.has(s.id)) return false;
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 12 * 3600 });
      sent++; return true;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        dead++; deadIds.add(s.id);
        try { await supabase(`push_subscriptions?id=eq.${s.id}`, { method: "DELETE" }); } catch {}
      } else { failed++; console.warn(`[push] 발송 실패 (${err.statusCode || err.message}${err.body ? ` ${String(err.body).slice(0, 200)}` : ""})`); }
      return false;
    }
  }

  // 테스트: Actions 에서 수동 실행할 때 test 를 켜면 모든 구독 기기로 시험 알림 한 통만 보낸다
  if (TEST) {
    for (const s of subs) await send(s, { title: "모픽 테스트 알림", body: "누르면 실제 알림처럼 '원하는 매입 가격 알림' 카드로 갑니다.", tag: "mopick-test", url: "./?go=alerts" });
    console.log(`[push] 테스트 발송 ${sent}건, 만료 정리 ${dead}건, 실패 ${failed}건`);
    return;
  }

  // 받은 알림 기록 (My Page '받은 알림'): 회원 기기로 실제로 보낸 경우에만 회원당 한 줄
  const logRows = [];
  const logFor = (uid, kind, msg) => { if (uid) logRows.push({ user_id: uid, kind, title: msg.title, body: msg.body, url: msg.url, trade_date: tradeDate }); };
  // refs 열은 레전드 매매 알림 줄에만 넣는다: 열을 아직 안 만든 DB 에서도 매입 가격 기록은 그대로 저장되게 (레전드 매매 알림은 refs 를 못 읽으면 아예 안 보냄)

  // 1) 원하는 매입 가격 알림 (회원별, 그 회원의 기기로만)
  let alerts = [];
  try { alerts = await supabase("price_alerts?select=id,user_id,ticker,target,hit,notified_at"); }
  catch (err) { console.warn(`[push] price_alerts 읽기 실패 (Supabase 에 schema.sql 최신본을 실행했는지 확인): ${err.message}`); }
  if (alerts.length) {
    const { hits, resets } = await priceAlertHits(alerts);
    console.log(`[push] 매입 가격 알림 ${alerts.length}건 중 오늘 목표가 이하 ${hits.length}건 발송 대상, 다시 목표가 위 ${resets.length}건`);
    const byUser = new Map();
    for (const h of hits) { if (!byUser.has(h.user_id)) byUser.set(h.user_id, []); byUser.get(h.user_id).push(h); }
    for (const [uid, list] of byUser) {
      const title = `모픽 매입 가격 도달 · ${day} 뉴욕 종가 기준`;
      const body = list.map((h) => `${h.ticker} 종가 ${fmtPx(h.ticker, h.cur)} · 목표가 ${fmtPx(h.ticker, h.target)} 이하`).join("\n");
      const msg = { title, body, tag: "mopick-price-alert", url: "./?go=alerts" };
      let ok = false;
      for (const s of subs.filter((x) => x.user_id === uid)) ok = (await send(s, msg)) || ok;
      if (ok) logFor(uid, "price", msg);
      // 알림 켠 기기로 실제로 보낸 경우에만 notified_at 을 남긴다 (오늘 다시 보내지 않게)
      if (ok) for (const h of list) {
        try { await supabase(`price_alerts?id=eq.${h.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ hit: true, notified_at: new Date().toISOString() }) }); } catch (err) { console.warn(`[push] hit 저장 실패: ${err.message}`); }
      }
    }
    for (const r of resets) {
      try { await supabase(`price_alerts?id=eq.${r.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ hit: false }) }); } catch {}
    }
  }
  // 2) 보유·관심 종목 레전드 매수·매도 알림 (회원별, 그 회원의 기기로만)
  try { await sendSellAlerts(subs, send, logRows, day); }
  catch (err) { console.warn(`[sell] 레전드 매수·매도 알림 건너뜀: ${err.message}`); }

  if (logRows.length) {
    // 한 번에 넣는 줄들은 열 이름이 모두 같아야 해서, 매도 알림 줄(refs)이 섞이면 다른 줄에도 refs: null 을 채운다
    if (logRows.some((r) => "refs" in r)) for (const r of logRows) if (!("refs" in r)) r.refs = null;
    try {
      await supabase("push_log", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(logRows) });
      console.log(`[push] 받은 알림 기록 ${logRows.length}건 저장`);
    } catch (err) { console.warn(`[push] 받은 알림 기록 저장 실패 (Supabase 에 schema.sql 최신본을 실행했는지 확인): ${err.message}`); }
  }
  console.log(`[push] 발송 ${sent}건, 만료 정리 ${dead}건, 실패 ${failed}건`);
}

main().catch((err) => { console.error(err); process.exit(1); });
