#!/usr/bin/env node
// 마이 페이지의 '뉴스 및 공시'용 종목별 뉴스 스냅샷.
// 대가들의 13F 보유 종목(filings 브랜치) + 인기 종목/ETF 목록을 모아
// Yahoo Finance 검색 API 에서 종목당 최신 기사 2개씩 받아 제목을 한국어로 번역해 저장한다.
// 제목 번역은 Claude(scripts/claude-translate.mjs)로 하고, 지난번과 같은 제목은 지난 번역을 다시 쓴다.
// 시크릿이 없거나 Claude 가 실패한 제목만 무료 번역기로 한다.
// 기존 CNBC 뉴스 워크플로(news-data.yml)에서 하루 4회(한국시간 0시·6시·12시·18시)에 함께 실행된다.
//
// 결과물 (출력 폴더 기준):
//   stock-news.json  { updated, count, items: { TICKER: [{ title, titleKo, aiKo, url, publisher, published }] } }
//   aiKo: true 면 Claude 번역 (다음 실행이 같은 제목에 다시 씀)
//
// 사용법: node scripts/fetch-stock-news.mjs [출력폴더]
//   STOCKNEWS_PER=2    종목당 기사 수 (기본 2)
//   STOCKNEWS_MAX=250  최대 종목 수 (기본 250)
//   STOCKNEWS_PREV=prev/stock-news.json  지난 결과 (같은 제목의 번역을 다시 쓴다. 없으면 무시)

import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { claudeReady, translateWithClaude } from "./claude-translate.mjs";

const OUT_DIR = process.argv[2] || "news-out";
const REPO = process.env.GITHUB_REPOSITORY || "geniusbyun-kaka/app";
const PER = Number(process.env.STOCKNEWS_PER || 2);
const MAX = Number(process.env.STOCKNEWS_MAX || 250);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 대가 13F 파일 (filings 브랜치). 없으면 조용히 건너뛴다.
const FILINGS_FILES = ["berkshire.json", "pershing.json", "baupost.json", "thirdpoint.json", "greenlight.json", "himalaya.json", "patient.json", "firsteagle.json", "tci.json", "markel.json"];
// 즐겨찾기에 자주 오를 만한 인기 종목·ETF (13F 밖 보완용)
const POPULAR = [
  "AAPL", "MSFT", "NVDA", "GOOGL", "GOOG", "AMZN", "META", "TSLA", "BRK-B", "AVGO",
  "LLY", "JPM", "V", "MA", "XOM", "UNH", "WMT", "COST", "NFLX", "AMD",
  "KO", "PEP", "PG", "JNJ", "HD", "PLTR", "ORCL", "CRM", "INTC", "DIS",
  "QQQ", "SPY", "VOO", "TQQQ", "SCHD", "JEPI", "O", "TLT", "IVV", "DIA",
];

async function fetchJson(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
      if (res.ok) return res.json();
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (i + 1)); continue; }
      throw new Error(`HTTP ${res.status}`);
    } catch (err) { if (i === 2) throw err; await sleep(1500 * (i + 1)); }
  }
  throw new Error(`응답 없음: ${url}`);
}

// 대가들의 최신 분기 보유 종목 티커를 모은다 (실패해도 인기 목록만으로 진행)
async function guruTickers() {
  const out = new Set();
  for (const file of FILINGS_FILES) {
    try {
      const f = await fetchJson(`https://raw.githubusercontent.com/${REPO}/filings/${file}`);
      const latest = f?.quarters?.at?.(-1);
      for (const h of latest?.holdings || []) if (h.ticker && /^[A-Z0-9.-]{1,10}$/.test(h.ticker)) out.add(h.ticker);
      console.log(`[stock-news] ${file}: 보유 종목 ${latest?.holdings?.length ?? 0}개`);
    } catch (err) { console.warn(`[stock-news] ${file} 건너뜀: ${err.message}`); }
  }
  return out;
}

