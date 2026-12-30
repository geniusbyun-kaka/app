#!/usr/bin/env node
// 유료 콘텐츠 서버 잠금 (2026-12-15 데이빗 결정)
// 유료 원문은 공개 저장소(브랜치·모픽 사이트)에 두지 않고 Supabase 의 paid_content 표에 올린다.
// 앱은 로그인한 회원만 읽을 수 있고, 등급 확인은 DB 가 한다 (public.can_read_plan · supabase/schema.sql).
// 공개 파일에는 무료로 보여 주는 부분만 남긴다.
//
// 키와 등급:
//   movers           plus   매일 주요 종목 뉴스 최신 회차 원문
//   movers-history   plus   지난 회차 원문 (최근 6회)
//   movers-archive   admin  거래일별 보관본 (선정 점수·기사 제목 포함, 검수용)
//   joker-picks      pro    (2026-12-18 주간 조커픽 폐지 · 더 이상 갱신하지 않음)
//   joker-verdicts   pro    버핏 판정 시리즈
//   joker-candidates admin  게이트 통과 종목 전체 (운영진 참고용)
//   joker-biz        admin  판정 시리즈 사업 모델 설명 캐시 (회원에게는 joker-verdicts 의 각 행 biz 로 간다)
//   joker-approved   pro    (2026-12-18 폐지: 운영진 판단은 판정에 넣지 않음)
//   joker-notes      pro    운영진 노트 (invest/joker-notes.json)
//   column:<id>      글마다 index.json 의 plan   칼럼의 '=== 회원 전용 ===' 아래
//   buy-est          pro    레전드 매수 단가 추정 (scripts/buy-est.mjs 가 직접 올림 · .github/workflows/buy-est.yml)
//   premarket        admin  개장 전 핵심 뉴스 시험판, 최근 10회 (scripts/fetch-premarket.mjs 가 직접 올림 · .github/workflows/premarket.yml)
//
// 사용법 (워크플로에서):
//   node scripts/paid-content.mjs movers-restore <폴더>   Supabase 원문을 폴더에 되살린다 (발행 전)
//   node scripts/paid-content.mjs movers-publish <폴더>   원문을 올리고 폴더의 공개 파일을 무료 부분만 남긴다
//   node scripts/paid-content.mjs joker-restore <폴더>
//   node scripts/paid-content.mjs joker-publish <폴더>    (체크포인트 스냅샷 폴더에 쓴다. 작업 폴더에는 쓰지 않는다)
//   node scripts/paid-content.mjs site-publish <폴더>     모픽 사이트 복사본(invest/ 복사)에서 승인 목록·노트·칼럼 회원 전용 부분을 올리고 뺀다
// 필요 환경변수: SUPABASE_URL, SUPABASE_SERVICE_ROLE
// 둘이 없으면 경고만 남기고 아무것도 바꾸지 않는다 (공개 파일도 그대로. 잠금이 풀린 예전 방식으로 동작).
// 올리기에 실패하면 공개 파일을 줄이지 않고 실패로 끝낸다 (원문이 어디에도 없게 되는 일을 막는다).

import { readFile, writeFile, readdir, rm, mkdir } from "node:fs/promises";
import path from "node:path";

const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE || "";
const ON = !!(URL_ && KEY);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = async (p, fb) => { try { return JSON.parse(await readFile(p, "utf8")); } catch { return fb; } };
const exists = async (p) => { try { await readFile(p); return true; } catch { return false; } };

async function call(method, query, body) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(`${URL_}/rest/v1/paid_content${query}`, {
        method,
        headers: {
          apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json",
          ...(method === "POST" ? { Prefer: "resolution=merge-duplicates,return=minimal" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60000),
      });
      if (res.ok) return method === "GET" ? res.json() : null;
      last = new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) { last = err; }
    await sleep(2000 * (i + 1));
  }
  throw last;
}
// 여러 행을 한 번에 올린다 (key 가 같으면 덮어쓴다)
export async function putRows(rows) {
  if (!rows.length) return;
  const now = new Date().toISOString();
  await call("POST", "", rows.map((r) => ({ key: r.key, min_plan: r.min_plan, data: r.data, updated_at: now })));
  console.log(`[paid] 올림: ${rows.map((r) => `${r.key}(${r.min_plan}, ${Math.round(JSON.stringify(r.data).length / 1024)}KB)`).join(", ")}`);
}
// 키 목록의 원문을 받는다. 없는 키는 결과에 없다. 통신 실패는 예외 (복원 실패를 빈 값으로 착각하면 보관본이 지워진다)
export async function getRows(keys) {
  const list = keys.map((k) => `"${k}"`).join(",");
  const rows = await call("GET", `?select=key,data&key=in.(${encodeURIComponent(list)})`);
  return Object.fromEntries((rows || []).map((r) => [r.key, r.data]));
}
// 같은 접두어로 시작하는 키 삭제 (칼럼 회원 전용 부분이 무료로 바뀌거나 글이 빠졌을 때)
async function deleteKeys(keys) {
  if (!keys.length) return;
  await call("DELETE", `?key=in.(${encodeURIComponent(keys.map((k) => `"${k}"`).join(","))})`);
  console.log(`[paid] 지움: ${keys.join(", ")}`);
}

