// 버핏 판정 시리즈의 공개 순서 고정.
// 시총 순서를 매주 라이브 값으로 다시 짜면 시총이 뒤집힌 종목이 이미 공개한 회차 자리로 끼어들고
// 공개했던 종목이 화면에서 사라진다 (2026-11-07 셀트리온·삼천당제약이 4회차로 끼어들고 5회차였던
// 삼성SDI·원익IPS가 사라진 사례). 그래서 공개된 회차의 종목은 joker-verdicts.json 의 published
// (시장별 티커 순서)에 기록해 두고 이후 실행에서도 그 순서를 그대로 지킨다.

import { EPS_CALC, FCF_CALC } from "./buffett-rules.mjs";

// 첫 공개 주의 월요일 (KST). 2026-12-15 데이빗 결정: 판정 기준을 제2 버크셔 투자원칙으로 전면 교체하면서
// 시리즈를 1회차부터 다시 시작한다 (옛 기준 시리즈는 2026-10-05 ~ 12-14, 11회차까지 공개됐었음).
// 2026-12-18 데이빗 결정: 1회차를 바로 공개하려고 12-21 에서 이번 주 월요일 12-14 로 당겼다 (2회차는 12-21 월요일).
// 이 값이 바뀌면 published 를 이어받지 않으므로, 아직 아무 회차도 공개되지 않았을 때만 바꾼다
export const SERIES_START = "2026-12-14";

// published 가 아직 없는 첫 실행용 초기값 (새 시리즈는 빈 목록에서 시총 순서대로 쌓는다)
export const PUBLISHED_SEED = { kospi: [], kosdaq: [] };

// 회차(매주 집중분석)를 소비하는 정식 판정만. 추가 판정(extra: 금융·지주·리츠)은
// 판정 결과가 있어도 회차를 쓰지 않고 원래 시총 자리에 붙는다 (2026-12-06 결정 · 공개 회차 불변 원칙)
export const judgeable = (r) => !!r && !r.extra && (r.verdict === "pass" || r.verdict === "fail" || r.verdict === "grey");

// 월요일보다 먼저 공개한 회차 (회차 → 공개한 날, KST). 그다음 회차는 원래 월요일에 열린다.
// invest/index.html 의 JKV_EARLY 와 똑같이 맞춘다. 다르면 이미 보이는 회차의 판정이 고정되지 않는다
export const EARLY_OPEN = { 3: "2026-12-26" };

// 이미 공개된 회차 수 (월요일 00:00 KST 에 다음 회차가 열린다)
export function publishedEpisodes(now) {
  const weekly = Math.max(0, Math.floor((now - new Date(`${SERIES_START}T00:00:00+09:00`)) / 6048e5)) + 1;
  const early = Object.entries(EARLY_OPEN).filter(([, d]) => now >= new Date(`${d}T00:00:00+09:00`)).map(([ep]) => Number(ep));
  return Math.max(weekly, ...early);
}

