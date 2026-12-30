-- 버픽 회원 정보 테이블
-- Supabase 대시보드 → SQL Editor 에 전체를 붙여넣고 Run 하세요. 여러 번 실행해도 안전합니다.
--
-- 회원은 자기 정보만 읽을 수 있고, 바꿀 수 있는 건 닉네임(display_name)과 마지막 접속 시각뿐입니다.
-- 구독 등급(plan)과 관리자 여부(is_admin)는 대시보드(Table Editor)에서 관리자만 바꿀 수 있습니다.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  display_name text,
  plan text not null default 'free' check (plan in ('free', 'pro', 'max')),
  is_admin boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

alter table public.profiles enable row level security;

drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- 열 단위 권한: 로그인한 회원도 plan, is_admin 은 못 바꿈
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, last_seen_at) on public.profiles to authenticated;
-- 2025-10-30 이후 새로 만드는 테이블은 명시적 grant 가 없으면 Data API 가 접근 못 함
grant select, insert, update, delete on public.profiles to service_role;

-- 가입하면 profiles 에 한 줄 자동 생성
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 이 SQL 을 실행하기 전에 이미 가입한 회원이 있으면 채워 넣기
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do nothing;

-- 나를 관리자로 지정하려면: 먼저 앱에서 한 번 로그인한 뒤, 이메일을 바꿔서 아래 한 줄만 실행
-- update public.profiles set is_admin = true, plan = 'max' where email = '내이메일@example.com';

-- ── 마이 페이지: 관심 종목·관심 대가 (기기 간 동기화) ──────────────────────
-- My Page 의 별표(관심 종목 티커·관심 대가)를 계정에 저장해 PC·모바일 어디서 로그인해도
-- 같은 목록이 보입니다. 이 두 줄만 따로 실행해도 되고, 파일 전체를 다시 실행해도 안전합니다.
alter table public.profiles add column if not exists favorites jsonb;
grant update (favorites) on public.profiles to authenticated;

-- ── 강력 추천 매일 푸시 알림 구독 ──────────────────────────────────
-- 브라우저(기기)별 웹 푸시 구독 정보. 앱의 "매수 가격 따라가기 → 강력 추천 매일 알림"에서
-- 알림을 켜면 한 줄 생기고, push-alerts 워크플로가 service_role 키로 전체 목록을 읽어 발송합니다.
-- 회원은 자기 구독만 보고 지울 수 있습니다.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

drop policy if exists "read own push subscriptions" on public.push_subscriptions;
create policy "read own push subscriptions" on public.push_subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own push subscriptions" on public.push_subscriptions;
create policy "insert own push subscriptions" on public.push_subscriptions
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "delete own push subscriptions" on public.push_subscriptions;
create policy "delete own push subscriptions" on public.push_subscriptions
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, delete on public.push_subscriptions to authenticated;
-- push-alerts 워크플로가 service_role 키로 REST API 를 통해 읽고 지움
grant select, insert, update, delete on public.push_subscriptions to service_role;

-- ── 원하는 매입 가격 알림 (2026-12-07) ─────────────────────────────
-- 매수 가격 따라가기 화면의 "원하는 매입 가격 알림"에 등록한 티커·목표가. 계정에 저장해 기기를 바꿔도 유지되고,
-- push-alerts 워크플로가 service_role 키로 매일 아침 뉴욕 종가와 비교해 목표가 이하면 그 회원의 기기로 알림을 보냅니다.
-- 종가가 목표가 이하인 날마다 아침에 한 번 알립니다 (2026-12-09 부터). notified_at: 마지막으로 보낸 시각(같은 날 두 번 안 보냄).
-- hit: 마지막 확인 때 목표가 이하였는지 (기록용). 테이블 구조는 그대로라 다시 실행할 필요 없습니다.
-- 이 블록만 따로 실행해도 되고, 파일 전체를 다시 실행해도 안전합니다.
create table if not exists public.price_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  ticker text not null check (char_length(ticker) between 1 and 20),
  target numeric not null check (target > 0),
  hit boolean not null default false,
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists price_alerts_user_idx on public.price_alerts (user_id);

alter table public.price_alerts enable row level security;

