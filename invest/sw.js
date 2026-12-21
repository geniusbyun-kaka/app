// 모픽 서비스 워커: 푸시 알림 수신 전용 (오프라인 캐시는 하지 않는다 — 데이터가 늘 최신이어야 해서).
// push-alerts 워크플로가 보낸 메시지를 받아 시스템 알림으로 띄우고, 누르면 앱을 열고, 알림에 적힌 화면(라운지 ?go=prices · ?go=alerts, My Page ?go=my,
// 관리자 속보 알림의 상세 ?go=news&id=…)으로 간다.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data ? e.data.text() : "" }; }
  const title = data.title || "모픽 알림";
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "icon-192.png",
    badge: "icon-192.png",
    tag: data.tag || "mopick-strong-buy", // 같은 태그면 알림이 쌓이지 않고 교체된다
    data: { url: data.url || "./" },
  }));
});

// 누른 알림의 목적지를 잠깐 적어 둔다 (2026-12-22). 앱을 앞으로 꺼내는 순간 앱도 '한 시간 넘게 백그라운드' 새로고침을 하는데,
// 그 새로고침이 아래 navigate 를 취소하면 알림 화면 대신 마지막에 보던 탭(예: 뉴스)이 떴다. 앱이 이 메모를 읽어 이어서 간다 (takePushRoute).
async function savePushRoute(go, id) {
  try { await (await caches.open("mopick-push")).put("pending", new Response(JSON.stringify({ go, id, at: Date.now() }))); } catch {}
}

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "./", self.registration.scope);
  const go = url.searchParams.get("go"); // prices · alerts (앱이 라운지의 그 화면을 연다)
  e.waitUntil((async () => {
    if (go) await savePushRoute(go, url.searchParams.get("id")); // 앱을 앞으로 꺼내기 전에 먼저 적는다
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = list.find((c) => c.url.startsWith(self.registration.scope));
    if (!open) return self.clients.openWindow(url.href);
    try { await open.focus(); } catch {}
    if (!go) return;
    // 열려 있던 앱은 새 주소로 다시 불러온다: 며칠 켜 둔 앱이라도 최신 종가로 보이고, 부팅 코드가 ?go 를 처리한다
    try { await open.navigate(url.href); } catch { open.postMessage({ type: "mopick-go", go, id: url.searchParams.get("id") }); }
  })());
});
