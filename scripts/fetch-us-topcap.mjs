#!/usr/bin/env node
// 미국 시가총액 TOP 50 (종목 탭 차트 아래, 2027-01-01 데이빗 요청).
// 종목 스냅샷(index.json)의 그날 종가 × 최근 분기 말 발행주식수로 계산한다. 주식수는 모든 클래스를 합친 값이다.
//
// 대상: S&P 500 기업 + EXTRA_US (지수 밖이지만 시총이 큰 미국 기업). 해외 기업의 미국 상장 주식(TSMC, ASML 등)은 넣지 않는다.
// 결과물 (출력 폴더):
//   us-topcap.json  앱이 읽는 상위 50 { updated, date, items: [{ s, n, cap, chg }] } (cap 은 억 달러)
//   us-shares.json  종목별 주식수 기록 (이번에 못 받은 종목은 지난 값을 쓴다)
//
// 사용법: node scripts/fetch-us-topcap.mjs [출력폴더=stocks-out]   fetch-stocks.mjs 실행 뒤 같은 폴더에서 돌린다.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fetchJson, withRetry, YAHOO_BASE } from "./yahoo.mjs";

const OUT_DIR = process.argv[2] || "stocks-out";
const TOP = 50;
const EXTRA_US = ["SPCX"]; // 지수에 아직 없는 대형 미국 기업 (스페이스X). 새로 상장한 대형 기업은 여기에 더한다
const SECOND_CLASS = new Set(["GOOG", "FOX", "NWS"]); // 같은 회사의 다른 클래스: 한 회사가 두 줄로 나오지 않게 뺀다
const SHARE_UNIT = { "BRK-B": 1500 }; // 버크셔 주식수는 A주 기준으로 온다 (A주 1주 = B주 1,500주)
const MAX_AGE_DAYS = 400; // 이보다 오래된 주식수는 쓰지 않는다

const readJson = async (f) => { try { return JSON.parse(await readFile(path.join(OUT_DIR, f), "utf8")); } catch { return null; } };

// 최근 분기 말 발행주식수 [기준일, 주식수]
async function fetchShares(symbol) {
  const now = Math.floor(Date.now() / 1000);
  const url = `${YAHOO_BASE}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?type=quarterlyOrdinarySharesNumber&period1=${now - MAX_AGE_DAYS * 86400}&period2=${now}`;
  const json = await withRetry(() => fetchJson(url));
  const rows = (json?.timeseries?.result || []).flatMap((r) => r.quarterlyOrdinarySharesNumber || []).filter((x) => x?.asOfDate && x.reportedValue?.raw > 0);
  const last = rows.sort((a, b) => a.asOfDate.localeCompare(b.asOfDate)).at(-1);
  return last ? [last.asOfDate, last.reportedValue.raw * (SHARE_UNIT[symbol] || 1)] : null;
}

// 뉴욕 정규장이 열려 있는 시간이면 스냅샷 가격이 종가가 아닐 수 있다
function marketOpenNow(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  const m = Number(p.hour) * 60 + Number(p.minute);
  return !["Sat", "Sun"].includes(p.weekday) && m >= 9 * 60 + 30 && m < 16 * 60 + 10;
}

// 액면분할 직후에는 가격만 먼저 바뀌고 주식수는 늦게 따라와 시총이 몇 배로 튈 수 있다.
// 지난 시총에 오늘 등락률을 적용한 값과 30% 넘게 어긋나면 열흘까지는 그 값을 쓴다
export function steadyCap(cap, chg, prev, today) {
  if (!prev?.cap) return { cap };
  const expect = prev.cap * (1 + (chg || 0) / 100), ratio = cap / expect;
  if (ratio > 0.7 && ratio < 1.3) return { cap };
  const held = prev.held || today;
  return (new Date(today) - new Date(held)) / 86400000 > 10 ? { cap } : { cap: expect, held };
}

async function main() {
  const index = await readJson("index.json");
  if (!index?.items?.length) throw new Error("index.json 이 없음");
  if (marketOpenNow()) { console.log("[topcap] 뉴욕 장중이라 건너뜀 (지난 순위 유지)"); return; }
  const targets = index.items.filter((x) => x.kind === "stock" && x.currency === "USD" && x.price > 0 && !x.ended && !SECOND_CLASS.has(x.symbol)
    && (x.sector !== "대가 보유" || EXTRA_US.includes(x.symbol)));
  const shares = (await readJson("us-shares.json")) || {};
  const prevTop = await readJson("us-topcap.json");
  const prev = new Map((prevTop?.items || []).map((x) => [x.s, x]));
  let cursor = 0, ok = 0; const missed = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < targets.length) {
      const { symbol } = targets[cursor++];
      try { const r = await fetchShares(symbol); if (r) { shares[symbol] = r; ok++; } else missed.push(symbol); }
      catch (err) { missed.push(symbol); console.warn(`[topcap] ${symbol} 주식수 실패: ${err.message}`); }
      await new Promise((r) => setTimeout(r, 100));
    }
  }));
  const date = targets.map((x) => x.to).sort().at(-1);
  const fresh = (d) => (Date.now() - new Date(d)) / 86400000 < MAX_AGE_DAYS;
  const rows = targets.filter((x) => shares[x.symbol] && fresh(shares[x.symbol][0])).map((x) => {
    const c = steadyCap((x.price * shares[x.symbol][1]) / 1e8, x.changePercent, prevTop?.date === date ? null : prev.get(x.symbol), date);
    if (c.held) console.warn(`[topcap] ${x.symbol} 시총이 갑자기 바뀌어 지난 값 기준으로 계산 (${c.held}부터)`);
    return { s: x.symbol, n: x.name.trim(), cap: Math.round(c.cap), chg: x.to === date ? x.changePercent : null, ...(c.held ? { held: c.held } : {}) };
  }).sort((a, b) => b.cap - a.cap);
  console.log(`[topcap] 대상 ${targets.length}, 주식수 확인 ${ok}, 못 받음 ${missed.length}${missed.length ? ` (${missed.slice(0, 20).join(", ")})` : ""}`);
  if (rows.length < targets.length * 0.9) throw new Error("주식수를 확인하지 못한 종목이 많아 순위를 바꾸지 않음");
  // 지난 순위에 있던 종목이 주식수를 못 받아 조용히 빠지면 잘못된 순위가 되므로 이번에는 바꾸지 않는다
  const lost = [...prev.keys()].filter((s) => targets.some((x) => x.symbol === s) && !rows.some((r) => r.s === s));
  if (lost.length) throw new Error(`지난 순위에 있던 종목의 주식수가 없음: ${lost.join(", ")}`);
  await writeFile(path.join(OUT_DIR, "us-shares.json"), JSON.stringify(shares));
  await writeFile(path.join(OUT_DIR, "us-topcap.json"), JSON.stringify({ updated: new Date().toISOString(), date, items: rows.slice(0, TOP) }));
  console.log(`[topcap] ${date} 종가 기준 1~5위: ${rows.slice(0, 5).map((r) => `${r.s} ${r.cap}억 달러`).join(", ")}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((err) => { console.error(err); process.exit(1); });