// ── 매일 주요 종목 뉴스 ──
// 공개본: 무료 3종목(free)은 그대로, 나머지는 잠금 화면에 쓰는 종목명·등락만 남긴다
export function moversPublic(d) {
  if (!d?.items) return d;
  const free = new Set(d.free?.length ? d.free : d.items.slice(0, 3).map((x) => x.ticker));
  return {
    ...d,
    locked: true,
    groups: (d.groups || []).map(({ lead, ...g }) => g),
    items: d.items.map((it) => (free.has(it.ticker) ? it : { group: it.group, ticker: it.ticker, name: it.name, chg: it.chg, locked: true })),
  };
}
async function moversRestore(dir) {
  const got = await getRows(["movers", "movers-archive"]);
  const files = got["movers-archive"]?.files || {};
  if (Object.keys(files).length) {
    await mkdir(path.join(dir, "archive"), { recursive: true });
    for (const [name, doc] of Object.entries(files)) {
      if (/^\d{4}-\d{2}-\d{2}\.json$/.test(name)) await writeFile(path.join(dir, "archive", name), JSON.stringify(doc, null, 1));
    }
  }
  if (got.movers?.items?.length) await writeFile(path.join(dir, "daily-movers.json"), JSON.stringify(got.movers, null, 1));
  console.log(`[paid] movers 복원: 최신 ${got.movers?.tradeDate || "없음"} · 보관본 ${Object.keys(files).length}개`);
}
async function moversPublish(dir) {
  const latest = await readJson(path.join(dir, "daily-movers.json"), null);
  if (!latest?.items?.length) { console.log("[paid] 올릴 daily-movers.json 이 없습니다"); return; }
  const hist = await readJson(path.join(dir, "daily-movers-history.json"), null);
  if (latest.locked) {
    // 원문 복원이 안 됐고 새 회차도 없는 날: 공개본을 원문으로 덮어쓰지 않게 올리지 않고 정리만 한다
    console.log("::warning::daily-movers.json 이 이미 공개본이라 Supabase 에 올리지 않습니다 (movers-restore 결과를 확인하세요)");
    if (hist?.issues) await writeFile(path.join(dir, "daily-movers-history.json"), JSON.stringify({ ...hist, issues: hist.issues.map(moversPublic) }));
    await rm(path.join(dir, "archive"), { recursive: true, force: true });
    return;
  }
  const files = {};
  for (const f of (await readdir(path.join(dir, "archive")).catch(() => [])).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))) {
    const a = await readJson(path.join(dir, "archive", f), null);
    if (a) files[f] = a;
  }
  const rows = [{ key: "movers", min_plan: "plus", data: latest }];
  if (hist?.issues) rows.push({ key: "movers-history", min_plan: "plus", data: hist });
  if (Object.keys(files).length) rows.push({ key: "movers-archive", min_plan: "admin", data: { updated: new Date().toISOString(), files } });
  await putRows(rows);
  // 올리기가 끝난 뒤에만 공개 파일을 줄인다
  await writeFile(path.join(dir, "daily-movers.json"), JSON.stringify(moversPublic(latest), null, 1));
  if (hist?.issues) await writeFile(path.join(dir, "daily-movers-history.json"), JSON.stringify({ ...hist, issues: hist.issues.map(moversPublic) }));
  await rm(path.join(dir, "archive"), { recursive: true, force: true });
  console.log(`[paid] movers 공개본으로 정리 (무료 ${latest.free?.length || 0}종목만 원문, 보관본 폴더 삭제)`);
}

