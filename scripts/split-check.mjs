// 13F 분기 사이 주식 분할(액면분할·병합) 확인 (2026-12-18)
//
// 13F 에는 주식수와 평가액만 있어서, "주식수가 반으로 줄고 평가액은 그대로" 같은 모양만 보고는
// 병합(2주 → 1주)인지, 절반을 판 뒤 주가가 두 배가 된 것인지 구분할 수 없다.
// (퍼스트 이글 ATRC 2026년 3분기: 595,286주 → 289,343주, 평가액 그대로, 실제로는 매도 뒤 주가 $27.98 → $56.20.
//  예전 판정은 이런 경우 약 100건을 분할로 읽어 매수·매도를 놓쳤다.)
//
// 그래서 수집 단계(fetch-filings.mjs)에서 우리가 모으는 주가 기록(stocks 브랜치, 야후 분할 반영 종가)과 맞춰 본다.
//   13F 로 계산한 1주당 가격 변화(평가액/주식수)  = ip
//   실제 수정주가 변화                          = pr
//   분할 배수 k = pr / ip  (분할이 없으면 1, 2:1 액면분할이면 2, 1:2 병합이면 0.5)
// 확인한 값은 보유 종목에 h.split 으로 적는다 (1 = 분할 없음 확인). 주가 기록이 없는 종목은 적지 않고,
// 앱·매수 알림·서버 단가 계산이 guessSplit 로 보수적으로 추정한다.
// 분할은 회사가 하는 일이라 화면에 따로 표시하지 않는다. 분할 배수만큼 주식수를 맞춘 뒤 매수·매도·변동 없음으로 나눈다.

// 실제로 쓰이는 분할 비율 (그 역수는 병합)
export const SPLIT_RATIOS = [1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50, 100];
const ALL_RATIOS = [...SPLIT_RATIOS, ...SPLIT_RATIOS.map((x) => 1 / x)];

// x 에 가장 가까운 분할 비율 (상대 오차 tol 이내일 때만)
export function nearestRatio(x, tol) {
  if (!(x > 0)) return null;
  let best = null, err = Infinity;
  for (const n of ALL_RATIOS) { const e = Math.abs(x / n - 1); if (e < err) { err = e; best = n; } }
  return err <= tol ? best : null;
}

// 주가 기록이 없을 때의 추정. 이때는 분할인지 매매인지 13F 만으로 가릴 수 없어서 기본은 '분할 아님'(매매)으로 본다.
// 3:1 이상 큰 비율만 예외: 주식수가 분할 비율과 거의 정확히(5% 이내) 바뀌고 평가액은 한 분기에 흔한 범위(0.67~1.5배)면
// 분할로 본다 (운용사가 정확히 10배를 사는 동안 주가가 90% 빠지는 일은 거의 없다).
// 2:1 · 3:2 처럼 작은 비율은 '절반 매도 뒤 주가 두 배'(퍼스트 이글 ATRC) 같은 매매와 똑같이 보여 추정하지 않는다.
export function guessSplit(r, vr) {
  if (!(r > 0) || !(vr > 0)) return 1;
  const n = nearestRatio(r, 0.05);
  if (!n || (n < 3 && n > 1 / 3)) return 1;
  return vr >= 0.67 && vr <= 1.5 ? n : 1;
}

// 분기 사이 이 보유 종목의 분할 배수. h.split(수집 단계 확인값)이 있으면 그것, 없으면 추정
export function splitOf(h, p) {
  if (h.split > 0) return h.split;
  const r = h.shares / p.shares, vr = p.value ? h.value / p.value : null;
  return guessSplit(r, vr);
}

// 분기말(그날 또는 직전 거래일) 종가. 10일 넘게 비어 있으면 null
function closeOn(stock, day) {
  const { dates, close } = stock;
  let lo = 0, hi = dates.length - 1, idx = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (dates[m] <= day) { idx = m; lo = m + 1; } else hi = m - 1; }
  if (idx < 0) return null;
  if ((Date.parse(day) - Date.parse(dates[idx])) / 86400e3 > 10) return null;
  return close[idx] > 0 ? close[idx] : null;
}