drop policy if exists "read own price alerts" on public.price_alerts;
create policy "read own price alerts" on public.price_alerts
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own price alerts" on public.price_alerts;
create policy "insert own price alerts" on public.price_alerts
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "delete own price alerts" on public.price_alerts;
create policy "delete own price alerts" on public.price_alerts
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.price_alerts from anon, authenticated;
grant select, insert, delete on public.price_alerts to authenticated;
-- push-alerts 워크플로가 service_role 키로 읽고 도달 여부(hit, notified_at)를 고침
grant select, update on public.price_alerts to service_role;

-- ── 받은 알림 기록 ────────────────────────────────────────────────
-- push-alerts 워크플로가 매수 추천·매입 가격 알림을 실제로 보낸 회원마다 한 줄씩 남깁니다 (2026-12-11).
-- My Page '받은 알림' 카드가 본인 기록만 최근 순으로 읽습니다. 회원은 읽기만 할 수 있습니다.
create table if not exists public.push_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('buy', 'price')),
  title text not null,
  body text not null default '',
  url text,
  trade_date date,
  sent_at timestamptz not null default now()
);
create index if not exists push_log_user_idx on public.push_log (user_id, sent_at desc);

alter table public.push_log enable row level security;

drop policy if exists "read own push log" on public.push_log;
create policy "read own push log" on public.push_log
  for select to authenticated using ((select auth.uid()) = user_id);

revoke all on public.push_log from anon, authenticated;
grant select on public.push_log to authenticated;
-- push-alerts 워크플로가 service_role 키로 기록을 남김
grant select, insert on public.push_log to service_role;

-- ── 관심 종목 레전드 매도 알림 (2026-12-12) ──────────────────────────
-- push_log 에 'sell' 종류와, 이미 보낸 매도 소식의 키 목록(refs)을 추가합니다. 워크플로가 refs 로 같은 소식을 회원마다 한 번만 보냅니다.
-- 이 블록을 실행하기 전에는 매도 알림만 건너뛰고(같은 소식을 매일 반복하지 않도록), 다른 알림은 그대로 나갑니다.
-- 이 블록만 따로 실행해도 되고, 파일 전체를 다시 실행해도 안전합니다.
alter table public.push_log add column if not exists refs text[];
alter table public.push_log drop constraint if exists push_log_kind_check;
alter table public.push_log add constraint push_log_kind_check check (kind in ('buy', 'price', 'sell'));

-- ── 문의 및 건의사항 ──────────────────────────────────────────────
-- 문의 탭에서 보낸 글. 회원은 자기 문의만 보고 쓸 수 있고,
-- 답변(answer)과 상태(status)는 관리자가 대시보드 Table Editor 에서 적습니다.
create table if not exists public.inquiries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  email text,
  title text not null,
  body text not null,
  status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  answer text,
  created_at timestamptz not null default now()
);

alter table public.inquiries enable row level security;

drop policy if exists "read own inquiries" on public.inquiries;
create policy "read own inquiries" on public.inquiries
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own inquiries" on public.inquiries;
create policy "insert own inquiries" on public.inquiries
  for insert to authenticated with check ((select auth.uid()) = user_id);

revoke all on public.inquiries from anon, authenticated;
grant select on public.inquiries to authenticated;
grant insert (user_id, email, title, body) on public.inquiries to authenticated;
grant select, insert, update, delete on public.inquiries to service_role;

-- ── 회원 탈퇴 (계정 삭제) ─────────────────────────────────────────
-- 앱의 "내 계정 → 회원 탈퇴"가 호출합니다. 로그인한 본인의 계정만 지울 수 있고,
-- profiles · push_subscriptions · inquiries 는 on delete cascade 로 함께 지워집니다.
-- 구글 플레이는 앱 안에서 계정을 삭제할 수 있어야 등록을 받아 줍니다.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not authenticated';
  end if;
  delete from auth.users where id = (select auth.uid());
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ── 모픽 연구실 (관리자 전용, 2026-12-13) ──
-- 데이빗이 요청한 연구·종목 평가 결과를 Claude 가 올려 두고(자동 수집·실행 없음), 앱은 관리자만 읽는다.
create table if not exists public.lab_results (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.lab_results enable row level security;
drop policy if exists "lab_results admin read" on public.lab_results;
create policy "lab_results admin read" on public.lab_results
  for select to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));
