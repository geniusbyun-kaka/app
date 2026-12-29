// 제2 버크셔 투자원칙 (2026-12-15 데이빗 결정으로 버핏 판정 시리즈에 전면 적용).
// 원문: Claude Doc "제2 버크셔 투자원칙" 4장 최종 체크리스트를 DART 사업보고서 데이터로 옮긴 것.
//
// 판정 순서
//   0단계 트랙 분류: T1 훌륭한 기업 · T2 일시적 훼손 할인 · T3 구조적 디스카운트 딥밸류
//     트랙은 내부 계산용이다 (2026-12-20 데이빗 결정: 회원 화면에 T1·T2·T3 를 보이지 않는다). 트랙이 정하는 것은
//     정상 ROE 커트라인(T3 8%)과 가격 조건(정상 PER 상한 · T3 PBR 1배)뿐이고, 어느 트랙에도 안 들면 가격 조건 탈락으로 보인다
//   재무 원칙 4개 = 필수 기준 10줄 (하나라도 실패하면 탈락) + 가점 1줄 + 스스로 판단하는 마지막 원칙 (2026-12-23 데이빗 결정)
//     원칙 1 정상 이익력 (g2) ........................... ① 흑자 연도 ② 정상 ROE(중앙값) ③ 누적 FCF ÷ 누적 순이익
//     원칙 2 영구 훼손 레드플래그 0개 (g3) ............... ④ 매출 정체(물가 미만이면 경보) ⑤ 영업이익률 하락 추세 (감사의견은 한정·부적정·의견거절일 때만 탈락 줄로 보임)
//     원칙 3 최악에도 살아남는 재무 (g4) ................. ⑥ 순차입금 ÷ EBITDA ⑦ 이자보상배율 (금융은 ROA)
//     원칙 4 가격 (g5) .................................. ⑧ 정상 이익수익률 + 성장률 ≥ max(10%, 국고채 + 6%p) ⑨ 트랙별 정상 PER 상한 (T3 는 PBR 1배도)
//     가점 (gb) ......................................... ⑩ 주주환원수익률 3년 평균 4% 이상. 못 미쳐도 탈락이 아니다
//     원칙 5 10년 뒤에도 더 강할 사업인가 (g6) ........... 판정하지 않고 늘 '?'. 회원이 공부해서 스스로 판단할 몫이라 통과/탈락에 영향이 없다
//   같은 날 AI 가 판단하던 옛 원칙 1(게이트 g1)과 12-20 에 넣었던 세 줄(FCF 플러스 연도 · 이익률 변동계수 · 설비투자 부담)은 뺐다.
//   게이트 키(g2~g5)는 이미 저장된 데이터와 맞추려고 그대로 두고, 화면 번호만 1~4 로 당겼다
//   100점 점수표 (게이트 통과 종목): 운영진 참고용 (candidates.json). 2026-12-18 부터 회원 화면에는 통과/탈락만 보인다
//
// 한국 데이터로 옮기며 정한 것
//   정상 이익 = 정상 ROE(연도별 ROE 의 중앙값) × 최근 지배주주지분. 그래서 정상 이익수익률 = 정상 ROE ÷ PBR
//   이익 성장률은 첫 3년 평균 → 마지막 3년 평균 순이익의 연평균 (두 해 끝점에만 기대지 않게). 주식수 이력이 없어 주당이 아닌 회사 전체 기준
//   성장률 g 는 0% 아래로 내리지 않는다 (구조적 감소는 원칙 2 레드플래그가 따로 걸러낸다)
//   T2 할인 트리거의 "자기 10년 PER 중앙값 대비 30% 할인"은 PER 이력이 없어 "52주 고점 대비 30% 이상 하락"만 쓴다
//   주주환원수익률: 가점 줄은 3년 평균, 참고 지표와 100점 점수표는 최근 사업보고서 1년치
//   기술 대체·원자재 정점·자사주로 만든 EPS 성장은 숫자로 판정하지 않고 운영진 검토에서 본다

export const RULES_VERSION = 2;
export const EPS_CALC = 2; // EPS 성장률 계산법 번호. 계산 오류를 고쳐 공개된 회차도 다시 계산해야 할 때만 올린다 (joker-series.mjs needsRejudge)
export const FCF_CALC = 2; // FCF 전환율 계산법 번호 (2 = 2026-12-29 데이빗 결정: 성장 기업 35% · 일회성 이익 보정). 쓰임은 EPS_CALC 와 같다
export const R = {
  profitShare: 0.8, // 흑자 연도 비율 (10년 중 8년)
  roeNorm: 12, roeNormT3: 8, roeT1: 18, revT1: 5, roeT1Fin: 12,
  epsG: 7, epsSpan: 5, // 최근 5년 EPS 연평균 성장 (%) · 햇수 (2026-12-26 데이빗 결정)
  fcfConv: 60, // 누적 FCF ÷ 누적 순이익 (%)
  // 설비투자를 성장 몫까지 모두 빼는 식이라, 최근 5년 매출이 연 7% 이상 큰 회사는 35% 로 본다 (2026-12-29 데이빗 결정)
  fcfConvG: 35, fcfGrow: 7,
  // 일회성 이익이 난 해: 순이익이 영업이익의 2배를 넘고 그 회사 순이익 중앙값의 3배도 넘는 해 (NAVER 2021년 라인 처분이익).
  // 해마다 지분 투자 이익이 나는 회사는 중앙값도 커서 걸리지 않는다. 그해 순이익은 세후 영업이익(세율 25% 어림)으로 바꿔 더한다
  oneOffOp: 2, oneOffMed: 3, oneOffTax: 0.25,
  inflation: 2, // 한국은행 물가안정목표 (%)
  ndEbitda: 2.5, ndEbitdaInfra: 3.5, intCov: 5, intCovInfra: 3, roaFin: 1.0,
  shYieldBonus: 4, // 가점: 주주환원수익률 3년 평균 (%)
  hurdleFloor: 10, hurdleSpread: 6, grey: 1,
  perT1: 15, perT2: 12, perT3: 10, pbrT3: 1.0, t2Drop: 30,
  gCap: 10, gFloor: 2.5, discMin: 9, discSpread: 4, tg: 2.5,
  scoreBuy: 70, scoreWatch: 60,
  liqEok: 10, liqDays: 20, // 매매 가능성 사전 필터 (버핏 기준 아님)
};