// ── 버핏 판정 시리즈 (joker 워크플로) ──
const JOKER = [["joker-verdicts.json", "joker-verdicts", "pro"], ["candidates.json", "joker-candidates", "admin"], ["joker-biz.json", "joker-biz", "admin"]];
async function jokerRestore(dir) {
  const got = await getRows(JOKER.map((x) => x[1]));
  for (const [file, key] of JOKER) {
    // 작업 폴더에 같은 파일이 있으면(브랜치에 아직 남은 예전 원문) Supabase 쪽을 우선한다
    if (got[key]) await writeFile(path.join(dir, file), JSON.stringify(got[key], null, 1));
  }
  console.log(`[paid] joker 복원: ${JOKER.filter((x) => got[x[1]]).map((x) => x[0]).join(", ") || "없음"}`);
  // 판정 시리즈의 공개 순서(published)를 잃으면 공개된 회차가 바뀐다 (CLAUDE.md 운영 원칙 1). 이전 실행 흔적(meta.json)이
  // 있는데 판정 파일이 어디에도 없으면 처음부터 다시 짜지 않고 멈춘다
  if ((await exists(path.join(dir, "meta.json"))) && !(await exists(path.join(dir, "joker-verdicts.json")))) {
    throw new Error("joker-verdicts.json 을 Supabase 에서도 브랜치에서도 찾지 못했습니다. 공개 회차 순서를 지키려고 멈춥니다");
  }
}
async function jokerPublish(dir) {
  const rows = [];
  for (const [file, key, plan] of JOKER) {
    const d = await readJson(path.join(dir, file), null);
    if (d) rows.push({ key, min_plan: plan, data: d });
  }
  await putRows(rows);
  for (const [file] of JOKER) await rm(path.join(dir, file), { force: true });
  await rm(path.join(dir, "joker-picks.json"), { force: true }); // 폐지된 주간 조커픽 파일이 남아 있어도 공개 브랜치에 올리지 않는다
  console.log("[paid] joker 브랜치 스냅샷에서 원문 파일을 뺐습니다 (DART 캐시·meta.json 만 남김)");
}

// ── 모픽 사이트 복사본 (deploy-mopick) ──
const COL_MEMBER_SPLIT = /^\s*={3,}\s*회원\s*전용\s*={3,}\s*$/m;
const PLANS = new Set(["plus", "pro", "max"]);
async function sitePublish(dir) {
  const rows = [];
  for (const [file, key] of [["joker-notes.json", "joker-notes"]]) {
    const d = await readJson(path.join(dir, file), null);
    if (d) rows.push({ key, min_plan: "pro", data: d });
  }
  const idx = await readJson(path.join(dir, "columns", "index.json"), null);
  const strip = [];
  for (const c of idx?.items || []) {
    if (!c?.id || !PLANS.has(c.plan)) continue;
    const file = path.join(dir, "columns", c.file || `${c.id}.md`);
    if (!(await exists(file))) continue;
    const text = await readFile(file, "utf8");
    const m = text.match(COL_MEMBER_SPLIT);
    if (!m) continue;
    const member = text.slice(m.index + m[0].length);
    rows.push({ key: `column:${c.id}`, min_plan: c.plan, data: { member } });
    strip.push([file, text.slice(0, m.index + m[0].length) + "\n"]);
  }
  await putRows(rows);
  // 회원 전용 부분이 무료로 바뀌었거나 글이 빠진 칼럼은 Supabase 에서도 지운다
  const keep = new Set(rows.map((r) => r.key));
  const old = await call("GET", "?select=key&key=like.column%3A*");
  await deleteKeys((old || []).map((r) => r.key).filter((k) => !keep.has(k)));
  for (const [file, text] of strip) await writeFile(file, text);
  for (const f of ["joker-approved.json", "joker-notes.json"]) await rm(path.join(dir, f), { force: true });
  console.log(`[paid] 사이트 복사본 정리: 승인 목록·노트 파일 삭제, 칼럼 회원 전용 ${strip.length}편 본문 제거`);
}

const MODES = { "movers-restore": moversRestore, "movers-publish": moversPublish, "joker-restore": jokerRestore, "joker-publish": jokerPublish, "site-publish": sitePublish };
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const [mode, dir] = process.argv.slice(2);
  if (!MODES[mode] || !dir) { console.error(`사용법: node scripts/paid-content.mjs <${Object.keys(MODES).join("|")}> <폴더>`); process.exit(2); }
  if (!ON) {
    console.log(`::warning::SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE 이 없어 유료 콘텐츠 잠금(${mode})을 건너뜁니다. 공개 파일은 원문 그대로 나갑니다.`);
    process.exit(0);
  }
  MODES[mode](dir).catch((err) => { console.error(`[paid] ${mode} 실패:`, err.message || err); process.exit(1); });
}
