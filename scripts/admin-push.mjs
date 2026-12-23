// 관리자(profiles.is_admin)의 기기로만 웹 푸시를 보낸다.
// 버핏 판정 시리즈에서 재무 원칙을 모두 통과한 종목(회원에게 추천처럼 보일 수 있는 종목)이 나오면
// 데이빗에게 먼저 확인을 부탁하는 용도 (2026-12-18 데이빗 결정).
// 필요 환경변수: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SERVICE_ROLE
// 하나라도 없거나 web-push 가 설치되지 않았으면 보내지 않고 false 를 돌려준다 (판정 작업은 계속된다).

async function sb(pathPart) {
  const base = process.env.SUPABASE_URL.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE;
  const r = await fetch(`${base}/rest/v1/${pathPart}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// msg: { title, body, url, tag } · 반환: 보낸 기기 수 (보낼 수 없으면 false)
export async function sendAdminPush(msg) {
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE"]) {
    if (!process.env[k]?.trim()) { console.warn(`[admin-push] ${k} 가 없어 관리자 알림을 건너뜁니다`); return false; }
  }
  let webpush;
  try { const m = await import("web-push"); webpush = m.default || m; }
  catch { console.warn("[admin-push] web-push 가 설치되지 않아 관리자 알림을 건너뜁니다"); return false; }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY.trim(), process.env.VAPID_PRIVATE_KEY.trim());
  const admins = await sb("profiles?select=id&is_admin=eq.true");
  if (!admins.length) { console.warn("[admin-push] 관리자 계정이 없습니다"); return 0; }
  const subs = await sb(`push_subscriptions?select=endpoint,p256dh,auth&user_id=in.(${admins.map((a) => a.id).join(",")})`);
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 48 * 3600 });
      sent++;
    } catch (e) { console.warn(`[admin-push] 한 기기에 보내지 못했습니다 (${e.statusCode || e.message})`); }
  }
  console.log(`[admin-push] 관리자 기기 ${sent}/${subs.length}대에 보냄: ${msg.title}`);
  return sent;
}
