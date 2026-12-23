// 레전드 매수·매도 알림의 회원별 대상 종목과 문구 (send-push-alerts.mjs 가 쓴다).
// 대상 = 관심 종목(☆) + 나의 포트폴리오에 수량을 적어 둔 보유 종목 (2026-12-23 데이빗 결정).
// 관심 레전드가 아니어도, 모픽이 추적하는 레전드 전부의 매매를 알린다.

// favorites: profiles.favorites · alias: 같은 회사의 다른 클래스를 한 티커로 (GOOG → GOOGL)
// 반환: { watch: Set(관심 + 보유), held: Set(보유) }
export function alertTickers(favorites, alias = (t) => t) {
  const norm = (t) => { const s = String(t || "").trim().toUpperCase(); return /\.(KS|KQ)$/.test(s) ? s : alias(s.replace(/\./g, "-")); };
  const arr = (a) => (Array.isArray(a) ? a : []);
  const pf = favorites?.myPf, held = new Set(arr(pf?.holdings).filter((h) => h && Number(h.sh) > 0).map((h) => norm(h.sym)));
  // 아직 앱을 다시 열지 않아 배당 대시보드 기록이 나의 포트폴리오로 합쳐지지 않은 회원 (invest/index.html 의 myPfMerge 와 같은 기준)
  if (!pf?.merged && favorites?.divi) {
    const qty = favorites.divi.qty || {}, list = favorites.divi.list;
    for (const s of Object.keys(qty)) if (Number(qty[s]?.sh) > 0 && (!Array.isArray(list) || list.includes(s))) held.add(norm(s));
  }
  held.delete("");
  const watch = new Set([...arr(favorites?.stocks).map(norm), ...held]);
  watch.delete("");
  return { watch, held };
}

// mine: 그 회원에게 보낼 소식 ({ ticker, show, side, line }). 보유 종목 소식을 먼저, 5건까지 보여준다
export function tradeAlertMessage(mine, held) {
  const isHeld = (e) => held.has(e.ticker);
  const sorted = [...mine.filter(isHeld), ...mine.filter((e) => !isHeld(e))];
  const hasBuy = mine.some((e) => e.side === "buy"), hasSell = mine.some((e) => e.side !== "buy");
  const nHeld = mine.filter(isHeld).length;
  const what = nHeld === mine.length ? "보유 종목" : nHeld ? "보유·관심 종목" : "관심 종목";
  const line = (e) => `${isHeld(e) ? "[보유] " : ""}${e.show || e.ticker} · ${e.line}`;
  return {
    title: `모픽 ${what} · 레전드 ${hasBuy && hasSell ? "매수·매도" : hasBuy ? "매수" : "매도"} 소식 ${mine.length}건`,
    body: sorted.slice(0, 5).map(line).join("\n") + (mine.length > 5 ? `\n외 ${mine.length - 5}건은 My Page 받은 알림에서` : ""),
    full: sorted.map(line).join("\n"),
    hasBuy,
  };
}
