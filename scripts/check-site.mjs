#!/usr/bin/env node
// 모픽 사이트(mopickapp.com) 접속·인증서 점검 (2026-12-13).
// 12/13 오전 휴대폰 크롬에서 '연결이 비공개로 설정되어 있지 않습니다'(인증서 오류)가 떠서 만들었다.
// GitHub Pages 맞춤 도메인은 Let's Encrypt 인증서를 GitHub 가 자동으로 발급·갱신하는데,
// DNS 레코드가 바뀌거나 Pages 설정에서 도메인이 빠졌다 다시 들어가면 새 인증서가 나올 때까지 이 오류가 난다.
//
// 확인하는 것:
//   1) DNS: 각 주소의 A·AAAA·CNAME 이 GitHub Pages 주소인지 (다른 주소가 섞이면 그쪽으로 붙은 사람만 오류가 난다)
//   2) 인증서: 각 IP 로 직접 TLS 연결해 브라우저처럼 검증되는지, 이 도메인 이름이 들어 있는지, 만료까지 며칠 남았는지
//   3) 첫 화면: https 로 200 이 오는지
// 문제가 있으면 관리자 계정의 알림 켠 기기로 웹 푸시를 보내고 실패로 끝난다(GitHub 실패 메일도 감).
// 환경변수는 check-movers.mjs 와 같다: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SERVICE_ROLE (없으면 푸시만 건너뜀)
//   SITE_HOSTS 점검할 주소(쉼표 구분, 기본 mopickapp.com,www.mopickapp.com). CHECK_FORCE_ALERT=1 이면 정상이어도 시험 알림.

import dns from "node:dns/promises";
import tls from "node:tls";

const HOSTS = (process.env.SITE_HOSTS || "mopickapp.com,www.mopickapp.com").split(",").map((s) => s.trim()).filter(Boolean);
const MAIN = HOSTS[0];
const FORCE_ALERT = process.env.CHECK_FORCE_ALERT === "1" || process.env.CHECK_FORCE_ALERT === "true";
// GitHub Pages 공식 주소 (docs.github.com: Managing a custom domain for your GitHub Pages site)
const PAGES_V4 = new Set(["185.199.108.153", "185.199.109.153", "185.199.110.153", "185.199.111.153"]);
const PAGES_V6 = new Set(["2606:50c0:8000::153", "2606:50c0:8001::153", "2606:50c0:8002::153", "2606:50c0:8003::153"]);
// GitHub 는 만료 30일 전쯤 갱신한다. 14일 안쪽까지 남아 있으면 갱신이 막힌 것
const EXPIRY_WARN_DAYS = 14;

const problems = [];
const warn = (s) => { problems.push(s); console.log(`[site] ✗ ${s}`); };
const ok = (s) => console.log(`[site] ✓ ${s}`);
const tryDns = async (fn, host) => { try { return await fn(host); } catch { return []; } };

function tlsProbe(ip, host) {
  return new Promise((resolve) => {
    const sock = tls.connect({ host: ip, port: 443, servername: host, rejectUnauthorized: false, timeout: 15000 }, () => {
      const c = sock.getPeerCertificate();
      const err = sock.authorizationError ? String(sock.authorizationError) : null;
      const nameErr = c && Object.keys(c).length ? tls.checkServerIdentity(host, c) : new Error("인증서 없음");
      sock.end();
      resolve({ authorized: sock.authorized && !nameErr, err: err || (nameErr ? nameErr.message : null), subject: c?.subject?.CN, issuer: c?.issuer?.O || c?.issuer?.CN, validTo: c?.valid_to ? new Date(c.valid_to) : null, san: c?.subjectaltname });
    });
    sock.on("timeout", () => { sock.destroy(); resolve({ authorized: false, err: "연결 시간 초과" }); });
    sock.on("error", (e) => resolve({ authorized: false, err: e.message }));
  });
}