// 공개된 회차의 판정 고정 (2026-12-26 데이빗 결정): 순서만 고정하고 판정을 매주 새 주가로 다시 계산하면
// 이미 '탈락'으로 공개한 종목이 주가만 움직여도 '통과'로 바뀔 수 있다. 그래서 이미 공개된 종목은 직전 파일의
// 판정과 숫자를 그대로 쓰고(locked), 아직 공개 전인 다음 회차부터만 새로 계산한다.
// 순위(rank)는 화면에 적지 않고 줄 순서에만 쓰므로 이번 실행 값을 따른다. judgedAt 은 판정을 계산한 날, priceDate 는 그때 쓴 주가의 거래일이다.
// priceDate 를 적기 전에 만든 1·2회차는 2026-12-19(토) 오전 실행의 값이라 직전 거래일 12-18(금) 종가를 썼다.
const PRICE_DATE_OF = { "2026-12-19": "2026-12-18" };
// 2026-12-26 데이빗 결정: 최근 5년 EPS 성장률 기준과 PER 상한 15배는 이미 공개한 1~3회차에도 적용한다.
// 그래서 직전 행에 이 기준이 없거나 예전 계산법(calc)이면 한 번만 새로 계산하고(주가는 공개 당시 거래일 그대로), 그다음 실행부터 다시 고정한다
// 원칙 3 을 '미공시' 로 적었던 행(3회차)과, 사업보고서 주석을 아직 못 받아 본 행(retry)도 다시 계산한다 (2026-12-26 데이빗 결정)
// 2026-12-29 데이빗 결정: FCF 전환율의 새 기준(성장 기업 35% · 일회성 이익 보정)도 이미 공개한 회차에 똑같이 한 번 적용한다
const itemsOf = (r) => (r?.gates || []).flatMap((g) => g.items || []);
const hasCalc = (r, k, calc) => itemsOf(r).some((i) => i.k === k && (i.calc ?? 1) >= calc);
export const needsRejudge = (r) => !hasCalc(r, "epsGrow", EPS_CALC) || !hasCalc(r, "fcfConv", FCF_CALC) || itemsOf(r).some((i) => i.retry || /미공시/.test(i.value || ""));

// 자동으로 확인하지 못한 기준(needCheck)이 있는 종목은 데이빗이 확인하기 전까지 공개하지 않는다 (2026-12-26 데이빗 결정).
// confirmed: scripts/joker-confirmed.json 의 티커 → { year, items }. 확인한 사업연도와 기준에만 효력이 있다
export const unchecked = (r, confirmed = {}) => {
  const c = confirmed?.[r?.ticker], ok = c && c.year === r?.ref?.basisYear ? c.items || [] : [];
  return itemsOf(r).filter((i) => i.needCheck && !ok.includes(i.k));
};
const hasVerdict = (r) => !!r && (r.verdict === "pass" || r.verdict === "fail" || r.verdict === "grey");
// 공개된 회차에서 숫자 한 줄만 바로잡기 (2026-12-26 데이빗 결정): 전환사채 · 유동성장기부채가 차입금에서 빠져 순현금이 조금 크게 적혔던 두 종목.
// 적혀 있는 값이 from 과 똑같을 때만 바꾸고, 통과/탈락과 다른 숫자 · 주가는 그대로 둔다. 데이빗이 정한 것만 적는다
const VALUE_FIX = {
  "005930": { k: "ndEbitda", from: "순현금 1,017,598억원", to: "순현금 1,005,823억원" },
  "196170": { k: "ndEbitda", from: "순현금 4,250억원", to: "순현금 4,234억원" },
};
const fixValue = (ticker, gates) => {
  const x = VALUE_FIX[ticker];
  return x ? gates.map((g) => ({ ...g, ...(g.items ? { items: g.items.map((i) => (i.k === x.k && i.value === x.from ? { ...i, value: x.to } : i)) } : {}) })) : gates;
};
export function lockRow(prev, live, prevDate) {
  // 2026-12-23 이전 행에 남은 옛 원칙 1(AI 판단, g1)은 화면(jkvFinOnly)과 똑같이 걷어낸 결과로 고정한다
  const failKeys = (prev.failKeys || []).filter((k) => !k.startsWith("biz"));
  const onlyBiz = prev.verdict === "fail" && !failKeys.length && (prev.failKeys || []).length > 0;
  const judgedAt = prev.judgedAt || prevDate || null;
  return {
    ...prev,
    ...(prev.failKeys ? { failKeys } : {}),
    ...(prev.gates ? { gates: fixValue(prev.ticker, prev.gates.filter((g) => g.k !== "g1")) } : {}),
    verdict: onlyBiz ? "pass" : prev.verdict,
    rank: live?.rank ?? prev.rank,
    judgedAt,
    priceDate: prev.priceDate || PRICE_DATE_OF[judgedAt] || null,
    locked: true,
  };
}

