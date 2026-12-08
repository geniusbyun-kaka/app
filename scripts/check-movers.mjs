#!/usr/bin/env node
// 매일 주요 종목 뉴스 발행 확인 (2026-12-08).
// 화~토 아침, movers 브랜치의 daily-movers.json 이 직전 뉴욕 거래일 정리인지 확인한다.
// 아니면 (1) 관리자(profiles.is_admin) 계정의 알림 켠 기기로 웹 푸시를 보내고 (2) 실패로 끝나 GitHub 실패 메일도 가게 한다.
//
// 직전 거래일은 야후 S&P 500(^GSPC) 일봉의 마지막 날로 정한다 (휴장일 자동 반영). 야후가 안 되면 직전 평일로 대신한다.
// 필요 환경변수: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SERVICE_ROLE (없으면 푸시만 건너뜀)
//   GITHUB_TOKEN (마지막 발행 작업 상태를 알림에 적을 때). 테스트: CHECK_FORCE_ALERT=1 이면 정상이어도 알림을 보낸다.

import { yahooChart } from "./yahoo.mjs";

const REPO = process.env.GITHUB_REPOSITORY || "geniusbyun-kaka/app";
const RAW = process.env.RAW_BASE || `https://raw.githubusercontent.com/${REPO}`;
const FORCE_ALERT = process.env.CHECK_FORCE_ALERT === "1" || process.env.CHECK_FORCE_ALERT === "true";

const nyDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const nyMinutes = (ms) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  return Number(p.find((x) => x.type === "hour").value) * 60 + Number(p.find((x) => x.type === "minute").value);
};
const WD = "일월화수목금토";
const label = (iso) => { const d = new Date(iso + "T12:00:00Z"); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${WD[d.getUTCDay()]})`; };

// 직전에 장이 끝난 뉴욕 거래일. 장중(16:30 ET 전)에 돌면 오늘은 아직 끝나지 않은 날로 본다
async function expectedTradeDate(now = Date.now()) {
  const today = nyDate(now), closed = nyMinutes(now) >= 16 * 60 + 30;
  try {
    const { rows } = await yahooChart("^GSPC", { range: "10d", interval: "1d" });
    const days = [...new Set(rows.map((r) => nyDate(r.t * 1000)))].filter((d) => d < today || (d === today && closed)).sort();
    if (days.length) return { date: days.at(-1), via: "야후 S&P 500 일봉" };
  } catch (err) { console.warn(`[check] 야후 조회 실패, 직전 평일로 대신: ${err.message}`); }
  let t = closed ? now : now - 86400e3;
  for (;;) { const d = new Date(nyDate(t) + "T12:00:00Z").getUTCDay(); if (d !== 0 && d !== 6) break; t -= 86400e3; }
  return { date: nyDate(t), via: "직전 평일 (휴장일이면 오탐일 수 있음)" };
}

async function lastMoversRun() {
  if (!process.env.GITHUB_TOKEN) return "";
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/daily-movers.yml/runs?per_page=1`, { headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" } });
    const run = (await r.json()).workflow_runs?.[0];
    if (!run) return "발행 작업 실행 기록 없음";
    const k = new Date(new Date(run.created_at).getTime() + 9 * 3600e3);
    const when = `${k.getUTCMonth() + 1}/${k.getUTCDate()} ${String(k.getUTCHours()).padStart(2, "0")}:${String(k.getUTCMinutes()).padStart(2, "0")}`;
    const st = run.status !== "completed" ? "진행 중" : run.conclusion === "success" ? "성공" : `실패(${run.conclusion})`;
    return `마지막 발행 작업 ${when} KST ${st}`;
  } catch { return ""; }
}

async function supabase(pathPart) {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${pathPart}`, {
    headers: { apikey: process.env.SUPABASE_SERVICE_ROLE, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}` },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  return res.json();
}

// 관리자 계정의 알림 켠 기기로만 보낸다. 보낸 건수를 돌려준다
async function pushAdmins(msg) {
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE"]) {
    if (!process.env[k]) { console.log(`[check] ${k} 미설정 → 푸시 생략 (GitHub 실패 메일로만 알림)`); return 0; }
  }
  const wpMod = await import("web-push");
  const webpush = wpMod.default || wpMod;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const admins = await supabase("profiles?select=id&is_admin=eq.true");
  if (!admins.length) { console.log("[check] 관리자 계정이 없어 푸시 생략"); return 0; }
  const subs = await supabase(`push_subscriptions?select=endpoint,p256dh,auth&user_id=in.(${admins.map((a) => a.id).join(",")})`);
  let sent = 0;
  for (const s of subs) {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 6 * 3600 }); sent++; }
    catch (err) { console.warn(`[check] 푸시 실패 (${err.statusCode || err.message})`); }
  }
  console.log(`[check] 관리자 ${admins.length}명, 기기 ${subs.length}개 중 ${sent}개로 발송`);
  return sent;
}

async function main() {
  const exp = await expectedTradeDate();
  let cur = null;
  try {
    const r = await fetch(`${RAW}/movers/daily-movers.json?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(30000) });
    if (r.ok) cur = await r.json();
  } catch (err) { console.warn(`[check] 발행 파일 읽기 실패: ${err.message}`); }
  const have = cur?.items?.length ? cur.tradeDate : null;
  console.log(`[check] 기대 거래일 ${exp.date} (${exp.via}) · 발행된 거래일 ${have || "없음"}`);
  const ok = have && have >= exp.date;
  if (ok && !FORCE_ALERT) { console.log("[check] 정상 발행 확인"); return; }

  const run = await lastMoversRun();
  const msg = {
    title: ok ? "모픽 발행 확인 알림 (시험)" : "모픽 매일 주요 종목 뉴스 미발행",
    body: (ok
      ? [`시험 알림입니다. 오늘 정리는 정상 발행됐습니다 (${label(have)} 뉴욕 종가).`]
      : [`${label(exp.date)} 뉴욕 종가 정리가 아직 없습니다.`, `지금 앱에 보이는 것: ${have ? `${label(have)} 종가` : "없음"}`, run]).filter(Boolean).join("\n"),
    tag: "mopick-movers-check",
    url: `https://github.com/${REPO}/actions/workflows/daily-movers.yml`,
  };
  console.log(`[check] ${msg.title}\n${msg.body}`);
  await pushAdmins(msg);
  if (!ok) process.exit(1); // GitHub 실패 메일도 가게 실패로 끝낸다
}

main().catch((err) => { console.error(err); process.exit(1); });