async function checkHost(host) {
  const [v4, v6, cname] = await Promise.all([tryDns(dns.resolve4, host), tryDns(dns.resolve6, host), tryDns(dns.resolveCname, host)]);
  console.log(`[site] ${host}: A ${v4.join(", ") || "-"} · AAAA ${v6.join(", ") || "-"} · CNAME ${cname.join(", ") || "-"}`);
  if (!v4.length && !v6.length) { warn(`${host} DNS 주소가 없습니다`); return; }
  const foreign = [...v4.filter((ip) => !PAGES_V4.has(ip)), ...v6.filter((ip) => !PAGES_V6.has(ip))];
  if (foreign.length) warn(`${host} DNS 에 GitHub Pages 가 아닌 주소가 섞여 있습니다: ${foreign.join(", ")}`);
  else ok(`${host} DNS 는 모두 GitHub Pages 주소`);
  // 사용자마다 다른 IP 로 붙으므로 IP 하나하나 확인한다 (IPv6 는 러너에서 안 될 수 있어 IPv4 만)
  for (const ip of v4) {
    const r = await tlsProbe(ip, host);
    const days = r.validTo ? Math.floor((r.validTo - Date.now()) / 86400e3) : null;
    const info = `${host} @ ${ip}: 발급 ${r.issuer || "?"} · CN ${r.subject || "?"} · 만료 ${r.validTo ? r.validTo.toISOString().slice(0, 10) : "?"}${days != null ? ` (${days}일 남음)` : ""}`;
    if (!r.authorized) warn(`${info} · 인증서 오류: ${r.err}`);
    else if (days != null && days < EXPIRY_WARN_DAYS) warn(`${info} · 만료가 가까운데 갱신되지 않았습니다`);
    else ok(info);
  }
}

async function checkPage() {
  try {
    const res = await fetch(`https://${MAIN}/?t=${Date.now()}`, { redirect: "follow", signal: AbortSignal.timeout(30000) });
    if (!res.ok) warn(`https://${MAIN}/ 응답 ${res.status}`);
    else ok(`https://${MAIN}/ 응답 ${res.status}`);
  } catch (err) { warn(`https://${MAIN}/ 접속 실패: ${err.cause?.code || err.cause?.message || err.message}`); }
}

async function supabase(pathPart) {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${pathPart}`, {
    headers: { apikey: process.env.SUPABASE_SERVICE_ROLE, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE}` },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  return res.json();
}
// 관리자 계정의 알림 켠 기기로만 보낸다 (check-movers.mjs 와 같은 방식)
async function pushAdmins(msg) {
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE"]) {
    if (!process.env[k]) { console.log(`[site] ${k} 미설정 → 푸시 생략 (GitHub 실패 메일로만 알림)`); return; }
  }
  const wpMod = await import("web-push");
  const webpush = wpMod.default || wpMod;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const admins = await supabase("profiles?select=id&is_admin=eq.true");
  if (!admins.length) return;
  const subs = await supabase(`push_subscriptions?select=endpoint,p256dh,auth&user_id=in.(${admins.map((a) => a.id).join(",")})`);
  let sent = 0;
  for (const s of subs) {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 6 * 3600 }); sent++; }
    catch (err) { console.warn(`[site] 푸시 실패 (${err.statusCode || err.message})`); }
  }
  console.log(`[site] 관리자 기기 ${subs.length}개 중 ${sent}개로 발송`);
}

async function main() {
  for (const h of HOSTS) await checkHost(h);
  await checkPage();
  if (!problems.length && !FORCE_ALERT) { console.log("[site] 정상"); return; }
  const msg = {
    title: problems.length ? "모픽 사이트 접속·인증서 문제" : "모픽 사이트 점검 알림 (시험)",
    body: (problems.length ? problems.slice(0, 4) : ["시험 알림입니다. mopickapp.com 접속과 인증서는 정상입니다."]).join("\n"),
    tag: "mopick-site-check",
    url: `https://github.com/${process.env.GITHUB_REPOSITORY || "geniusbyun-kaka/app"}/actions/workflows/site-check.yml`,
  };
  await pushAdmins(msg).catch((err) => console.warn(`[site] 푸시 단계 실패: ${err.message}`));
  if (problems.length) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
