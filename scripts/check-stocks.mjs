#!/usr/bin/env node
// 종목 스냅샷 갱신 문제를 관리자에게만 알린다 (2026-12-15).
// 예전에는 종목 탭 상태줄에 'N개 갱신 실패' 가 모두에게 보였다. 데이빗 요청으로 화면에서는 빼고,
// stocks-data 워크플로가 스냅샷을 만든 직후 이 스크립트로 관리자(profiles.is_admin) 계정의 알림 켠 기기에만 웹 푸시를 보낸다.
// 목록은 My Page 의 '데이터 업데이트 시각' 카드(관리자 전용)에서도 볼 수 있다.
//
// 알리는 것 (fetch-stocks.mjs 가 index.json 에 남긴 값):
//   newFailed 이번에 처음 시세를 못 받아 직전 데이터를 그대로 둔 종목 (일시 오류일 수 있음. 계속되면 ended 로 넘어간다).
//             같은 종목은 한 번만 알린다 (2026-12-26: 인수된 MKTX 가 실행할 때마다 다시 울리던 문제)
//   newEnded  이번에 새로 '거래 종료'(마지막 거래일이 열흘 넘게 지남: 인수합병·상장폐지)로 분류된 종목. 같은 종목은 한 번만 알린다
// 둘 다 없으면 아무것도 보내지 않는다. 푸시가 실패해도 스냅샷 발행은 막지 않는다 (워크플로에서 continue-on-error).
//
// 사용법: node scripts/check-stocks.mjs <index.json 경로>
// 필요 환경변수: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SERVICE_ROLE (없으면 푸시만 건너뜀)

import { readFile } from "node:fs/promises";

const FILE = process.argv[2] || "out/index.json";

async function supabase(pathPart) {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${pathPart}`, {
    headers: { apikey: process.env.SUPABASE_SERVICE_ROLE, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}` },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  return res.json();
}
// 관리자 계정의 알림 켠 기기로만 보낸다 (check-site.mjs · check-movers.mjs 와 같은 방식)
async function pushAdmins(msg) {
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE"]) {
    if (!process.env[k]) { console.log(`[stocks-check] ${k} 미설정 → 푸시 생략`); return; }
  }
  const wpMod = await import("web-push");
  const webpush = wpMod.default || wpMod;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const admins = await supabase("profiles?select=id&is_admin=eq.true");
  if (!admins.length) return;
  const subs = await supabase(`push_subscriptions?select=endpoint,p256dh,auth&user_id=in.(${admins.map((a) => a.id).join(",")})`);
  let sent = 0;
  for (const s of subs) {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 12 * 3600 }); sent++; }
    catch (err) { console.warn(`[stocks-check] 푸시 실패 (${err.statusCode || err.message})`); }
  }
  console.log(`[stocks-check] 관리자 기기 ${subs.length}개 중 ${sent}개로 발송`);
}

const short = (a, n = 12) => `${a.slice(0, n).join(", ")}${a.length > n ? ` 외 ${a.length - n}개` : ""}`;

async function main() {
  const idx = JSON.parse(await readFile(FILE, "utf8"));
  const failed = idx.failed || [];
  const newFailed = idx.newFailed || failed;
  const newEnded = idx.newEnded || [];
  console.log(`[stocks-check] 갱신 실패 ${failed.length}개 (처음 ${newFailed.length}개) · 새로 거래 종료 ${newEnded.length}개 · 거래 종료 전체 ${(idx.ended || []).length}개`);
  if (!newFailed.length && !newEnded.length) return;
  const lines = [];
  if (newFailed.length) lines.push(`시세를 못 받음 ${newFailed.length}개 (직전 데이터 유지): ${short(newFailed)}`);
  if (newEnded.length) lines.push(`거래 종료로 분류 ${newEnded.length}개 (인수합병·상장폐지 추정): ${short(newEnded)}`);
  lines.push("관심 종목과 상관없이 앱에 있는 모든 종목을 점검한 결과입니다. 관리자에게만 갑니다.");
  await pushAdmins({
    title: newFailed.length ? `[관리자 점검] 종목 시세 ${newFailed.length}개 갱신 실패` : `[관리자 점검] 거래가 끝난 종목 ${newEnded.length}개`,
    body: lines.join("\n"),
    tag: "mopick-stocks-check",
    url: "./?go=my",
  });
}

main().catch((err) => { console.error(err); process.exit(1); });
