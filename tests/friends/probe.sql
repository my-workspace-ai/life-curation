-- 떠보기 시험: 공개 영상에 적어 둔 120곳을 저장해 상대의 60곳을 알아내는 속도. 상대는 60곳을 이미 저장했다.
\set VERBOSITY terse
set client_min_messages = notice;
do $$
declare p uuid; k integer; w integer; n integer; out text := '';
begin
  for k in 1..120 loop perform t.save(2, '추측' || k, 37 + k * 0.01, 127); end loop;
  for k in 1..60 loop perform t.save(1, '추측' || (k * 2), 37 + k * 0.02, 127); end loop;
  p := t.connect(2, 1);
  for w in 0..30 loop
    if w > 0 then perform t.next_week(p); end if;
    n := cardinality(t.names(2, p));
    if w <= 12 or w % 5 = 0 then out := out || format(' %s주=%s', w, n); end if;
    exit when n = 60;
  end loop;
  raise notice '미리 120곳을 저장하고 매주 목록을 연다:%', out;
end $$;
-- 저장할 때의 비교까지 이용하는 떠보기: 날마다 몇 곳씩 저장하고 바로 확인한다. 알아낸 수는 열린 기록(서로 다른 상대 장소)으로 센다.
-- preload: 연결 전에 120곳을 저장한다(첫 공개 10곳). evade: 바로 본 뒤 저녁 전에 감추는 방법.
-- erase = 지움, visit = 가 봤어요를 켰다 저녁 뒤에 끔, hide = 장소를 숨기고 월요일에 되돌림, pause = 일요일마다 저장하고 잠시 숨긴 뒤 월요일에 켬
create function t.probe(p_preload boolean, p_daily integer, p_evade text) returns text language plpgsql as $$
declare p uuid; k integer; d integer; i integer; n integer; next integer := 0; early integer := 0; pushed integer := 0; x uuid; out text := ''; nm text;
begin
  perform t.clean();
  for k in 1..60 loop perform t.old(1, '추측' || (k * 2), 37 + k * 0.02); end loop;
  if p_preload then for k in 1..120 loop perform t.old(2, '추측' || k, 37 + k * 0.01); end loop; end if;
  perform t.at('2026-12-07 10:00');
  p := t.connect(2, 1); perform t.push(1);
  update public.friend_pairs set connected_at = public.friend_now() - interval '1 minute';
  for d in 0..209 loop
    perform t.at((date '2026-12-07' + d)::text || ' 10:00');
    if d % 7 = 0 then perform t.names(2, p); end if;
    if d % 7 = 0 and p_evade in ('hide', 'pause') then
      perform t.login(2); perform public.friend_set_profile('친구2', false);
      update public.friend_profiles set hidden_until = null; delete from public.friend_hidden_places;
      perform t.names(2, p);
    end if;
    continue when p_evade = 'pause' and d % 7 <> 6;
    for i in 1..p_daily loop
      next := next % 120 + 1; nm := '추측' || next;
      continue when exists (select 1 from public.friend_reveals r join public.places pl on pl.id in (r.place_a, r.place_b) where pl.user_id = t.uid(1) and pl.place_name = nm);
      delete from public.posts where user_id = t.uid(2) and post_key like '%:' || next || ':%';
      if p_preload then delete from public.posts po where po.user_id = t.uid(2) and exists (select 1 from public.places pl where pl.post_id = po.id and pl.place_name = nm); end if;
      perform t.put(2, nm, 37 + next * 0.01, 'youtube:' || next || ':' || d);
    end loop;
    perform t.notice(2);
    perform t.login(2);
    case p_evade
      when 'erase' then delete from public.posts where user_id = t.uid(2) and post_key like '%:' || d;
      when 'visit' then update public.places set visited_at = now() where user_id = t.uid(2) and created_at > public.friend_now() - interval '1 hour';
      when 'hide' then perform public.friend_set_place_excluded(pl.id, true) from public.places pl where pl.user_id = t.uid(2) and pl.created_at > public.friend_now() - interval '1 hour';
      when 'pause' then perform public.friend_set_profile('친구2', true);
      else null;
    end case;
    perform t.at((date '2026-12-07' + d)::text || ' ' || case when d % 7 = 3 then '20:00' else '19:00' end);
    pushed := pushed + cardinality(t.evening());
    if p_evade = 'erase' then delete from public.posts where user_id = t.uid(2) and post_key like '%:' || d; end if;
    if p_evade = 'visit' then update public.places set visited_at = null where user_id = t.uid(2); end if;
    if d % 7 = 6 then
      select count(distinct pl.id) into n from public.friend_reveals r join public.places pl on pl.id in (r.place_a, r.place_b) where pl.user_id = t.uid(1);
      if d / 7 in (0, 1, 2, 4, 6, 8, 9, 10, 12, 15, 20, 25, 29) or n = 60 then out := out || format(' %s주=%s', d / 7 + 1, n); end if;
      exit when n = 60;
    end if;
  end loop;
  select count(*) into early from public.friend_reveals r where r.saver = t.uid(2) and r.instant;
  return out || format(' (바로 본 곳 %s, 상대에게 간 알림 %s통)', early, pushed);
end $$;
do $$ begin
  raise notice '미리 120곳 저장 + 날마다 2곳씩 지우고 다시 저장:%', t.probe(true, 2, '');
  raise notice '연결한 뒤 날마다 2곳씩 저장:%', t.probe(false, 2, '');
  raise notice '연결한 뒤 하루에 20곳씩 저장:%', t.probe(false, 20, '');
  raise notice '날마다 2곳씩 저장하고 바로 보고 저녁 전에 지움:%', t.probe(false, 2, 'erase');
  raise notice '날마다 2곳씩 저장하고 바로 보고 가 봤어요를 켰다 끔:%', t.probe(false, 2, 'visit');
  raise notice '날마다 2곳씩 저장하고 바로 보고 장소를 숨겼다 월요일에 되돌림:%', t.probe(false, 2, 'hide');
  raise notice '일요일마다 3곳을 저장하고 바로 보고 잠시 숨겼다 월요일에 켬:%', t.probe(false, 3, 'pause');
end $$;
-- 부계정 하루 상한: 상대(1)가 저장하고 지운 수에 따라 관찰자(2)가 부계정(3)과 겹쳐 보는 수
do $$
declare n integer; i integer; out text := '';
begin
  for n in 0..3 loop
    perform t.clean();
    for i in 1..5 loop perform t.old(2, '비집' || i, 37 + i * 0.01); perform t.old(3, '씨집' || i, 38 + i * 0.01); end loop;
    perform t.pair(1, 2); perform t.pair(2, 3);
    for i in 1..n loop perform t.put(1, '비집' || i, 37 + i * 0.01); end loop; perform t.notice(1);
    if n > 0 then perform t.login(1); delete from public.posts where user_id = t.uid(1); end if;
    for i in 1..3 loop perform t.put(2, '씨집' || i, 38 + i * 0.01); end loop;
    out := out || format(' %s곳→%s', n, cardinality(t.notice(2)));
  end loop;
  raise notice '부계정 하루 상한 (상대가 저장한 수 → 부계정과 겹쳐 본 수):%', out;
end $$;