// live: 이번 실행의 시총 순서 행 목록(판정 불가 행은 kr-topcap.json 자리를 지킨 채 끼어 있음)
// published: 고정된 티커 순서, prevRows: 직전 joker-verdicts.json 의 같은 시장 행, target: 확정할 회차 수
// open: 이미 공개된 회차 수 (여기까지는 직전 판정을 그대로 쓴다), prevDate: 직전 파일을 만든 날
// confirmed: 데이빗이 확인한 종목 (unchecked 참고)
// 반환: { rows, published, held } — held 는 확인을 기다리느라 뺀 행, rows 는 판정 가능 종목이 고정 순서(그다음 시총 순)로 놓인 목록
export function freezeSeries(live, published, prevRows, target, { open = 0, prevDate = null, confirmed = {} } = {}) {
  const prev = new Map((prevRows || []).map((r) => [r.ticker, r]));
  // 회차 사이에 함께 공개된 추가 판정(금융·지주·리츠)도 고정한다: 직전 파일에서 마지막 공개 회차보다 앞에 있던 행
  const shownExtra = new Map();
  let seen = 0;
  for (const r of prevRows || []) {
    if (r.extra && hasVerdict(r) && (r.locked || seen < open)) shownExtra.set(r.ticker, r);
    if (judgeable(r)) seen++;
  }
  // 확인을 기다리는 종목은 목록에서 통째로 뺀다 (회차도 쓰지 않아 다음 종목이 먼저 나간다). 이미 공개된 종목은 그대로 둔다
  const shown = new Set([...(published || []).slice(0, open), ...shownExtra.keys()]);
  const held = live.filter((r) => !shown.has(r.ticker) && unchecked(r, confirmed).length);
  const heldSet = new Set(held.map((r) => r.ticker));
  live = live.filter((r) => !heldSet.has(r.ticker));
  const byTicker = new Map(live.map((r) => [r.ticker, r]));
  const ledger = [];
  for (const t of published || []) if (t && !ledger.includes(t) && !heldSet.has(t)) ledger.push(t);
  // 다음 월요일 회차까지 확정: 아직 고정되지 않은 판정 가능 종목을 시총 순으로 이어 붙인다
  const queue = live.filter((r) => judgeable(r) && !ledger.includes(r.ticker));
  while (ledger.length < target && queue.length) ledger.push(queue.shift().ticker);
  // 고정 종목이 이번 판정에서 일시적으로 판정 불가가 됐어도(데이터 장애) 공개했던 행을 그대로 쓴다
  const openSet = new Set((published || []).slice(0, open));
  for (const t of [...openSet]) if (prev.has(t) && needsRejudge(prev.get(t)) && judgeable(byTicker.get(t))) openSet.delete(t);
  const rowOf = (t) => {
    const r = byTicker.get(t);
    if (openSet.has(t) && judgeable(prev.get(t))) return lockRow(prev.get(t), r, prevDate);
    if (judgeable(r)) return r;
    const p = prev.get(t);
    return judgeable(p) ? p : null;
  };
  const frozenRows = ledger.map(rowOf).filter(Boolean);
  const frozenSet = new Set(ledger);
  const seq = [...frozenRows, ...live.filter((r) => judgeable(r) && !frozenSet.has(r.ticker))];
  const rows = [];
  let p = 0;
  for (const r of live) {
    if (judgeable(r)) { if (p < seq.length) rows.push(seq[p++]); }
    else if (!frozenSet.has(r.ticker)) rows.push(shownExtra.has(r.ticker) ? lockRow(shownExtra.get(r.ticker), r, prevDate) : r); // 판정 불가 행은 원래 자리(앞선 판정 가능 종목 수)를 지킨다
  }
  while (p < seq.length) rows.push(seq[p++]);
  return { rows, published: ledger, held };
}