revoke insert, update, delete on public.lab_results from anon, authenticated;
-- 이 프로젝트는 새 표에 authenticated 읽기 권한이 자동으로 붙지 않는다. 이 줄이 없어 관리자도 '연구 기록을 불러오지 못했습니다' 가 났음 (2026-12-16)
grant select on public.lab_results to authenticated;

-- ── 유료 콘텐츠 서버 잠금 (2026-12-15) ────────────────────────────
-- 조커픽 · 매일 주요 종목 뉴스 전체 · 회원 전용 칼럼처럼 모픽이 만드는 유료 콘텐츠를 공개 파일 대신 여기에 둡니다.
-- 워크플로가 service_role 키로 올리고(scripts/paid-content.mjs), 앱은 로그인한 회원 중 등급이 되는 사람만 읽습니다.
-- min_plan: plus · pro · max (그 등급 이상) · admin (관리자만, 검수용 보관본 등)
--
-- 출시 전 스위치: app_settings 의 prelaunch_open 이 true 면 로그인한 회원은 등급과 상관없이 읽습니다 (시범 운영).
-- 정식 출시 때 아래 한 줄로 끄면 그때부터 계정 등급(profiles.plan)만 봅니다.
--   update public.app_settings set value = 'false' where key = 'prelaunch_open';
-- 관리자(profiles.is_admin)는 항상 읽습니다. ?admin= 주소로만 관리자 화면을 쓰던 계정은 출시 전에 is_admin 을 켜 두세요.

-- 구독 등급에 plus 추가 (앱은 plus · pro · max 3단계)
alter table public.profiles drop constraint if exists profiles_plan_check;
alter table public.profiles add constraint profiles_plan_check check (plan in ('free', 'plus', 'pro', 'max'));

create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
grant select, insert, update, delete on public.app_settings to service_role;
insert into public.app_settings (key, value) values ('prelaunch_open', 'true') on conflict (key) do nothing;

-- 지금 로그인한 회원이 need 등급 콘텐츠를 읽을 수 있는지
create or replace function public.can_read_plan(need text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when (select auth.uid()) is null then false
    when exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.is_admin) then true
    when need = 'admin' then false
    when coalesce((select s.value = 'true'::jsonb from public.app_settings s where s.key = 'prelaunch_open'), false) then true
    else coalesce((
      select (case p.plan when 'plus' then 1 when 'pro' then 2 when 'max' then 3 else 0 end)
          >= (case need when 'plus' then 1 when 'pro' then 2 when 'max' then 3 else 99 end)
      from public.profiles p where p.id = (select auth.uid())
    ), false)
  end;
$$;
revoke all on function public.can_read_plan(text) from public, anon;
grant execute on function public.can_read_plan(text) to authenticated;

