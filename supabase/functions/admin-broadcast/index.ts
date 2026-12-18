// 모픽 관리자 알림 보내기 (속보 알림, 2026-12-17)
// My Page 관리자 카드 '알림 보내기' 가 부른다. 관리자 계정만 쓸 수 있고, Pro 이상 회원의 알림을 켠 기기로 웹 푸시를 보낸다.
//
// 요청 본문 (JSON)
//   mode   "count" 받을 기기 수만 센다 · "test" 관리자 본인 기기로만 보낸다 · "send" Pro 이상 전체로 보낸다
//   title  알림 제목 (60자 이내)
//   body   알림 내용 (200자 이내). 끝에 "(출처: … · 투자 권유 아님)" 을 서버가 붙인다
//   source 출처 이름 (40자 이내, 선택)
//   link   원문 주소 (https 로 시작, 선택). 회원의 '받은 알림' 에 '원문 보기' 로 보인다
//
// 받는 사람과 기록은 supabase/schema.sql 의 '관리자 알림 보내기' 블록 참고 (broadcast_targets · broadcasts · push_log kind 'news').
// 서명 비밀키: 함수 비밀값 VAPID_PRIVATE_KEY 가 있으면 그것을, 없으면 Vault 에 넣어 둔 값(vapid-sync 워크플로)을 쓴다.
// 배포: Supabase 대시보드 Edge Functions 또는 `supabase functions deploy admin-broadcast --no-verify-jwt`.
// 게이트웨이 JWT 검사(verify_jwt)는 끄고, 아래 1) 에서 로그인 토큰과 관리자 여부를 함수가 직접 확인한다
// (새 JWT 서명 키를 쓰는 프로젝트에서도 그대로 동작하게).

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = "BBnYA41yeJeuE7v-oUUqzSCYlWno4B_rMg3Wq8b-XBgERq-vLmO47UHSmBCDKec7ziJTJjvhhuoal0se_OHut1c";
const DEFAULT_SUBJECT = "mailto:mopick.support@gmail.com";
const DUP_HOURS = 24;
const LIMITS = { title: 60, body: 200, source: 40, link: 500 };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