const median = (a) => { const s = a.filter((v) => v != null && isFinite(v)).sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const std = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); };
const lin = (v, lo, hi) => (v == null || !isFinite(v) ? 0 : Math.max(0, Math.min(1, (v - lo) / (hi - lo))));
const r1 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 10) / 10);
const n1 = (v) => (v == null || !isFinite(v) ? "–" : (Math.round(v * 10) / 10).toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const n0 = (v) => (v == null || !isFinite(v) ? "–" : Math.round(v).toLocaleString("ko-KR"));
const cagr = (a, b, yrs) => (a > 0 && b > 0 && yrs > 0 ? ((b / a) ** (1 / yrs) - 1) * 100 : null);
const INSURER = /생명|화재|해상|손해|보험/;

// 오너 어닝스 2단계 DCF (억원 → 원/주)
export function dcfFair(oeEok, netCashEok, shares, g, r, tg) {
  const oe = oeEok * 1e8;
  if (!(shares > 0) || !(oe > 0) || r - tg < 0.005) return null;
  let pv1 = 0;
  for (let t = 1; t <= 10; t++) pv1 += (oe * (1 + g) ** t) / (1 + r) ** t;
  const pv2 = (oe * (1 + g) ** 10 * (1 + tg)) / (r - tg) / (1 + r) ** 10;
  return (pv1 + pv2 + netCashEok * 1e8) / shares;
}

// 실적이 12개월이 안 되는 연도 (분할·설립 첫해, 결산월 변경). mon 은 판정 시리즈가 가장 오래된 연도에 채워 넣는다.
// 예: LG에너지솔루션 2020년은 12월 한 달치라 매출 성장률이 부풀려졌다 (2026-12-26)
export const shortYear = (v) => v?.mon > 0 && v.mon < 12;

// 최근부터 끊김 없이 이어진 사용 가능한 연도 (오래된 → 최근 순)
export function usableYears(years, yearList, kind) {
  const fin = kind === "fin";
  const ok = (v) => !!v && !shortYear(v) && v.eq > 0 && v.ni != null && (fin || (v.rev > 0 && v.op != null && v.cfo != null && v.capex != null));
  const ys = [];
  for (const y of [...yearList].reverse()) { if (!ok(years[y])) break; ys.unshift({ ...years[y], year: y }); }
  return ys;
}

// 연도별 EPS 를 지금 주식수 기준으로 맞춘다. 분할·무상증자가 있으면 다음 해 보고서가 전년 EPS 를 새 주식수로 고쳐 적으므로,
// (고쳐 적은 전년 EPS ÷ 원래 EPS) 를 순이익 재작성 비율로 나눈 값이 주식수 조정 비율이다 (삼성전자 2018년 50대 1 분할).
// 한 해라도 확인이 안 되면 순이익으로 대신한다. 고쳐 적지 않았는데 주식수(순이익 ÷ EPS)가 1.8배 넘게 뛴 해도 마찬가지다
// (에코프로비엠 2022년 무상증자: 전년 EPS 가 옛 주식수 그대로라 5년 성장률이 연 -29% 로 잘못 나왔다 · 2026-12-26)
function earnSeries(ys) {
  const ni = { vals: ys.map((v) => v.ni), name: "순이익" };
  if (!ys.every((v) => Number.isFinite(v.eps))) return ni;
  const vals = ys.map((v) => v.eps);
  let k = 1;
  for (let i = ys.length - 1; i > 0; i--) {
    const o = ys[i - 1].eps, p = ys[i].epsP, no = ys[i - 1].ni, np = ys[i].niP;
    if (!Number.isFinite(p)) return ni;
    if (p !== o) {
      if (!(o * p > 0) || !(no * np > 0)) return ni;
      const r = p / o / (np / no);
      const tol = Math.max(0.02, 0.5 / Math.abs(o) + 0.5 / Math.abs(p)); // 원 단위 반올림 오차는 조정으로 보지 않는다
      if (Math.abs(r - 1) > tol) k *= r;
    }
    const jump = p && np && ys[i].eps ? (ys[i].ni / ys[i].eps) / (np / p) : null; // 같은 보고서 안의 올해 주식수 ÷ 전년 주식수
    if (jump > 0 && (jump > 1.8 || jump < 1 / 1.8)) return ni;
    vals[i - 1] = o * k;
  }
  return { vals, name: "EPS" };
}
// 최근 5년 이익 성장: 5년 전과 지금을 견준 연평균 성장률 (%)
// g 가 null 이면 5년 전이나 지금이 적자라 성장률을 잴 수 없고, short 면 사업보고서가 6년치가 안 된다
export function earnGrowth(ys) {
  const { vals, name } = earnSeries(ys.slice(-1 - R.epsSpan)), a = vals.at(-1 - R.epsSpan), b = vals.at(-1);
  return { name, short: vals.length <= R.epsSpan, g: cagr(a, b, R.epsSpan), base: ys.at(-1 - R.epsSpan)?.year };
}

// 1단계: 시세 없이 계산되는 것 (원칙 1·2·3의 숫자, 정상 이익, 성장률 재료)
// opts: { kind: normal|fin|holding|reit, infra: bool, minYears }
export function fundamentals(years, yearList, opts = {}) {
  const kind = opts.kind || "normal";
  const fin = kind === "fin";
  const ys = usableYears(years, yearList, kind);
  if (ys.length < (opts.minYears ?? yearList.length) || ys.length < 5) return null;
  const n = ys.length, last = ys[n - 1];
  const roes = ys.map((v) => (v.ni / v.eq) * 100);
  const roeMed = median(roes);
  const profitYears = ys.filter((v) => v.ni > 0).length;
  const profitNeed = Math.ceil(n * R.profitShare);
  const eg = earnGrowth(ys);
  const niMed = Math.max(0, median(ys.map((v) => v.ni)));
  const oneOff = fin ? [] : ys.filter((v) => v.op > 0 && v.ni > R.oneOffOp * v.op && v.ni > R.oneOffMed * niMed)
    .map((v) => ({ year: v.year, ni: v.ni, to: v.op * (1 - R.oneOffTax) }));
  const niSum = ys.reduce((s, v) => s + (oneOff.find((o) => o.year === v.year)?.to ?? v.ni), 0);
  const fcfSum = fin ? null : ys.reduce((s, v) => s + (v.cfo - v.capex), 0);
  const fcfConv = fin ? null : niSum > 0 ? (fcfSum / niSum) * 100 : null;
  // 매출 (금융업은 매출 항목이 맞지 않아 비운다)
  const hasRev = !fin && ys.every((v) => v.rev > 0);
  const avg3 = (arr, f) => mean(arr.map(f));
  const revCagr = hasRev ? cagr(avg3(ys.slice(0, 3), (v) => v.rev), avg3(ys.slice(-3), (v) => v.rev), n - 3) : null;
  const k5 = Math.min(5, n - 1);
  const revCagr5 = hasRev ? cagr(ys[n - 1 - k5].rev, last.rev, k5) : null;
  const revDowns3 = hasRev ? [1, 2, 3].filter((i) => ys[n - i].rev < ys[n - i - 1].rev).length : null;
  const revUps = hasRev ? ys.slice(1).filter((v, i) => v.rev > ys[i].rev).length : null;
  const revYoY = hasRev ? (last.rev / ys[n - 2].rev - 1) * 100 : null;
  // 영업이익률
  const margins = hasRev ? ys.map((v) => (v.op / v.rev) * 100) : null;
  const mLast = margins?.[n - 1], m5 = margins?.[n - 1 - k5];
  const marginDown5 = margins && n >= 6 ? margins.slice(-6).every((m, i, a) => i === 0 || m < a[i - 1]) : false;
  const marginShrink = margins ? m5 > 0 && mLast <= (m5 * 2) / 3 && mLast < margins[n - 2] : false; // 1/3 이상 줄었고 아직 하락 중
  const opCv = margins && mean(margins) > 0 ? std(margins) / mean(margins) : null;
  // 레드플래그 (자동 판정분)
  const revWarn = revCagr5 != null && revCagr5 < R.inflation;
  const rfRev = revWarn && revDowns3 >= 2;
  const rfMargin = !!margins && (marginDown5 || marginShrink);
  // 이익 성장 (첫 3년 평균 → 마지막 3년 평균)
  const niGrowth = cagr(avg3(ys.slice(0, 3), (v) => v.ni), avg3(ys.slice(-3), (v) => v.ni), n - 3);
  // T2 판별 재료: 최근 이익 훼손
  const peak3 = Math.max(ys[n - 4].ni, ys[n - 3].ni, ys[n - 2].ni);
  const niTrend = peak3 > 0 ? (last.ni / peak3 - 1) * 100 : null;
  const niBroken = niTrend != null && niTrend < -15 && last.ni < ys[n - 2].ni;
  const roe3 = roes.slice(-3);
  const roeDown = roe3[0] > roe3[1] && roe3[1] > roe3[2];
  const normNi = (roeMed / 100) * last.eq; // 원
  const impaired = niBroken || roeDown || (normNi > 0 && last.ni < 0.7 * normNi);
  // 과거 회복 이력: 순이익이 전년보다 15% 넘게 줄었던 해가 있으면 3년 안에 그 전 수준을 되찾았는가
  let dips = 0, recovered = 0;
  for (let i = 1; i < n - 1; i++) {
    if (ys[i - 1].ni > 0 && ys[i].ni < 0.85 * ys[i - 1].ni) {
      dips++;
      if (ys.slice(i + 1, i + 4).some((v) => v.ni >= ys[i - 1].ni)) recovered++;
    }
  }
  // 재무 생존
  // fl: 재무상태표에 차입금 줄이 없고 '금융부채' 로만 묶은 회사의 금융부채 합계. 주석에서 찾은 차입금(debt)이 있으면 그것을,
  // 없으면 합계를 차입금의 최대치로 본다 (debtMax: 최대치로도 통과하면 확실한 통과, 넘으면 알 수 없음)
  const debtMax = !(last.borrow > 0) && last.fl > 0 && last.debt == null;
  const netDebt = (last.borrow > 0 ? last.borrow : last.debt ?? last.fl ?? 0) - (last.cash ?? 0); // 원
  const ebitda = last.op != null ? last.op + (last.dep ?? 0) : null;
  const netCash = netDebt <= 0;
  const ndEbitda = netCash ? null : ebitda > 0 ? netDebt / ebitda : Infinity;
  // 감가상각비를 재무제표에 따로 적지 않는 회사는 EBITDA 가 실제보다 작게 잡힌다. 그 상태로 통과하면 확실한 통과지만,
  // 상한을 넘으면 정말 넘는지 알 수 없으므로 탈락이 아니라 '확인 못 함'으로 둔다 (2026-12-26 데이빗 결정)
  // 주석의 두 표에서 읽은 숫자가 서로 달라(depAlt · intAlt) 어느 쪽을 쓰느냐에 따라 결과가 갈릴 때도 '확인 못 함'이다
  const ndCap = opts.infra ? R.ndEbitdaInfra : R.ndEbitda, ndOk = (d) => last.op + d > 0 && netDebt / (last.op + d) <= ndCap;
  const ndUnknown = !fin && !netCash && ((last.dep == null || debtMax) && !(ndEbitda <= ndCap) || (last.depAlt > 0 && ndOk(last.dep) !== ndOk(last.depAlt)));
  const icMin = opts.infra ? R.intCovInfra : R.intCov;
  const intSplit = last.intAlt > 0 && last.op / last.intExp >= icMin !== last.op / last.intAlt >= icMin;
  const intCov = !fin && last.intExp > 0 && last.op != null && !intSplit ? last.op / last.intExp : null;
  const insurer = fin && INSURER.test(opts.name || "");
  const roaMed = fin ? median(ys.map((v) => (v.liab > 0 ? (v.ni / (v.liab + v.eq)) * 100 : null))) : null;
  // 오너 어닝스 (정상 이익 기준): 정상 순이익 + 감가상각 − min(감가상각, CAPEX 중앙값)
  const dep = last.dep ?? 0;
  const oeNorm = fin ? normNi : normNi + dep - Math.min(dep, median(ys.map((v) => v.capex ?? 0)) ?? dep);
  const cfoSum = fin ? 0 : ys.reduce((s, v) => s + v.cfo, 0);
  return {
    kind, fin, insurer, infra: !!opts.infra, n, span: `${ys[0].year}~${last.year}`, lastYear: last.year,
    roes, roeMed, roe3, profitYears, profitNeed, eg, fcfConv, oneOff, fcfCut: revCagr5 >= R.fcfGrow ? R.fcfConvG : R.fcfConv, revCagr, revCagr5, revDowns3, revUps, revYoY, hasRev,
    margins, mLast, m5, k5, marginDown5, marginShrink, opCv, revWarn, rfRev, rfMargin,
    niGrowth, niTrend, niBroken, roeDown, impaired, dips, recovered, lastNi: last.ni, eq: last.eq,
    normNi, netDebt, netCash, debtMax, ebitda, ndEbitda, ndUnknown, noteTried: !!last.nt, intCov, roaMed, oeNorm,
    debtRatio: last.liab != null ? (last.liab / last.eq) * 100 : null,
    capexCfo: cfoSum > 0 ? (ys.reduce((s, v) => s + v.capex, 0) / cfoSum) * 100 : null,
    buyback: last.tsBuy != null ? (last.tsBuy ?? 0) - (last.tsSell ?? 0) : null, // 원
    // 자사주 순매입 3년 평균 (원). 한 해라도 확인하지 못했으면(undefined) null
    buyback3: ys.slice(-3).every((v) => v.tsBuy !== undefined) ? mean(ys.slice(-3).map((v) => Math.max((v.tsBuy ?? 0) - (v.tsSell ?? 0), 0))) : null,
    op: last.op,
  };
}

// 원칙 1·2·3 (시세와 무관). roeMin 은 트랙에 따라 12% 또는 8%(T3)
function gate2(f, roeMin) {
  const items = [
    { k: "profitYears", label: `흑자 연도 (최근 ${f.n}년)`, rule: `${f.profitNeed}년 이상`, value: `${f.profitYears}년`, pass: f.profitYears >= f.profitNeed },
    { k: "roeMed", label: `정상 ROE (${f.n}년 중앙값)`, rule: `${roeMin}% 이상`, note: roeMin === R.roeNormT3 ? "PER 10배 · PBR 1배 이하로 이익에 비해 아주 싼 회사는 8% 기준" : null, value: `${n1(f.roeMed)}%`, pass: f.roeMed >= roeMin },
  ];
  // 최근 5년 이익 성장 (2026-12-26 데이빗 결정). 이미 나온 숫자로만 보므로 확률은 쓰지 않는다
  const { name, short, g, base } = f.eg;
  items.push({ k: "epsGrow", calc: EPS_CALC, label: `최근 ${R.epsSpan}년 ${name} 성장률 (연평균)`, rule: `연 ${R.epsG}% 이상`,
    note: name === "EPS" ? null : "연도별 EPS 를 모두 확인하지 못해 순이익으로 계산했습니다",
    ...(short ? { value: "6년치 필요", pass: null, unknown: true } : { value: g == null ? `계산 불가 (${base}년 또는 최근 적자)` : `연 ${n1(g)}%`, pass: g != null && g >= R.epsG }) });
  if (f.fin) {
    const na = "금융업은 대출·투자가 영업현금흐름에 섞여 판정 불가";
    items.push({ k: "fcfConv", calc: FCF_CALC, label: "FCF 전환율", rule: `${R.fcfConv}% 이상`, value: "–", pass: null, na });
    return items;
  }
  const fcfNote = [
    f.fcfCut !== R.fcfConv && `최근 ${f.k5}년 매출이 연 ${R.fcfGrow}% 이상 성장한 회사라, 성장을 위한 설비투자를 감안해 ${f.fcfCut}%로 봅니다 (기본 ${R.fcfConv}%)`,
    f.oneOff.length && `${f.oneOff.map((o) => o.year).join("·")}년은 일회성 이익으로 순이익이 영업이익보다 훨씬 커서, 그해 순이익 대신 세후 영업이익으로 계산했습니다`,
  ].filter(Boolean).join(". ") || null;
  items.push({ k: "fcfConv", calc: FCF_CALC, label: `FCF 전환율 (${f.n}년 누적 FCF ÷ 누적 순이익)`, rule: `${f.fcfCut}% 이상`, note: fcfNote, value: f.fcfConv == null ? "계산 불가 (누적 순이익 적자)" : `${n0(f.fcfConv)}%`, pass: f.fcfConv != null && f.fcfConv >= f.fcfCut });
  return items;
}
function gate3(f, audit) {
  const items = [];
  if (f.hasRev) {
    items.push({ k: "rfRev", label: `매출 정체 (${f.k5}년 연평균 성장 · 최근 3년 감소 횟수)`, rule: "정체 아님", note: `${f.k5}년 매출 성장이 물가(${R.inflation}%)보다 낮으면서 최근 3년 중 2년 이상 줄었으면 탈락`,
      value: `연 ${n1(f.revCagr5)}% · ${f.revDowns3}번 감소`, pass: !f.rfRev, warn: f.revWarn && !f.rfRev ? "매출 성장이 물가보다 낮아 검토 경보" : null });
    items.push({ k: "rfMargin", label: `영업이익률 추세 (${f.k5}년 전 → 최근)`, rule: "하락 추세 아님", note: "5년 연속 하락했거나, 5년 사이 3분의 1 넘게 줄고 아직 내려가는 중이면 탈락",
      value: `${n1(f.m5)}% → ${n1(f.mLast)}%${f.marginDown5 ? " (5년 연속 하락)" : ""}`, pass: !f.rfMargin });
  } else {
    items.push({ k: "rfRev", label: "매출 정체", rule: "", value: "–", pass: null, na: "금융업은 매출 구조가 달라 판정 불가" });
  }
  // 감사의견은 거의 모든 회사가 적정이라 기준 줄로 보이지 않고, 한정·부적정·의견거절일 때만 탈락 줄로 나타난다 (2026-12-20)
  if (audit && audit.ok === false) items.push({ k: "rfAudit", label: "감사의견 (최근 3년)", rule: "적정의견", value: audit.text, pass: false });
  return items;
}
function gate4(f) {
  if (f.fin) {
    if (f.insurer) return [{ k: "roa", label: "보험 합산비율", rule: "5년 중 4년 100% 미만", value: "–", pass: null, na: "사업보고서 재무제표만으로는 합산비율을 계산할 수 없어 판정 불가" }];
    return [{ k: "roa", label: `ROA (${f.n}년 중앙값 · 순이익 ÷ 총자산)`, rule: `${n1(R.roaFin)}% 이상`, value: f.roaMed == null ? "–" : `${n1(f.roaMed * 1)}%`, pass: f.roaMed == null ? null : f.roaMed >= R.roaFin }];
  }
  const ndCap = f.infra ? R.ndEbitdaInfra : R.ndEbitda, icMin = f.infra ? R.intCovInfra : R.intCov, infra = f.infra ? " (인프라)" : "";
  // 자동으로 확인하지 못한 줄: needCheck 가 있으면 데이빗이 확인하기 전까지 공개하지 않고, retry 는 사업보고서 주석을 아직 못 받아 본 것 (joker-series.mjs)
  const UNSURE = "자동으로 확인 못 함", mark = { needCheck: true, ...(f.noteTried ? {} : { retry: true }) };
  const intUnknown = f.intCov == null && !f.netCash;
  return [
    { k: "ndEbitda", label: "순차입금 ÷ EBITDA", rule: `${n1(ndCap)}배 이하 또는 순현금${infra}`,
      value: f.netCash ? `순현금 ${n0(-f.netDebt / 1e8)}억원${f.debtMax ? " 이상" : ""}` : f.ndUnknown ? UNSURE : f.ndEbitda === Infinity ? "EBITDA 적자" : `${n1(f.ndEbitda)}배${f.debtMax ? " 이하" : ""}`,
      pass: f.netCash ? true : f.ndUnknown ? null : f.ndEbitda <= ndCap,
      ...(f.ndUnknown ? { ...mark, unknown: true, note: "사업보고서에서 차입금이나 감가상각비를 자동으로 확실히 읽지 못했습니다" } : {}) },
    { k: "intCov", label: "이자보상배율 (영업이익 ÷ 이자비용)", rule: `${icMin}배 이상${infra}`, note: intUnknown ? "사업보고서에서 이자비용을 자동으로 확실히 읽지 못했습니다" : null, ...(intUnknown ? mark : {}),
      value: f.intCov != null ? `${n1(f.intCov)}배` : f.netCash ? "순현금" : UNSURE, pass: f.intCov != null ? f.intCov >= icMin : f.netCash ? true : null },
  ];
}

// 시세 없이 미리 거를 수 있는지 (조커픽 스크리닝용 · T3 의 ROE 8% 하한까지 열어 둔다)
export function prePass(f, audit = null) {
  const all = [...gate2(f, R.roeNormT3), ...gate3(f, audit), ...gate4(f)];
  return all.every((i) => i.pass !== false && !i.unknown);
}

export const hurdleOf = (ktb) => Math.max(R.hurdleFloor, ktb + R.hurdleSpread);
const missingPriceOf = (price, shares) => !price || !shares;

// 2단계: 시세까지 넣어 트랙·게이트·점수·판정을 모두 계산
// mkt: { price, shares, hi52, lo52, avgValueEok, majorHolder, divTotEok, divCut, audit, ktb }
export function judge(f, mkt = {}) {
  const ktb = mkt.ktb ?? 4.3;
  const hurdle = hurdleOf(ktb);
  const price = mkt.price > 0 ? mkt.price : null;
  const shares = mkt.shares > 0 ? mkt.shares : null;
  const mcap = price && shares ? (price * shares) / 1e8 : null; // 억원
  const pbr = mcap ? mcap / (f.eq / 1e8) : null;
  const ep = pbr ? f.roeMed / pbr : null; // 정상 이익수익률 %
  const perNorm = ep > 0 ? 100 / ep : null;
  // 성장률 g = min(이익 성장률, ROE × 유보율, 10%) · 하한 min(이익 성장률, 2.5%) · 0% 아래로 내리지 않음
  const payout = mkt.divTotEok != null && f.lastNi > 0 ? (mkt.divTotEok * 1e8) / f.lastNi : null;
  const retention = payout != null ? Math.max(0, Math.min(1, 1 - payout)) : null;
  const reinvest = retention != null ? f.roeMed * retention : null;
  let g;
  if (f.roeMed >= 25 && retention != null && retention < 0.2 && f.niGrowth != null) g = Math.min(f.niGrowth, R.gCap); // 씨즈캔디형 예외
  else if (f.niGrowth == null && reinvest == null) g = 0; // 성장 근거가 없으면 성장 0%로 본다
  else g = Math.min(...[f.niGrowth, reinvest, R.gCap].filter((v) => v != null));
  if (f.niGrowth != null) g = Math.max(g, Math.min(f.niGrowth, R.gFloor));
  g = Math.max(0, g);
  const epg = ep != null ? ep + g : null;
  // 0단계 트랙
  const drop52 = price && mkt.hi52 > 0 ? (1 - price / mkt.hi52) * 100 : null;
  const t1q = f.roeMed >= (f.fin ? R.roeT1Fin : R.roeT1) && (f.fin || (f.revCagr != null && f.revCagr >= R.revT1));
  const normalPower = f.roeMed >= R.roeNorm && f.profitYears >= f.profitNeed;
  let track = null;
  if (normalPower && f.impaired && drop52 != null && drop52 >= R.t2Drop) track = "T2";
  else if (t1q) track = "T1";
  else if (perNorm != null && perNorm <= R.perT3 && pbr <= R.pbrT3 && f.roeMed >= R.roeNormT3) track = "T3";
  const trackWhy = track === "T1" ? `정상 ROE ${n1(f.roeMed)}% (${f.fin ? R.roeT1Fin : R.roeT1}% 이상)${f.fin ? "" : ` · 매출 연평균 ${n1(f.revCagr)}% 성장 (${R.revT1}% 이상)`}`
    : track === "T2" ? `${f.n}년 정상 이익력(ROE 중앙값 ${n1(f.roeMed)}%)은 있는데 최근 이익이 꺾였고, 주가가 52주 고점보다 ${n0(drop52)}% 낮습니다${t1q ? " (T1 품질도 갖춤)" : ""}`
    : track === "T3" ? `정상 PER ${n1(perNorm)}배 · PBR ${n1(pbr * 1)}배 · 정상 ROE ${n1(f.roeMed)}%`
    : [
      `T1 아님: 정상 ROE ${n1(f.roeMed)}% (18% 필요)${f.fin ? "" : `, 매출 연평균 ${n1(f.revCagr)}% (5% 필요)`}`,
      normalPower && f.impaired ? `T2 아님: 이익은 꺾였지만 주가가 52주 고점보다 ${drop52 == null ? "–" : n0(drop52)}%만 낮음 (30% 필요)` : "T2 아님: 정상 이익력이 꺾인 상황이 아님",
      `T3 아님: 정상 PER ${n1(perNorm)}배 · PBR ${pbr == null ? "–" : n1(pbr)}배 (10배 · 1배 이하 필요)`,
    ].join(" / ");
  // 게이트
  const roeMin = track === "T3" ? R.roeNormT3 : R.roeNorm;
  const g2 = gate2(f, roeMin), g3 = gate3(f, mkt.audit ?? null), g4 = gate4(f);
  const perCap = track === "T1" ? R.perT1 : track === "T2" ? (t1q ? R.perT1 : R.perT2) : track === "T3" ? R.perT3 : null;
  const hurdleState = epg == null ? null : epg >= hurdle ? true : epg >= hurdle - R.grey ? "grey" : false;
  // ⑧ 기대수익률 허들. 1%p 안쪽으로 못 미친 회색지대도 탈락이다 (2026-12-18: 운영진 검토 없이 통과/탈락만). grey 는 화면 표기용
  // ⑨ 정상 PER 상한. 트랙 이름은 보이지 않고, 어느 트랙에도 안 들면 이 줄이 '버크셔형 매수 유형 아님'으로 탈락한다
  const t3 = track === "T3", noPrice = missingPriceOf(price, shares);
  const perSub = noPrice ? [] : !track ? ["track"] : [!(perNorm <= perCap) && "perCap", t3 && !(pbr <= R.pbrT3) && "pbrCap"].filter(Boolean);
  const g5 = [
    { k: "hurdle", label: "기대수익률 (정상 이익수익률 + 성장률)", rule: `${n1(hurdle)}% 이상`, note: `기준 = max(10%, 국고채 10년물 ${n1(ktb)}% + 6%p). 정상 이익수익률은 정상 ROE ÷ PBR, 성장률은 최대 ${R.gCap}%`,
      value: epg == null ? "시세 없음" : `${n1(ep)}% + ${n1(g)}% = ${n1(epg)}%`, pass: hurdleState === "grey" ? false : hurdleState, grey: hurdleState === "grey" },
    { k: "perCap", label: `정상 이익 기준 PER${t3 ? " · PBR" : ""}`, rule: !track ? "버크셔형 매수 유형" : `${perCap}배 이하${t3 ? ` · PBR ${n1(R.pbrT3)}배 이하` : ""}`,
      note: `정상 ROE 18% 이상에 매출이 연 5% 이상 크는 회사는 ${R.perT1}배, 정상 이익력은 있는데 이익이 일시적으로 꺾여 주가가 52주 고점보다 30% 넘게 빠진 회사는 ${R.perT2}배(품질이 높으면 ${R.perT1}배), 그 밖의 회사는 10배 이하이면서 PBR 1배 이하(정상 ROE 8% 이상)여야 통과합니다`,
      value: noPrice ? "시세 없음" : `${perNorm == null ? "–" : `${n1(perNorm)}배`}${t3 || !track ? ` · PBR ${n1(pbr)}배` : ""}`, pass: noPrice ? null : !perSub.length, sub: perSub },
  ];
  // ⑩ 가점: 주주환원수익률 3년 평균. pass 는 늘 null 이라 통과/탈락에 영향이 없다
  const div3 = mkt.divHistEok?.length ? mean(mkt.divHistEok) : null;
  const sh3 = mcap && div3 != null ? ((div3 + (f.buyback3 ?? 0) / 1e8) / mcap) * 100 : null;
  const gb = [{ k: "shYield", label: "주주환원수익률 (3년 평균)", rule: `${R.shYieldBonus}% 이상`, value: sh3 == null ? "–" : `${n1(sh3)}%`, pass: null, bonus: sh3 == null ? null : sh3 >= R.shYieldBonus,
    note: `(현금배당 + 자사주 순매입) ÷ 시총. 필수가 아니라 가점이라, 못 미쳐도 탈락이 아닙니다${sh3 != null && f.buyback3 == null ? ". 자사주 매입액을 확인하지 못해 배당만 계산했습니다" : ""}` }];
  // 마지막 원칙: 판정하지 않는다
  const g6 = [{ k: "future", label: "10년 뒤에도 이 사업이 지금보다 더 강할까", rule: "스스로 판단", value: "?", pass: null, self: true,
    note: "숫자로는 답할 수 없는 질문이라 모픽은 판정하지 않습니다. 각자가 이 회사를 공부하고 스스로 판단해 볼 수 있어야 합니다." },
    { k: "brand", label: "애플·코카콜라 같은 브랜드 파워가 있는가", rule: "스스로 판단", value: "?", pass: null, self: true,
    note: "값을 올려도 고객이 떠나지 않고 계속 찾는 브랜드인지 생각해 보세요." }];
  const gates = [
    { k: "g2", title: "원칙 1. 정상 이익력", items: g2 },
    { k: "g3", title: "원칙 2. 영구 훼손 레드플래그 0개", items: g3, note: "재무제표 숫자로만 봅니다. 기술 대체·소비자 선호 변화·규제 위험은 마지막 원칙에서 스스로 판단할 몫입니다." },
    { k: "g4", title: "원칙 3. 최악에도 살아남는 재무", items: g4 },
    { k: "g5", title: "원칙 4. 가격", items: g5 },
    { k: "gb", title: "가점 · 판정에 넣지 않음", items: gb },
    { k: "g6", title: "원칙 5. 10년 뒤에도 더 강할 사업인가", items: g6 },
  ];
  for (const gt of gates) gt.pass = gt.items.some((i) => i.pass === false) ? false : gt.items.every((i) => i.pass === true) ? true : null;
  // T2 진단 7문항 (자동 3개 + 운영진 4개)
  const t2 = track === "T2" ? [
    { label: "고객이 남아 있는가 (최근 매출 전년 대비 -5% 이내)", value: f.revYoY == null ? "–" : `${n1(f.revYoY)}%`, pass: f.revYoY == null ? null : f.revYoY >= -5 },
    { label: "과거에 회복한 이력이 있는가 (감익 후 3년 안에 이전 이익 회복)", value: f.dips ? `${f.dips}번 중 ${f.recovered}번 회복` : "큰 감익 이력 없음", pass: f.dips ? f.recovered === f.dips : null },
    { label: "시장이 과잉반응했는가 (52주 고점 대비 30% 이상 하락)", value: `${n0(drop52)}% 하락`, pass: drop52 >= R.t2Drop },
    { label: "원인이 일회성이거나 사업 바깥인가", value: "운영진 검토", pass: null, review: true },
    { label: "손실을 감당할 수 있는가 (자기자본 20% 이내)", value: "운영진 검토", pass: null, review: true },
    { label: "해자의 원천이 그대로인가", value: "운영진 검토", pass: null, review: true },
    { label: "경영진이 대응하고 있는가", value: "운영진 검토", pass: null, review: true },
  ] : null;
  // 안전마진 (정상 오너 어닝스 2단계 DCF · 할인율 max(9%, 국고채 + 4%p) · 영구성장률 2.5%)
  const disc = Math.max(R.discMin, ktb + R.discSpread);
  const netCashEok = -f.netDebt / 1e8;
  const fair = price && shares ? dcfFair(f.oeNorm / 1e8, netCashEok, shares, g / 100, disc / 100, R.tg / 100) : null;
  const margin = fair > 0 ? (fair - price) / fair : null;
  // 주주정렬
  const shYield = mcap ? (((mkt.divTotEok ?? 0) + Math.max((f.buyback ?? 0) / 1e8, 0)) / mcap) * 100 : null;
  const mh = mkt.majorHolder ?? null;
  // 100점 점수표
  const yes = t2 ? t2.filter((x) => !x.review && x.pass === true).length : 0;
  const parts = [
    { k: "quality", label: "품질", max: 30, pts: f.fin ? 30 * lin(f.roeMed, R.roeNorm, 25)
      : 10 * lin(f.roeMed, R.roeNorm, 25) + 10 * lin(f.fcfConv, R.fcfConv, 100) + 10 * lin(f.opCv == null ? null : -f.opCv, -0.6, -0.2),
      why: f.fin ? `정상 ROE ${n1(f.roeMed)}% (25% 만점)` : `정상 ROE ${n1(f.roeMed)}% (25% 만점) · FCF 전환율 ${n0(f.fcfConv)}% (100% 만점) · 이익률 변동계수 ${f.opCv == null ? "–" : n1(f.opCv * 100) + "%"} (20% 이하 만점)` },
    { k: "survival", label: "생존력", max: 10, pts: f.fin ? (f.insurer ? 5 : 10 * lin(f.roaMed, R.roaFin, 1.5)) : f.netCash ? 10 : 10 * lin(f.ndEbitda === Infinity ? null : -f.ndEbitda, -R.ndEbitda, 0),
      why: f.fin ? (f.insurer ? "보험업은 판정 불가라 중간값" : `ROA ${n1(f.roaMed)}% (1.5% 만점)`) : f.netCash ? "순현금 (만점)" : `순차입금 ÷ EBITDA ${f.ndEbitda === Infinity ? "EBITDA 적자" : n1(f.ndEbitda) + "배"} (0배 만점, 2.5배 0점)` },
    { k: "price", label: "가격", max: 30, pts: 15 * lin(epg == null ? null : epg - hurdle, 0, 8) + 15 * lin(margin, 0.2, 0.4),
      why: `기대수익률이 허들보다 ${epg == null ? "–" : n1(epg - hurdle)}%p 높음 (8%p 만점) · 안전마진 점수 (가격이 내재가치의 60% 이하 만점, 80% 이상 0점)` },
    { k: "discount", label: "할인 근거", max: 15,
      pts: track === "T1" ? (f.revUps == null ? 7.5 : 15 * (f.revUps / (f.n - 1))) : track === "T2" ? 15 * (yes / 3) : track === "T3" ? 15 * lin(shYield, 0, 6) : 0,
      why: track === "T1" ? (f.revUps == null ? "매출 이력 판정 불가라 중간값" : `매출이 ${f.n - 1}년 중 ${f.revUps}년 늘었음`) : track === "T2" ? `자동 진단 3문항 중 ${yes}개 예` : track === "T3" ? `촉매: 주주환원수익률 ${n1(shYield)}% (6% 만점)` : "트랙 없음" },
    { k: "align", label: "주주정렬", max: 15, pts: 10 * lin(shYield, 0, 4) + (mh == null ? 3 : mh <= 30 ? 5 : mh <= 50 ? 3 : 0),
      why: `주주환원수익률 ${shYield == null ? "–" : n1(shYield) + "%"} (4% 만점) · 최대주주 지분 ${mh == null ? "확인 못 함" : n1(mh) + "%"} (30% 이하 5점, 50% 이하 3점)` },
  ];
  for (const p of parts) p.pts = Math.round(p.pts * 10) / 10;
  const total = Math.round(parts.reduce((s, p) => s + p.pts, 0));
  const grade = total >= R.scoreBuy ? "buy" : total >= R.scoreWatch ? "watch" : "drop";
  // 판정
  // 탈락 사유: 한 줄에 기준이 둘 이상 묶인 줄(⑨ PER 상한)은 실제로 걸린 기준(sub)을 적는다
  const failKeys = [];
  for (const gt of gates) for (const i of gt.items) if (i.pass === false) failKeys.push(...(i.sub?.length ? i.sub : [i.k]));
  const missingPrice = !price || !shares;
  // 빚이나 이익 성장을 확인하지 못한 종목은 나머지를 다 통과해도 '통과'라고 하지 않는다 (판정 불가)
  const verdict = failKeys.length ? "fail" : missingPrice || gates.some((gt) => gt.items.some((i) => i.unknown && !i.needCheck)) ? "nodata"
    : gates.some((gt) => gt.items.some((i) => i.needCheck)) ? "grey" : "pass"; // grey: 탈락은 없지만 자동으로 확인하지 못한 기준이 있음 (데이빗이 확인해야 공개된다)
  const liq = mkt.avgValueEok != null ? { value: r1(mkt.avgValueEok), days: R.liqDays, min: R.liqEok, pass: mkt.avgValueEok >= R.liqEok } : null;
  return {
    rules: RULES_VERSION, verdict, failKeys, track, t1Quality: t1q, trackWhy, gates, t2,
    score: { total, grade, parts },
    nums: { roeMed: r1(f.roeMed), pbr: r1(pbr), perNorm: r1(perNorm), ep: r1(ep), g: r1(g), epg: r1(epg), hurdle: r1(hurdle), ktb, drop52: r1(drop52), fcfConv: r1(f.fcfConv), mcapEok: mcap ? Math.round(mcap) : null },
    ref: {
      debtRatio: r1(f.debtRatio), capexCfo: r1(f.capexCfo), shYield: r1(shYield), majorHolder: mh, divCut: mkt.divCut ?? null,
      pos52w: price && mkt.hi52 > mkt.lo52 ? Math.round(((price - mkt.lo52) / (mkt.hi52 - mkt.lo52)) * 100) : null, basisYear: f.lastYear,
    },
    liq,
    // 내부 기록용 (화면에 숫자로 보여주지 않는다: 2026-10-02 결정)
    internal: { fair: fair ? Math.round(fair) : null, margin: margin == null ? null : Math.round(margin * 1000) / 1000, disc, oeNormEok: Math.round(f.oeNorm / 1e8), netCashEok: Math.round(netCashEok) },
    years: f.n, span: f.span,
  };
}

// 화면 표기용 짧은 이름
export const FAIL_LABEL = {
  track: "버크셔형 매수 유형 아님", profitYears: "흑자 연도", roeMed: "정상 ROE", epsGrow: "5년 이익 성장", fcfConv: "FCF 전환율",
  rfRev: "매출 정체", rfMargin: "이익률 하락 추세", rfAudit: "감사의견", ndEbitda: "순차입금/EBITDA", intCov: "이자보상배율",
  roa: "ROA", hurdle: "기대수익률 허들", perCap: "PER 상한", pbrCap: "PBR 상한",
};