create table if not exists public.paid_content (
  key text primary key,
  min_plan text not null check (min_plan in ('plus', 'pro', 'max', 'admin')),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.paid_content enable row level security;
drop policy if exists "paid_content read by plan" on public.paid_content;
create policy "paid_content read by plan" on public.paid_content
  for select to authenticated using (public.can_read_plan(min_plan));
revoke all on public.paid_content from anon, authenticated;
grant select on public.paid_content to authenticated;
grant select, insert, update, delete on public.paid_content to service_role;

-- ── 유료 화면 열람 기록 (환불 판단용, 2026-12-17) ─────────────────────
-- 구독 회원이 라운지 기능·회원 전용 칼럼 같은 유료 화면을 언제 몇 번 열었는지 하루 단위로 한 줄씩 남깁니다.
-- 약관 제6조의 "7일 이내 유료 기능을 이용하지 않은 경우 전액 환불" 에서 '이용했는지' 를 판단하는 근거입니다.
-- (구독 직후 레전드 매수 단가 등을 베껴 두고 바로 환불받는 반복을 막기 위함)
-- 앱이 화면을 열 때 log_paid_view 를 부르고(같은 화면은 30분에 한 번), 회원은 자기 기록을 읽기만 할 수 있습니다.
-- 관리자 계정(is_admin)은 기록하지 않습니다. 회원이 직접 쓰거나 지울 수 없어 기록이 바뀌지 않습니다. 관리자는 My Page 의 '유료 화면 열람 기록' 카드에서 이메일로 조회합니다.
-- 이 블록만 따로 실행해도 되고, 파일 전체를 다시 실행해도 안전합니다.
create table if not exists public.paid_views (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  feature text not null check (char_length(feature) between 1 and 60),
  plan text,
  client_plan text,
  views integer not null default 1,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  primary key (user_id, day, feature)
);
alter table public.paid_views enable row level security;
drop policy if exists "read own paid views" on public.paid_views;
create policy "read own paid views" on public.paid_views
  for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.paid_views from anon, authenticated;
grant select on public.paid_views to authenticated;
grant select, insert, update, delete on public.paid_views to service_role;

-- 지금 로그인한 회원의 열람 한 건 기록. day 는 한국 날짜. plan: 계정 등급, client_plan: 앱에서 고른 등급(출시 전 시범 운영용)
create or replace function public.log_paid_view(p_feature text, p_client_plan text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null or p_feature is null or char_length(p_feature) not between 1 and 60 then
    return;
  end if;
  -- 관리자 계정은 환불 대상이 아니라 기록하지 않는다 (2026-12-17)
  if exists (select 1 from public.profiles a where a.id = uid and a.is_admin) then
    return;
  end if;
  insert into public.paid_views as v (user_id, day, feature, plan, client_plan)
  values (uid, (now() at time zone 'Asia/Seoul')::date, p_feature,
          (select p.plan from public.profiles p where p.id = uid), left(p_client_plan, 10))
  on conflict (user_id, day, feature) do update
    set views = least(v.views + 1, 100000), last_at = now(), plan = excluded.plan, client_plan = excluded.client_plan;
end;
$$;
revoke all on function public.log_paid_view(text, text) from public, anon;
grant execute on function public.log_paid_view(text, text) to authenticated;

-- 관리자 전용: 이메일로 회원의 열람 기록 조회 (p_since 이후, 한국 날짜 기준). 가입하지 않은 이메일이면 'no user' 오류
create or replace function public.admin_paid_views(p_email text, p_since date default null)
returns table (day date, feature text, plan text, client_plan text, views integer, first_at timestamptz, last_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target uuid;
begin
  if not exists (select 1 from public.profiles a where a.id = (select auth.uid()) and a.is_admin) then
    raise exception 'not admin';
  end if;
  select p.id into target from public.profiles p where lower(p.email) = lower(trim(p_email)) limit 1;
  if target is null then
    raise exception 'no user';
  end if;
  return query
    select v.day, v.feature, v.plan, v.client_plan, v.views, v.first_at, v.last_at
    from public.paid_views v
    where v.user_id = target and (p_since is null or v.day >= p_since)
    order by v.first_at;
end;
$$;
revoke all on function public.admin_paid_views(text, date) from public, anon;
grant execute on function public.admin_paid_views(text, date) to authenticated;

-- ── 관리자 알림 보내기 (속보 알림, 2026-12-17) ─────────────────────
-- My Page 관리자 카드 '알림 보내기' 에서 제목·내용·출처를 적어 Pro 이상 회원의 기기로 바로 보냅니다.
-- 발송은 Supabase 서버 함수 admin-broadcast (supabase/functions/admin-broadcast) 가 하고, 관리자 계정만 부를 수 있습니다.
-- 받는 사람: 계정 등급(profiles.plan)이 pro·max 이거나 관리자인 회원 중 알림을 켠 기기 (레전드 매도 알림과 같은 기준).
-- 보낸 알림은 회원의 '받은 알림'(push_log, kind = 'news')에 남고, 같은 내용은 24시간 안에 다시 보내지 않습니다.
-- 이 블록만 따로 실행해도 되고, 파일 전체를 다시 실행해도 안전합니다.
alter table public.push_log drop constraint if exists push_log_kind_check;
alter table public.push_log add constraint push_log_kind_check check (kind in ('buy', 'price', 'sell', 'news'));

-- 보낸 기록 (같은 내용 24시간 중복 방지와 관리자 카드의 최근 발송 목록)
create table if not exists public.broadcasts (
  id uuid primary key default gen_random_uuid(),
  sent_by uuid references auth.users (id) on delete set null,
  title text not null,
  body text not null,
  source text,
  link text,
  hash text not null,
  test boolean not null default false,
  devices integer not null default 0,
  users integer not null default 0,
  sent integer not null default 0,
  failed integer not null default 0,
  removed integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists broadcasts_hash_idx on public.broadcasts (hash, created_at desc);
alter table public.broadcasts enable row level security;
drop policy if exists "admins read broadcasts" on public.broadcasts;
create policy "admins read broadcasts" on public.broadcasts
  for select to authenticated using (exists (select 1 from public.profiles a where a.id = (select auth.uid()) and a.is_admin));
revoke all on public.broadcasts from anon, authenticated;
grant select on public.broadcasts to authenticated;
grant select, insert, update, delete on public.broadcasts to service_role;

-- 받는 기기 목록: need 등급 이상(계정 등급 기준)이거나 관리자인 회원의 알림 구독. 서버 함수만 부릅니다.
create or replace function public.broadcast_targets(need text default 'pro')
returns table (id uuid, user_id uuid, endpoint text, p256dh text, auth text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.user_id, s.endpoint, s.p256dh, s.auth
  from public.push_subscriptions s
  join public.profiles p on p.id = s.user_id
  where p.is_admin
     or (case p.plan when 'plus' then 1 when 'pro' then 2 when 'max' then 3 else 0 end)
        >= (case need when 'plus' then 1 when 'pro' then 2 when 'max' then 3 else 99 end);
$$;
revoke all on function public.broadcast_targets(text) from public, anon, authenticated;
grant execute on function public.broadcast_targets(text) to service_role;

-- 웹 푸시 서명 비밀키 보관 (Supabase Vault 에 암호화 저장). GitHub 의 VAPID_PRIVATE_KEY 를
-- vapid-sync 워크플로가 service_role 키로 set_broadcast_vapid 를 불러 넣고, 서버 함수가 broadcast_vapid 로 읽습니다.
-- 둘 다 service_role 만 부를 수 있어 회원·관리자 화면에서는 볼 수 없습니다.
create or replace function public.set_broadcast_vapid(p_private text, p_subject text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sid uuid;
begin
  if p_private is null or char_length(p_private) < 20 then
    raise exception 'bad key';
  end if;
  select s.id into sid from vault.secrets s where s.name = 'mopick_vapid_private';
  if sid is null then
    perform vault.create_secret(p_private, 'mopick_vapid_private', '모픽 웹 푸시 서명 비밀키 (admin-broadcast)');
  else
    perform vault.update_secret(sid, p_private);
  end if;
  if p_subject is not null and char_length(p_subject) > 3 then
    sid := null;
    select s.id into sid from vault.secrets s where s.name = 'mopick_vapid_subject';
    if sid is null then
      perform vault.create_secret(p_subject, 'mopick_vapid_subject', '모픽 웹 푸시 연락처 (admin-broadcast)');
    else
      perform vault.update_secret(sid, p_subject);
    end if;
  end if;
end;
$$;
revoke all on function public.set_broadcast_vapid(text, text) from public, anon, authenticated;
grant execute on function public.set_broadcast_vapid(text, text) to service_role;

create or replace function public.broadcast_vapid()
returns table (private_key text, subject text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select d.decrypted_secret from vault.decrypted_secrets d where d.name = 'mopick_vapid_private' limit 1),
    (select d.decrypted_secret from vault.decrypted_secrets d where d.name = 'mopick_vapid_subject' limit 1);
$$;
revoke all on function public.broadcast_vapid() from public, anon, authenticated;
grant execute on function public.broadcast_vapid() to service_role;

-- 알림을 누르면 여는 속보 상세 (2026-12-18). 서버 함수가 push_log.refs 에 broadcasts.id 를 적고,
-- 알림 주소(?go=news&id=…)로 들어온 앱이 이 함수로 제목·내용·출처·링크를 읽습니다.
-- 그 알림을 실제로 받은 회원(push_log 에 기록)과 관리자만 읽을 수 있습니다 (시험 발송은 관리자만).
create or replace function public.get_broadcast(p_id uuid)
returns table (id uuid, title text, body text, source text, link text, created_at timestamptz, test boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select b.id, b.title, b.body, b.source, b.link, b.created_at, b.test
  from public.broadcasts b
  where b.id = p_id
    and (exists (select 1 from public.profiles a where a.id = (select auth.uid()) and a.is_admin)
         or (not b.test and exists (select 1 from public.push_log l
               where l.user_id = (select auth.uid()) and l.kind = 'news' and l.refs @> array[b.id::text])));
$$;
revoke all on function public.get_broadcast(uuid) from public, anon;
grant execute on function public.get_broadcast(uuid) to authenticated;

-- ── 방문 통계 (관리자 전용, 2026-12-29) ─────────────────────
-- 모픽을 연 횟수를 한국 날짜별 합계 숫자로만 셉니다. 누가 방문했는지(회원·이메일·IP·기기 번호)는 저장하지 않습니다.
--   visitors: 방문자 (기기마다 하루 한 번) · visits: 방문 (같은 기기는 30분에 한 번) · guests: '로그인 없이 둘러보기' 를 누른 수
-- 앱이 log_visit 를 부르고 (화면을 누르거나 밀었을 때만, 2026-12-30), 합계는 관리자만 My Page 의 '방문 통계' 카드에서 봅니다 (admin_visit_stats). 표를 직접 읽거나 쓸 수는 없습니다.
-- 로그인 전 방문도 세야 해서 log_visit 는 누구나 부를 수 있습니다. 누가 일부러 숫자를 부풀릴 수는 있으니 참고용으로 봅니다.
-- 이 블록만 따로 실행해도 되고, 파일 전체를 다시 실행해도 안전합니다.
create table if not exists public.visit_stats (
  day date primary key,
  visitors integer not null default 0,
  visits integer not null default 0,
  guests integer not null default 0
);
alter table public.visit_stats enable row level security;
revoke all on public.visit_stats from anon, authenticated;
grant select, insert, update, delete on public.visit_stats to service_role;

-- 방문 한 건 더하기. p_kind: visitor(그 기기의 오늘 첫 방문) · visit(다시 방문) · guest(둘러보기). 관리자 계정은 세지 않는다
create or replace function public.log_visit(p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_kind is null or p_kind not in ('visitor', 'visit', 'guest') then
    return;
  end if;
  if exists (select 1 from public.profiles a where a.id = (select auth.uid()) and a.is_admin) then
    return;
  end if;
  insert into public.visit_stats as v (day, visitors, visits, guests)
  values ((now() at time zone 'Asia/Seoul')::date,
          case when p_kind = 'visitor' then 1 else 0 end,
          case when p_kind in ('visitor', 'visit') then 1 else 0 end,
          case when p_kind = 'guest' then 1 else 0 end)
  on conflict (day) do update
    set visitors = least(v.visitors + excluded.visitors, 1000000),
        visits = least(v.visits + excluded.visits, 1000000),
        guests = least(v.guests + excluded.guests, 1000000);
end;
$$;
revoke all on function public.log_visit(text) from public;
grant execute on function public.log_visit(text) to anon, authenticated;

-- 관리자 전용: 오늘부터 거꾸로 p_days 일의 방문 합계와 가입 수 (한국 날짜). 가입은 메일 인증까지 마친 회원만, 관리자 제외.
-- 집계를 시작하기 전 날짜는 방문 숫자가 null 이다 (0명과 구분)
create or replace function public.admin_visit_stats(p_days integer default 30)
returns table (day date, visitors integer, visits integer, guests integer, signups integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'Asia/Seoul')::date;
  first_day date;
begin
  if not exists (select 1 from public.profiles a where a.id = (select auth.uid()) and a.is_admin) then
    raise exception 'not admin';
  end if;
  select min(v.day) into first_day from public.visit_stats v;
  return query
    select d.day,
           case when d.day >= first_day then coalesce(v.visitors, 0) end,
           case when d.day >= first_day then coalesce(v.visits, 0) end,
           case when d.day >= first_day then coalesce(v.guests, 0) end,
           (select count(*)::integer from auth.users u
             left join public.profiles p on p.id = u.id
             where u.email_confirmed_at is not null and not coalesce(p.is_admin, false)
               and (u.created_at at time zone 'Asia/Seoul')::date = d.day)
    from (select today - n as day from generate_series(0, least(greatest(coalesce(p_days, 30), 1), 366) - 1) n) d
    left join public.visit_stats v on v.day = d.day
    order by d.day desc;
end;
$$;
revoke all on function public.admin_visit_stats(integer) from public, anon;
grant execute on function public.admin_visit_stats(integer) to authenticated;
