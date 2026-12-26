// 사업보고서 원문(DART document.xml)의 재무제표 주석에서 감가상각비와 이자비용을 찾는다 (2026-12-26 데이빗 결정).
// 많은 회사가 재무제표 본표에는 '조정' · '금융비용' 합계만 적고 내역은 주석에만 적어서, 본표만 주는 DART 재무 API 로는 원칙 3 을 계산할 수 없다.
// 읽는 곳: '비용의 성격별 분류' 표, 현금흐름표 주석의 조정 내역, '금융수익 · 금융비용' 표.
// 확실한 것만 돌려준다: 당기 · 연결(연결이 없는 회사는 별도) 금액만 쓰고, 못 찾으면 null 이다 (추정하지 않는다).
// 서로 다른 두 표의 숫자를 맞춰 보고, 10% 넘게 다르면 다른 쪽 숫자를 depAlt · intAlt 로 함께 돌려준다.
// 판정(buffett-rules.mjs gate4)은 두 숫자로 결과가 갈리면 '자동으로 확인 못 함' 으로 둔다.
// 2026-12-26 시리즈 69개 회사의 2025년 사업보고서로 확인: 두 표에서 모두 읽은 회사는 대부분 숫자가 일치했다.

const text = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;|\u00a0/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const UNIT = { 원: 1, 천원: 1e3, 백만원: 1e6, 억원: 1e8 };
// "1,234" · "(1,234)" · "△1,234" → 크기만 (비용은 회사마다 부호가 다르다). 숫자가 아니면 null
const amount = (s) => { const t = s.replace(/[\s,()△▲\-−]/g, ""); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null; };
const attr = (a, k) => (a.match(new RegExp(`\\b${k}="([^"]*)"`, "i")) || [])[1] || "";

function rowsOf(table) {
  return [...table.matchAll(/<TR\b[^>]*>([\s\S]*?)(?=<TR\b|<\/TABLE>|$)/gi)].map((r) =>
    [...r[1].matchAll(/<(?:TD|TE|TH|TU)\b([^>]*)>([\s\S]*?)(?=<(?:TD|TE|TH|TU)\b|<\/(?:TD|TE|TH|TU|TR)>|$)/gi)].map((c) => ({ code: attr(c[1], "ACODE"), ctx: attr(c[1], "ACONTEXT"), t: text(c[2]) })));
}

// 두 표의 후보에서 10% 안으로 맞는 짝을 고른다. 짝이 없으면 앞 표의 값을 쓰고 다른 표의 값을 alt 로 남긴다
function pick(a, b) {
  for (const x of a) for (const y of b) if (Math.abs(x / y - 1) <= 0.1) return { v: x, alt: null, both: true };
  return { v: a[0] ?? b[0] ?? null, alt: a.length && b.length ? b[0] : null, both: false };
}

// 줄 이름 → 어떤 상각비인지
function depKind(label) {
  const l = label.replace(/\s/g, "");
  if (!/상각/.test(l) || /누계|대손|손상각|할인|할증|사채|이연|환입|판관비|판매비|관리비|대출|계약|재고|보조금|선급|퇴직|비율|방법|내용연수/.test(l)) return null;
  if (/감가상각.*(무형|상각비$)/.test(l) && /무형|및상각|와상각|,상각|·상각/.test(l)) return "all";
  if (/무형/.test(l)) return "intan";
  if (/사용권/.test(l) && !/유형/.test(l)) return "rou";
  if (/투자부동산/.test(l) && !/유형/.test(l)) return "inv";
  if (/감가상각/.test(l)) return "ppe";
  return /^(기타)?상각비(에대한조정)?$/.test(l) ? "all" : null;
}
const isInterest = (label) => /^(금융비용|금융원가)?이자비용(\(금융원가\)|\(금융비용\)|의?조정|에대한조정|합계)?$/.test(label.replace(/\s/g, ""));

// 어떤 표인지: 글에서 가장 뒤에(표에 가장 가깝게) 나온 말로 정한다
const KINDS = [["nature", /성격별/g], ["cf", /현금\s*흐름|창출된\s*현금|영업활동/g], ["fin", /금융\s*(?:수익|비용|원가|손익)|순금융/g]];
function kindOf(t) {
  let best = null, at = -1;
  for (const [k, re] of KINDS) { const i = [...t.matchAll(re)].at(-1)?.index ?? -1; if (i > at) { at = i; best = k; } }
  return best;
}