// fetch-news.mjs 와 같은 무료 번역 엔드포인트. 짧은 제목만 번역하므로 가볍게 2회만 시도.
async function toKorean(text) {
  if (!text?.trim()) return null;
  const q = encodeURIComponent(text);
  const endpoints = [
    { u: `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ko&dt=t&q=${q}`, pick: (j) => (j?.[0] || []).map((seg) => seg?.[0] || "").join("") },
    { u: `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=ko&q=${q}`, pick: (j) => (Array.isArray(j) ? (Array.isArray(j[0]) ? j[0][0] : j[0]) : "") },
  ];
  for (const e of endpoints) {
    try {
      await sleep(200);
      const res = await fetch(e.u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const out = String(e.pick(await res.json()) || "").trim();
      if (out && out.toLowerCase() !== text.trim().toLowerCase()) return out;
    } catch {}
  }
  return null;
}

// Yahoo Finance 검색 API 에서 종목 관련 최신 기사. 관련 티커에 해당 종목이 있는 기사를 우선한다.
async function tickerNews(sym) {
  const bases = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];
  let j = null, lastErr = null;
  for (const b of bases) {
    try { j = await fetchJson(`${b}/v1/finance/search?q=${encodeURIComponent(sym)}&quotesCount=0&newsCount=8&enableFuzzyQuery=false`); break; }
    catch (err) { lastErr = err; }
  }
  if (!j) throw lastErr || new Error("검색 실패");
  const news = (j.news || []).filter((n) => n?.title && n?.link);
  const related = news.filter((n) => (n.relatedTickers || []).includes(sym));
  const picked = (related.length ? related : news)
    .sort((a, b) => (b.providerPublishTime || 0) - (a.providerPublishTime || 0))
    .slice(0, PER);
  return picked.map((n) => ({
    title: n.title,
    titleKo: null,
    url: n.link,
    publisher: n.publisher || null,
    published: n.providerPublishTime ? new Date(n.providerPublishTime * 1000).toISOString() : null,
  }));
}

async function main() {
  // Set 은 넣은 순서를 지키고 뒤에서 MAX 로 자르므로, 반드시 수집해야 할 종목을 앞에 넣는다.
  // 1) 뉴스로 등록된 종목(invest/guru-news.json · 예: BSP): 13F 밖 신규 종목이라 여기 아니면 아무 데도 없다.
  //    13F 보유 종목을 먼저 넣으면 전체가 MAX 를 넘을 때 맨 뒤의 이 종목들이 잘려 기사가 영영 안 모인다.
  const tickers = new Set();
  try {
    for (const it of JSON.parse(await readFile("invest/guru-news.json", "utf8")).items || [])
      for (const raw of String(it.ticker || "").split(/[,\s]+/))
        if (/^[A-Z0-9.-]{1,10}$/.test(raw.trim()) && raw.trim()) tickers.add(raw.trim());
  } catch (err) { console.warn(`[stock-news] guru-news.json 읽기 실패: ${err.message}`); }
  // 2) 인기 종목·ETF → 3) 대가 13F 보유 종목 (제한 초과 시 13F 롱테일부터 제외)
  for (const t of POPULAR) tickers.add(t);
  for (const t of await guruTickers()) tickers.add(t);
  const list = [...tickers].slice(0, MAX);
  if (tickers.size > MAX) console.warn(`[stock-news] 종목 ${tickers.size}개 중 ${MAX}개만 수집 (13F 롱테일 ${tickers.size - MAX}개 제외)`);
  console.log(`[stock-news] 대상 종목 ${list.length}개`);
  const items = {};
  let ok = 0, fail = 0;
  for (const sym of list) {
    try {
      const news = await tickerNews(sym);
      if (news.length) { items[sym] = news; ok++; }
      await sleep(150);
    } catch (err) { fail++; console.warn(`[stock-news] ${sym} 실패: ${err.message}`); }
  }
  console.log(`[stock-news] 기사 수집: ${ok}종목 성공 · ${fail}종목 실패. 제목 번역 중…`);
  // 지난번에 Claude 로 번역한 같은 제목은 다시 쓴다 (aiKo 표시가 없는 옛 무료 번역은 새로 번역)
  const known = new Map();
  try {
    const prev = JSON.parse(await readFile(process.env.STOCKNEWS_PREV || path.join("prev", "stock-news.json"), "utf8"));
    for (const list of Object.values(prev.items || {})) for (const n of list) if (n.aiKo && n.title && n.titleKo) known.set(n.title, n.titleKo);
  } catch {}
  const all = Object.values(items).flat();
  for (const n of all) if (known.has(n.title)) { n.titleKo = known.get(n.title); n.aiKo = true; }
  const titles = [...new Set(all.filter((n) => !n.titleKo).map((n) => n.title))];
  console.log(`[stock-news] 제목 ${all.length}개 · 지난 번역 재사용 ${all.length - all.filter((n) => !n.titleKo).length}개 · 새로 번역 ${titles.length}개`);
  if (titles.length && claudeReady()) {
    const ko = await translateWithClaude(titles.map((t, i) => ({ id: String(i), kind: "title", text: t })));
    const byTitle = new Map(titles.map((t, i) => [t, ko.get(String(i))]));
    for (const n of all) if (!n.titleKo && byTitle.get(n.title)) { n.titleKo = byTitle.get(n.title); n.aiKo = true; }
    console.log(`[stock-news] Claude 번역 ${ko.size}/${titles.length}개`);
  }
  for (const n of all) if (!n.titleKo) n.titleKo = await toKorean(n.title);
  const out = { updated: new Date().toISOString(), source: "Yahoo Finance", count: Object.keys(items).length, perTicker: PER, items };
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(path.join(OUT_DIR, "stock-news.json"), JSON.stringify(out));
  console.log(`[stock-news] ${path.join(OUT_DIR, "stock-news.json")} 저장 (${out.count}종목)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