// 주가로 분할 배수 확인. 분할 없음 = 1, 분할 = 비율, 판단 못함 = null
export function confirmSplit(stock, prevPeriod, period, p, h) {
  if (!stock || !(p.shares > 0) || !(h.shares > 0) || !(p.value > 0) || !(h.value > 0)) return null;
  const a = closeOn(stock, prevPeriod), b = closeOn(stock, period);
  if (!a || !b) return null;
  const r = h.shares / p.shares, ip = (h.value / h.shares) / (p.value / p.shares), pr = b / a;
  const k = pr / ip;
  if (Math.abs(k - 1) <= 0.2) return 1;
  // 분할이면 운용사 주식수도 그 비율만큼 바뀐다. 주식수가 거의 그대로(±10%)거나 분할 비율과 동떨어지면
  // 분할이 아니라 스핀오프 주가 조정(델→VMware, 포티브→랄리언트)이나 13F 평가액 오류(서드 포인트 AUR)로 본다
  if (Math.abs(r - 1) <= 0.1) return 1;
  const n = nearestRatio(k, 0.1);
  if (!n) return null;
  return r / n >= 0.4 && r / n <= 2.5 ? n : 1;
}

// 분할을 의심할 만한 경우만 주가를 본다: 주식수가 크게 바뀌었거나, 1주당 가격이 크게 바뀐 경우
function suspicious(p, h) {
  if (!(p.shares > 0) || !(h.shares > 0) || !(p.value > 0)) return false;
  const r = h.shares / p.shares, ip = (h.value / h.shares) / (p.value / p.shares);
  return r >= 1.4 || r <= 1 / 1.4 || ip <= 0.6 || ip >= 1.7;
}

// stocks 브랜치 종목 파일({daily:{d0,gaps,close}})을 날짜·종가 배열로
export function decodeStock(json) {
  const d = json?.daily;
  if (!d?.d0 || !Array.isArray(d.gaps) || !Array.isArray(d.close)) return null;
  const dates = [d.d0];
  let t = Date.parse(d.d0);
  for (const g of d.gaps) { t += g * 86400e3; dates.push(new Date(t).toISOString().slice(0, 10)); }
  return { dates, close: d.close };
}

// filers: [{ quarters:[{period, holdings:[{cusip,ticker,shares,value}]}] }]
// loadStock(ticker) → decodeStock 결과 또는 null. cache: { "cusip|period": k } (확인된 값만 저장, 다음 실행에서 재사용)
export async function annotateSplits(filers, loadStock, cache = {}) {
  const stocks = new Map();
  const getStock = async (t) => {
    if (!stocks.has(t)) stocks.set(t, await loadStock(t).catch(() => null));
    return stocks.get(t);
  };
  const stat = { checked: 0, confirmedNone: 0, split: 0, unknown: 0 };
  for (const f of filers) {
    const qs = f.quarters;
    for (let i = 1; i < qs.length; i++) {
      const prev = new Map(qs[i - 1].holdings.map((x) => [x.cusip, x]));
      for (const h of qs[i].holdings) {
        delete h.split;
        const p = prev.get(h.cusip);
        if (!p || !suspicious(p, h)) continue;
        const key = `${h.cusip}|${qs[i].period}`;
        let k = cache[key];
        if (k == null && h.ticker) {
          k = confirmSplit(await getStock(h.ticker), qs[i - 1].period, qs[i].period, p, h);
          if (k != null) cache[key] = k;
        }
        stat.checked++;
        if (k == null) { stat.unknown++; continue; }
        h.split = k;
        if (k === 1) stat.confirmedNone++; else stat.split++;
      }
    }
  }
  return stat;
}
