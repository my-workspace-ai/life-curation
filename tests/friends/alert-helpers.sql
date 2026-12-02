-- 시각을 바꿔 가며 저장 비교와 저녁 알림을 검사한다. 기준: 2026-12-02 수요일 10:00 (한국 시간)
set client_min_messages = warning;
create or replace function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('t.now', true), '')::timestamptz, now())
$$;
create function t.at(p text) returns void language sql as $$ select set_config('t.now', p || '+09', false); select null::void $$;
create function t.tick(p interval) returns void language sql as $$ select set_config('t.now', (public.friend_now() + p)::text, false); select null::void $$;
-- 지금 저장한다
create function t.put(n integer, p_name text, p_lat double precision, p_key text default null, p_real boolean default true) returns uuid language plpgsql as $$
declare v uuid;
begin
  v := t.save(n, p_name, p_lat, 127, '0 seconds', p_real, p_key);
  update public.places set created_at = public.friend_now() where id = v;
  return v;
end $$;
create function t.old(n integer, p_name text, p_lat double precision) returns uuid language plpgsql as $$
declare v uuid;
begin
  v := t.save(n, p_name, p_lat, 127);
  update public.places set created_at = public.friend_now() - interval '40 days' where id = v;
  return v;
end $$;
-- 어제 연결한 친구 (첫 공개에서 열린 것이 없다)
create function t.pair(a integer, b integer) returns uuid language plpgsql as $$
declare p uuid;
begin
  perform t.tick('-1 day');
  p := t.connect(a, b);
  perform t.tick('1 day');
  update public.friend_invites set created_at = created_at - interval '2 days';
  update public.friend_pairs set connected_at = public.friend_now() - interval '1 day' where id = p;
  return p;
end $$;
-- 저장한 사람에게 보이는 안내의 장소. 앱처럼 그린 뒤 본 것으로 기록한다 (p_ack = false면 응답 유실)
create function t.notice(n integer, p_post uuid default null, p_ack boolean default true) returns text[] language plpgsql as $$
declare v jsonb; v_out text[]; a uuid[]; b uuid[];
begin
  perform t.login(n);
  v := public.friend_saved_overlaps(p_post) -> 'notices';
  select coalesce(array_agg((e ->> 'nickname') || ':' || (x ->> 'place_name') order by e ->> 'nickname', x ->> 'place_name'), '{}'),
         array_agg((e ->> 'pair_id')::uuid), array_agg((x ->> 'place_id')::uuid) into v_out, a, b
    from jsonb_array_elements(v) e, jsonb_array_elements(e -> 'places') x;
  if p_ack and a is not null then perform public.friend_ack_notices(a, b); end if;
  return v_out;
end $$;
create function t.token(n integer, p_mark text default 'a') returns text language sql immutable as $$ select 'ExponentPushToken[device' || n || p_mark || 'xxxxxxxxxx]' $$;
create function t.key(n integer, p_mark text default 'a') returns text language sql immutable as $$ select encode(sha256(convert_to('key' || n || p_mark, 'UTF8')), 'hex') $$;
-- 저녁 작업이 실행되고 있는 서버로 만든다
create function t.ready() returns void language sql as $$ update public.friend_alert_health set prepared_at = public.friend_now(), delivered_at = null, rejected_at = null $$;
create function t.push(n integer, p_mark text default 'a') returns void language plpgsql as $$
begin perform t.ready(); perform t.login(n); perform public.friend_register_push(t.token(n, p_mark), t.key(n, p_mark)); end $$;
-- 비교할 회원이 없을 때까지 발송 서버처럼 한 명씩 비교한다
create function t.prepare() returns integer language plpgsql as $$
declare u uuid; n integer := 0;
begin
  loop
    u := public.friend_alert_prepare();
    exit when u is null;
    n := n + 1;
    perform public.friend_alert_compare(u);
  end loop;
  return n;
end $$;
-- 저녁 작업: 남은 저장을 비교하고 보낼 것을 가져간다. 결과는 'token=count' 목록
create function t.evening() returns text[] language plpgsql as $$
begin
  perform t.prepare();
  return (select coalesce(array_agg((e ->> 'token') || '=' || (e ->> 'count') order by e ->> 'token'), '{}') from jsonb_array_elements(public.friend_alert_claim(100)) e);
end $$;
create function t.clean() returns void language plpgsql as $$
begin perform t.reset(); perform t.at('2026-12-02 10:00'); perform t.ready(); end $$;