// 앱의 미리보기와 같은 규칙 (invest/index.html 의 bcBody)
export function finalBody(body: string, source: string) {
  return `${body} (${source ? `출처: ${source} · ` : ""}투자 권유 아님)`;
}

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 1) 관리자 확인
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: who } = await db.auth.getUser(token);
    const me = who?.user;
    if (!me) return json({ error: "not_logged_in" }, 401);
    const { data: prof } = await db.from("profiles").select("is_admin").eq("id", me.id).maybeSingle();
    if (!prof?.is_admin) return json({ error: "not_admin" }, 403);

    // 2) 입력 확인
    const inp = await req.json().catch(() => ({}));
    const mode = ["count", "test", "send"].includes(inp.mode) ? inp.mode : "count";
    const title = clean(inp.title), body = clean(inp.body), source = clean(inp.source), link = clean(inp.link);

    // 3) 받는 기기
    const { data: all, error: tErr } = await db.rpc("broadcast_targets", { need: "pro" });
    if (tErr) return json({ error: "targets", detail: tErr.message }, 500);
    const targets = mode === "test" ? (all || []).filter((s: { user_id: string }) => s.user_id === me.id) : all || [];
    const users = new Set(targets.map((s: { user_id: string }) => s.user_id)).size;

    const { data: recent } = await db.from("broadcasts").select("title,created_at,test,users,devices,sent,failed")
      .order("created_at", { ascending: false }).limit(5);
    if (mode === "count") return json({ ok: true, mode, devices: targets.length, users, recent: recent || [] });

    if (!title || !body) return json({ error: "empty" }, 400);
    if (title.length > LIMITS.title || body.length > LIMITS.body || source.length > LIMITS.source || link.length > LIMITS.link)
      return json({ error: "too_long", limits: LIMITS }, 400);
    if (link && !/^https:\/\/[^\s]+$/i.test(link)) return json({ error: "bad_link" }, 400);

    // 4) 같은 내용 24시간 중복 방지 (시험 발송은 제외)
    const hash = await sha256([title, body, source, link].join("\n"));
    if (mode === "send") {
      const since = new Date(Date.now() - DUP_HOURS * 3600e3).toISOString();
      const { data: dup } = await db.from("broadcasts").select("created_at").eq("hash", hash).eq("test", false)
        .gt("sent", 0).gte("created_at", since).limit(1); // 한 대도 못 받은 발송은 다시 보낼 수 있게
      if (dup?.length) return json({ error: "duplicate", at: dup[0].created_at }, 409);
    }
    if (!targets.length) return json({ error: "no_targets" }, 400);

    // 5) 서명 키
    let priv = Deno.env.get("VAPID_PRIVATE_KEY") || "", subject = Deno.env.get("VAPID_SUBJECT") || "";
    if (!priv) {
      const { data: v } = await db.rpc("broadcast_vapid");
      const row = Array.isArray(v) ? v[0] : v;
      priv = row?.private_key || "";
      subject = subject || row?.subject || "";
    }
    if (!priv) return json({ error: "no_vapid" }, 500);
    const vapidDetails = { subject: subject || DEFAULT_SUBJECT, publicKey: VAPID_PUBLIC_KEY, privateKey: priv };

    // 6) 기록을 먼저 만들어 id 를 얻는다: 알림을 누르면 앱이 ?go=news&id=… 로 열려 상세(get_broadcast)를 보여 준다
    const { data: rec, error: recErr } = await db.from("broadcasts").insert({
      sent_by: me.id, title, body, source: source || null, link: link || null, hash, test: mode === "test", devices: targets.length, users,
    }).select("id").single();
    if (recErr || !rec?.id) return json({ error: "record", detail: recErr?.message }, 500);

    // 7) 발송 (기기 50대씩 동시에)
    const full = finalBody(body, source);
    const payload = JSON.stringify({ title, body: full, tag: "mopick-news", url: `./?go=news&id=${rec.id}` });
    let sent = 0, failed = 0;
    const gone: string[] = [], okUsers = new Set<string>(), errors: string[] = [];
    const one = async (s: { id: string; user_id: string; endpoint: string; p256dh: string; auth: string }) => {
      try {
        const d = webpush.generateRequestDetails({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { TTL: 12 * 3600, urgency: "high", vapidDetails });
        const res = await fetch(d.endpoint, { method: d.method, headers: d.headers, body: d.body, signal: AbortSignal.timeout(15000) });
        await res.body?.cancel().catch(() => {});
        if (res.status >= 200 && res.status < 300) { sent++; okUsers.add(s.user_id); }
        else { failed++; if (res.status === 404 || res.status === 410) gone.push(s.id); else if (errors.length < 3) errors.push(String(res.status)); }
      } catch (e) {
        failed++; if (errors.length < 3) errors.push(String((e as Error)?.message || e).slice(0, 80));
      }
    };
    for (let i = 0; i < targets.length; i += 50) await Promise.all(targets.slice(i, i + 50).map(one));

    // 8) 정리와 기록 (push_log.refs 에 broadcasts.id: 받은 회원만 상세를 열 수 있게)
    if (gone.length) await db.from("push_subscriptions").delete().in("id", gone);
    if (mode === "send" && okUsers.size) {
      await db.from("push_log").insert([...okUsers].map((uid) => ({ user_id: uid, kind: "news", title, body: full, url: link || null, refs: [rec.id] })));
    }
    await db.from("broadcasts").update({ sent, failed, removed: gone.length }).eq("id", rec.id);
    return json({ ok: true, mode, id: rec.id, devices: targets.length, users, sent, failed, removed: gone.length, errors });
  } catch (e) {
    return json({ error: "server", detail: String((e as Error)?.message || e).slice(0, 200) }, 500);
  }
});