// xml: 보고서 원문 · year: 사업연도 · cons: 연결 재무제표를 쓰는 회사인지
// 반환: { debt, dep, depAlt, intExp, intAlt } (원, 못 찾으면 null) · both 는 두 표에서 맞춰 본 값인지 (로그용)
export function notesOf(xml, year, cons = true) {
  const s = String(xml || "");
  const marks = [...s.matchAll(/<TITLE\b[^>]*>([\s\S]*?)<\/TITLE>/gi)].map((m) => ({ at: m.index, t: text(m[1]) }));
  // 주석 구역: 연결은 '연결재무제표 주석' 부터 다음 큰 제목('재무제표')까지, 별도는 '재무제표 주석' 부터
  const big = marks.filter((m) => /^\d+\.\s*(연결)?\s*재무제표(\s*주석)?$/.test(m.t));
  const zi = big.findIndex((m) => (cons ? /연결\s*재무제표\s*주석/ : /^\d+\.\s*재무제표\s*주석/).test(m.t));
  const from = zi < 0 ? Infinity : big[zi].at, to = zi < 0 ? -1 : big[zi + 1]?.at ?? marks.find((m) => m.at > from && /^\d+\.\s*(배당|증권|기타\s*재무)/.test(m.t))?.at ?? s.length;
  const member = cons ? "ConsolidatedMember" : "SeparateMember";
  // 칸의 꼬리표(ACONTEXT)가 '올해 · 연결(또는 별도) · 회사 전체 금액' 인지. 부문별 · 종류별로 쪼갠 칸은 꼬리표가 더 붙는다
  const isYear = (ctx, de) => new RegExp(`^CFY${year}${de}FY_ifrs-full_ConsolidatedAndSeparateFinancialStatementsAxis_ifrs-full_${member}(_ifrs-full_CarryingAmountAccumulatedDepreciationAmortisationAndImpairmentAndGrossCarryingAmountAxis_dart_ReportedAmountMember)?$`).test(ctx);
  const found = { nature: [], cf: [], fin: [] };
  let mi = -1;
  for (const m of s.matchAll(/<TABLE\b[\s\S]*?<\/TABLE>/gi)) {
    while (mi + 1 < marks.length && marks[mi + 1].at < m.index) mi++;
    if (!/상각|이자비용/.test(m[0])) continue;
    const zone = m.index > from && m.index < to;
    const tagged = m[0].includes(`CFY${year}dFY`);
    if (!tagged && !zone) continue;
    const pre = text(s.slice(Math.max(mi >= 0 ? marks[mi].at : 0, m.index - 2500), m.index).replace(/^[^<]*>/, "")).slice(-260);
    const rows = rowsOf(m[0]);
    const kind = kindOf(marks[mi]?.t || "") || kindOf(pre); // 절 제목이 먼저, 제목이 없으면 표 바로 앞 글에서 가장 가까운 말
    if (!kind) continue;
    const unitIn = [...`${pre} ${text(m[0].slice(0, 3000))}`.matchAll(/단위\s*[:：]?\s*(백만원|천원|억원|원)/g)];
    const unit = UNIT[(tagged ? [...pre.matchAll(/단위\s*[:：]?\s*(백만원|천원|억원|원)/g)].at(-1) : unitIn.at(-1))?.[1]];
    if (!unit) continue;
    if (!tagged && (pre.match(/당\s*기|전\s*기/g) || []).at(-1)?.replace(/\s/g, "") === "전기" && !/당\s*기/.test(pre.slice(-60))) continue; // 전기만 담은 표
    const items = [];
    for (const row of rows) {
      const li = row.findIndex((c) => c.t && (depKind(c.t) || isInterest(c.t)));
      if (li < 0) continue;
      const cells = row.slice(li + 1);
      const v = tagged
        ? cells.find((c) => isYear(c.ctx, "d") && amount(c.t) != null)
        : cells.find((c) => amount(c.t) != null);
      if (v) items.push({ k: depKind(row[li].t) || "int", label: row[li].t, won: amount(v.t) * unit });
    }
    if (items.length) found[kind].push({ at: m.index, items });
  }
  // 한 표 안에서: '감가상각비와 무형자산상각비' 처럼 묶인 줄이 있으면 그것에 따로 적힌 사용권자산을 더하고, 없으면 유형 + 사용권 + 투자부동산 + 무형
  const depOf = (tb) => {
    const by = {};
    for (const i of tb.items) if (i.k !== "int" && by[i.k] === undefined) by[i.k] = i.won;
    if (by.all > 0) return by.all + (by.rou || 0);
    return by.ppe > 0 ? by.ppe + (by.rou || 0) + (by.inv || 0) + (by.intan || 0) : null;
  };
  // 차입금: 재무상태표에 '금융부채' 로만 묶어 적은 회사(한국전력 · 셀트리온 등)용. '차입금' · '금융부채' 주석에서 종류별 금액이 처음 모두 나오는 당기 표를 더한다
  let debt = null;
  const KINDS_DEBT = [/^단기차입금$/, /^유동성(대체)?장기차입금$/, /^유동성(대체)?사채$/, /^장기차입금(\(사채포함\))?$/, /^사채$/];
  mi = -1;
  for (const m of s.matchAll(/<TABLE\b[\s\S]*?<\/TABLE>/gi)) {
    while (mi + 1 < marks.length && marks[mi + 1].at < m.index) mi++;
    if (!/차입금|사채|금융부채/.test(marks[mi]?.t || "") || !m[0].includes(`CFY${year}`)) continue;
    const pre = text(s.slice(Math.max(marks[mi].at, m.index - 2500), m.index).replace(/^[^<]*>/, "")).slice(-260);
    const unit = UNIT[[...pre.matchAll(/단위\s*[:：]?\s*(백만원|천원|억원|원)/g)].at(-1)?.[1]];
    if (!unit) continue;
    const by = {};
    for (const row of rowsOf(m[0])) for (let k = 0; k < KINDS_DEBT.length; k++) {
      const li = row.findIndex((c) => KINDS_DEBT[k].test(c.t.replace(/\s/g, "").replace(/,?(총액|명목금액)$/, "")));
      const v = li < 0 || by[k] !== undefined ? null : row.slice(li + 1).find((c) => isYear(c.ctx, "[de]") && amount(c.t) != null);
      if (v) by[k] = amount(v.t) * unit;
    }
    if (Object.keys(by).length >= 2) { debt = Object.values(by).reduce((x, y) => x + y, 0); break; }
  }
  const intOf = (tb) => tb.items.find((i) => i.k === "int")?.won ?? null;
  const vals = (list, f) => list.map(f).filter((v) => v > 0);
  const dep = pick(vals(found.nature, depOf), vals(found.cf, depOf)), int = pick(vals(found.fin, intOf), vals(found.cf, intOf));
  return { debt, dep: dep.v, depAlt: dep.alt, intExp: int.v, intAlt: int.alt, both: { dep: dep.both, int: int.both }, found };
}
