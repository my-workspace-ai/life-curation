-- 바로 약속, 약속 시간, 약속 취소 (명세 docs/api-contract.md "바로 약속, 약속 시간, 약속 취소", 설계 docs/product/prompt-poll.md 16절)
-- 20261204010000 뒤에 적용한다. 함수와 앱보다 먼저 적용해도 예전 동작을 유지한다.
-- 1. 바로 약속은 후보 1개를 이미 정한 투표다. 시간은 투표에만 있고 날짜가 없으면 비운다.
-- 2. 취소하면 정한 곳을 비워 링크, 받은 목록, 담기가 정하지 않은 투표처럼 막힌다. 받은 친구와 담은 회원에게는 plan_cancels 에 취소 표시를 남긴다.
-- 3. 잠그는 순서: 만든 회원(key share) → create_poll 잠금 → drawer_rows_lock → courses → polls. 다른 회원의 행은 잠그지 않는다.
--    plan_cancels 는 외래 키가 없고, 지우거나 이름을 비우는 쪽은 잠긴 행을 건너뛰며 남은 것은 plan_share_sweep 이 정리한다. 남아 있어도 응답에 나타나지 않는다.
-- 오류: 비로그인·익명·정지 42501 'AUTH_REQUIRED', 없음·남의 것 P0002 'NOT_FOUND', 22023 'BAD_REQUEST'·'CONFIRM_REQUIRED'·'LIMIT_EXCEEDED'·'CLOSED'

-- 1. 컬럼과 테이블 -----------------------------------------------------------------
alter table public.polls
  add column linked_course_id uuid references public.courses (id) on delete set null,
  add column plan_time text check (plan_time ~ '^([01][0-9]|2[0-3]):[0-5][05]$'),
  add column direct boolean not null default false,       -- 투표 없이 만든 약속
  add column cancelled_at timestamptz,
  add column cancelled_position smallint,                  -- 취소할 때 정한 곳 (만든 사람에게만 보인다)
  add constraint polls_plan_time_date_check check (plan_time is null or case when plan_date_set then plan_date else poll_date end is not null),
  add constraint polls_cancelled_check check (cancelled_at is null or decided_position is null);
update public.polls set linked_course_id = course_id where course_id is not null;
create index polls_linked_course_idx on public.polls (linked_course_id) where linked_course_id is not null;

-- 담은 때 링크의 날짜와 시간, 취소된 것을 본인이 확인한 시각. 본인만 조회한다 (courses RLS)
alter table public.courses
  add column received_date date,
  add column received_time text check (received_time ~ '^([01][0-9]|2[0-3]):[0-5][05]$'),
  add column received_cancelled_at timestamptz,
  add constraint courses_received_values_check check (received_token is not null or (received_date is null and received_time is null and received_cancelled_at is null));
update public.courses c set received_date = c.course_date where c.received_token is not null and c.course_date is not null;
create index courses_received_holder_idx on public.courses (received_token) where received_token is not null;

-- 받은 회원마다 한 행. 투표를 지워도 남기려고 값을 복사한다. pair_id 가 null 이면 링크로만 담은 회원이다
create table public.plan_cancels (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null,
  sender_id uuid not null,
  recipient_id uuid not null,
  pair_id uuid,
  token text not null,
  title text not null,
  place_name text,
  -- 이름을 보여 준 만든 회원의 저장 장소와 그때의 지문. 장소를 지우거나 고치면 이름과 함께 비운다. 응답에는 없다
  place_id uuid,
  place_mark text,
  plan_date date,
  plan_time text,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  seen_at timestamptz,
  dismissed_at timestamptz,
  push_at timestamptz,                                      -- 알림을 보낼지 확인한 시각. 한 번만 확인한다
  unique (recipient_id, token)
);
create index plan_cancels_sender_idx on public.plan_cancels (sender_id);
create index plan_cancels_poll_idx on public.plan_cancels (poll_id);
create index plan_cancels_place_idx on public.plan_cancels (place_id) where place_id is not null;
create index plan_cancels_expires_idx on public.plan_cancels (expires_at);
alter table public.plan_cancels enable row level security;
revoke all on table public.plan_cancels from public, anon, authenticated, service_role;

-- 2. 시간 -------------------------------------------------------------------------
-- 이름 순서로 polls_plan_changed 다음에 실행된다
create function public.poll_plan_time_check() returns trigger language plpgsql set search_path = '' as $$
begin
  if public.poll_plan_date(new) is null then
    new.plan_time := null;
  end if;
  return new;
end;
$$;
create trigger polls_plan_time before update on public.polls
  for each row when (new.plan_time is not null) execute function public.poll_plan_time_check();

-- 날짜와 시간을 함께 저장한다. 날짜를 비우면 시간도 비운다
create function public.set_poll_when(p_poll_id uuid, p_date date, p_time text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_poll public.polls;
begin
  if p_time !~ '^([01][0-9]|2[0-3]):[0-5][05]$' then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  perform public.set_poll_date(p_poll_id, p_date);   -- 로그인, 소유, 상태, 날짜를 확인하고 투표 행을 잠근다
  update public.polls p set plan_time = case when p_date is not null then p_time end
   where p.id = p_poll_id and p.user_id = auth.uid() returning * into v_poll;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 종류 글자 → cafe, sight, bar. 식사, 숙소, 알 수 없는 종류는 null. 코스 짜기(_shared/course.ts classify)와 같은 정규식이며 테스트로 비교한다
create function public.poll_category_kind(p_category text) returns text language plpgsql immutable set search_path = '' as $$
declare
  bar_strong constant text := '술집|주점|포차|포장마차|호프|이자카야|펍|(?:와인|칵테일|위스키|하이볼|맥주|소주|막걸리|사케)\s*(?:바|집|방|창고)(?:$|[\s,>/·()])|(?:오뎅|사케|재즈|라운지|LP|엘피)\s*바|(?:^|[\s,>/·(])바(?:$|[\s,>/·)])';
  bar_weak constant text := '와인|칵테일|위스키|하이볼|맥주|소주|막걸리';
  drink_only constant text := '^(?:술|주류|안주|사케|전통주|양주)$';
  meal_words constant text := '식당|음식|요리|[한일중양분]식|브런치|레스토랑|다이닝|비스트로|이탈리|프랑스|멕시|스페인|아시아|치킨|통닭|피자|파스타|스테이크|버거|고기|구이|갈비|삼겹|족발|보쌈|곱창|막창|닭|국밥|국수|찌개|전골|찜|탕|횟집|생선|해물|해산물|초밥|스시|라멘|돈까스|카레|타코|샐러드|샌드위치|만두|김밥|떡볶이|바[베비]큐|뷔페|오마카세|(?:^|[\s,>/·(&])[전회](?=$|[\s,>/·)&])';
  lodging_words constant text := '숙박|숙소|호텔|모텔|호스텔|펜션|게스트하우스|리조트|글램핑|민박|콘도(?!그)|스테이(?!크|키|션|[\s,/·+&]*카페)';
  cafe_brands constant text := '스타벅스|투썸|이디야|메가MGC|빽다방|컴포즈|폴바셋|파스쿠찌|할리스|엔제리너스|커피빈|탐앤탐스|블루보틀|파리바게뜨|뚜레쥬르|던킨|배스킨라빈스|설빙|공차';
  cafe_words constant text := '카페(?!\s*거리)|커피|디저트|베이커리|제과|빙수|찻집|티하우스|도넛|도너츠|케이크|케익|(?<!찐)빵|베이글|아이스크림|젤라또|마카롱';
  sight_words constant text := '관광|명소|공원|전시|미술관|뮤지엄|박물관|아트센터|갤러리|서점|소품|편집[숍샵]|산책|전망|데이트|테마|공방|체험|문화|랜드마크|고궁|해변|해수욕장|숲|팝업|쇼핑|도서관|유적|사찰(?!\s*(?:음식|요리|정식))|수목원|식물원|동물원|아쿠아리움|기념관|과학관|영화관|도보여행|둘레길|촬영지|유원지|케이블카|생태(?!\s*(?:탕|찌개|매운탕|요리|전골))|천문대|성곽|캠핑장|야영장|극장(?!식)|공연장|한옥마을|휴양림|축제';
  sight_word_end constant text := '^(?:궁|산|섬|절|성|능|릉|탑|강|호수|하천|계곡|폭포|동굴|등대|저수지|온천)$|(?:시장|정원|(?<!먹)거리)(?=$|[\s,>/·()])';
  kind_separator constant text := '[/,·+&]';
  errand_words constant text := '미용|헤어|네일|피부|왁싱|마사지|스파(?!게티|클링|이시|이스)|찜질|사우나|목욕|의류|옷가게|패션(?!후르츠|프루[트츠])|안경|화장품|헬스|피트니스|필라테스|요가|병원|의원|치과|약국|사진관|세탁|편의점|주차장|부동산|학원|주유소|(?:마트|은행)(?=$|[\s,>/])';
  c text := btrim(coalesce(p_category, ''));
  parts text[] := array(select btrim(x) from regexp_split_to_table(c, kind_separator) with ordinality t (x, i) where btrim(x) <> '' order by i);
  first text := coalesce(parts[1], '');
  weak boolean := c ~ bar_weak and first !~ bar_weak and first !~ drink_only;
  many boolean := coalesce(cardinality(parts), 0) > 1;
begin
  if many and (c ~* bar_strong or c ~ lodging_words or weak) then
    c := first;
  end if;
  return case
    when c = '' or c ~ lodging_words then null
    when c ~* cafe_brands then 'cafe'
    when case when c ~ '펍' and replace(c, '음식점', '') ~ meal_words then replace(c, '펍', '') else c end ~* bar_strong then 'bar'
    when c ~ cafe_words then 'cafe'
    when c ~ sight_words or (c ~ sight_word_end and not (many and first ~ meal_words)) then 'sight'
    when c ~ errand_words then null
    when c ~ bar_weak and c !~ meal_words then 'bar' end;
end;
$$;

-- 정한 곳 한 칸. 종류가 분명하면 그 칸(술집은 저녁), 아니면 투표에서 고른 종류, 모르면 점심 (코스 짜기의 정한 곳과 같다)
create function public.poll_stop_slot(p_kind text, p_category text) returns text language sql immutable set search_path = '' as $$
  select case coalesce(public.poll_category_kind(p_category), p_kind) when 'cafe' then 'cafe' when 'sight' then 'sight' when 'bar' then 'dinner' else 'lunch' end
$$;

-- 칸이 바뀐 것만으로 담은 약속과 받은 약속이 바뀐 것으로 보이지 않게 앞의 지문을 기억했다가 아래에서 바꾼다
create temp table poll_mark_before as
  select p.id, p.token, public.poll_plan_mark(public.poll_plan_json(p)) as mark from public.polls p where p.decided_position is not null and p.purge_at > now();

-- 3. 링크의 약속에 시간을 추가한다. 시간이 없는 약속의 지문은 전과 같다
create or replace function public.poll_plan_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.decided_position is not null and public.poll_is_closed(p) then coalesce(
    public.poll_course_json(p),
    (select jsonb_build_object('date', public.poll_plan_date(p), 'transport', 'walk', 'total_distance_m', 0,
       'stops', jsonb_build_array(jsonb_build_object(
         'slot', public.poll_stop_slot(p.kind, o.category),
         'place_name', o.place_name, 'address', o.address, 'category', o.category, 'lat', o.lat, 'lng', o.lng, 'leg_distance_m', null)))
     from public.poll_options o where o.poll_id = p.id and o.position = p.decided_position)) || jsonb_build_object('time', p.plan_time) end;
$$;

create or replace function public.poll_plan_mark(p_plan jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select md5(jsonb_build_array(p_plan -> 'date', p_plan -> 'transport',
    (select jsonb_agg(jsonb_build_array(s -> 'slot', s -> 'place_name', s -> 'address', s -> 'lat', s -> 'lng') order by i)
     from jsonb_array_elements(p_plan -> 'stops') with ordinality t (s, i)))::text
    || coalesce(p_plan ->> 'time', ''));
$$;

update public.courses c set received_mark = public.poll_plan_mark(public.poll_plan_json(p))
  from pg_temp.poll_mark_before b join public.polls p on p.id = b.id
 where c.received_token = b.token and c.received_mark = b.mark and public.poll_plan_mark(public.poll_plan_json(p)) <> b.mark;
update public.plan_shares s set seen_mark = public.poll_plan_mark(public.poll_plan_json(p))
  from pg_temp.poll_mark_before b join public.polls p on p.id = b.id
 where s.poll_id = b.id and s.seen_mark = b.mark and public.poll_plan_mark(public.poll_plan_json(p)) <> b.mark;
drop table pg_temp.poll_mark_before;

-- 4. 취소 표시 ---------------------------------------------------------------------
-- 취소한 투표는 보낸 약속과 투표 목록에서 빠진다
create or replace function public.plan_share_live(s public.plan_shares, p public.polls, f public.friend_pairs) returns boolean language sql stable security definer set search_path = '' as $$
  select s.withdrawn_at is null and f.active and s.sent_at > f.connected_at and s.sent_at > coalesce(p.reopened_at, '-infinity')
     and p.purge_at > now() and p.hidden_at is null and p.cancelled_at is null
     and public.friend_is_active(f.user_a) and public.friend_is_active(f.user_b) and not public.friend_blocked_between(f.user_a, f.user_b)
$$;

-- 취소하거나 지우기 전의 투표 행으로 받은 친구와 담은 회원의 표시를 만든다. 지난 약속, 다녀온 약속, 숨긴 링크는 남기지 않는다.
-- p_named 는 장소 이름을 남길지, p_explicit 은 만든 회원이 직접 취소했는지다
create function public.plan_cancel_record(p public.polls, p_named boolean, p_explicit boolean) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_plan jsonb;
  v_stops uuid[];     -- 순서대로 저장 장소. 직접 저장하지 않은 곳은 null
  v_place uuid;
  v_mark text;
  v_date date;
  v_until timestamptz;
begin
  -- 약속의 이름과 장소의 지문을 한 문장에서 읽어 고치는 중인 값이 섞이지 않게 한다
  select x.plan, x.stops, x.stops[1], (select public.poll_place_mark(pl) from public.places pl where pl.id = x.stops[1])
    into v_plan, v_stops, v_place, v_mark
    from (select public.poll_plan_json(p) as plan,
                 case when public.poll_course_json(p) is not null
                   then array(select s.place_id from public.course_stops s where s.course_id = p.course_id order by s.position)
                   else array(select o.place_id from public.poll_options o where o.poll_id = p.id and o.position = p.decided_position) end as stops) x;
  v_date := (v_plan ->> 'date')::date;
  v_until := least(now() + interval '30 days', (v_date + 4)::timestamp at time zone 'Asia/Seoul');
  if v_plan is null or p.hidden_at is not null or p.purge_at <= now() or v_date < public.drawer_today()
     or exists (select 1 from public.courses c where c.id = p.course_id and c.status = 'done') then
    return;
  end if;
  -- 다녀온 약속을 정리하며 지운 것은 취소가 아니다. 앞날의 약속은 기록이 있어도 취소로 처리한다
  if not p_explicit and coalesce(v_date = public.drawer_today(), true)
     and (exists (select 1 from public.courses c where c.id = p.course_id and c.status = 'active')
          or exists (select 1 from public.places pl where pl.id = any (v_stops) and pl.user_id = p.user_id and pl.visited_at >= p.created_at)) then
    return;
  end if;
  insert into public.plan_cancels (poll_id, sender_id, recipient_id, pair_id, token, title, place_name, place_id, place_mark, plan_date, plan_time, expires_at)
  select p.id, p.user_id, x.recipient_id, x.pair_id, p.token, p.region_label || ' 약속',
         case when p_named and (v_place is null or v_mark is not null) then v_plan #>> '{stops,0,place_name}' end,
         case when p_named and v_mark is not null then v_place end, case when p_named then v_mark end, v_date, v_plan ->> 'time', v_until
    from (
      select s.recipient_id, s.pair_id
        from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
       where s.poll_id = p.id and public.plan_share_live(s, p, f)
         and (s.dismissed_at is null or exists (select 1 from public.courses c where c.user_id = s.recipient_id and c.received_token = p.token))
         and not exists (select 1 from public.courses c where c.user_id = s.recipient_id and c.received_token = p.token and c.status = 'done')
      union all
      -- 링크로 담았거나 보낸 것을 취소한 뒤의 담은 회원. 누가 만들었는지는 알 수 없다
      select c.user_id, null
        from public.courses c
       where c.received_token = p.token and c.status <> 'done' and c.user_id <> p.user_id and not public.friend_blocked_between(p.user_id, c.user_id)
         and not exists (select 1 from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                          where s.poll_id = p.id and s.recipient_id = c.user_id and public.plan_share_live(s, p, f))
      order by 1) x
  on conflict (recipient_id, token) do nothing;
end;
$$;

-- 바로 약속의 장소를 지우거나 고치면 정한 곳이 비고 투표가 지워진다 (poll_forget_place). 취소로 처리하고 장소 이름은 남기지 않는다
create function public.poll_direct_forgot() returns trigger language plpgsql set search_path = '' as $$
begin
  new.cancelled_at := clock_timestamp();
  return new;
end;
$$;
create trigger polls_direct_forgot before update on public.polls
  for each row when (old.direct and old.decided_position is not null and new.decided_position is null and new.cancelled_at is null)
  execute function public.poll_direct_forgot();

create function public.poll_plan_cancelled() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    perform public.plan_cancel_record(old, new.cancelled_position is not null, new.cancelled_position is not null);
  -- 탈퇴로 함께 지워지는 중이면 남기지 않는다
  elsif exists (select 1 from auth.users u where u.id = old.user_id) then
    perform public.plan_cancel_record(old, true, false);
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
create trigger polls_plan_cancelled after update on public.polls
  for each row when (old.cancelled_at is null and new.cancelled_at is not null) execute function public.poll_plan_cancelled();
create trigger polls_plan_deleted before delete on public.polls
  for each row when (old.cancelled_at is null and old.decided_position is not null) execute function public.poll_plan_cancelled();

-- 연결을 끊거나 차단하거나 탈퇴하면 두 회원 사이의 표시를 지운다
create function public.plan_cancels_forget() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  a uuid;
  b uuid;
begin
  if tg_table_name = 'users' then
    delete from public.plan_cancels t where t.id in (select x.id from public.plan_cancels x where x.sender_id = old.id or x.recipient_id = old.id for update skip locked);
    return null;
  elsif tg_table_name = 'friend_blocks' then
    a := new.user_id; b := new.blocked_user_id;
  else
    a := old.user_a; b := old.user_b;
  end if;
  delete from public.plan_cancels t where t.id in (
    select x.id from public.plan_cancels x where (x.sender_id = a and x.recipient_id = b) or (x.sender_id = b and x.recipient_id = a) for update skip locked);
  return null;
end;
$$;
create trigger plan_cancels_forget_user after delete on auth.users for each row execute function public.plan_cancels_forget();
create trigger friend_pairs_forget_plan_cancels after update of active on public.friend_pairs for each row when (old.active and not new.active) execute function public.plan_cancels_forget();
create trigger friend_pairs_drop_plan_cancels after delete on public.friend_pairs for each row execute function public.plan_cancels_forget();
create trigger friend_blocks_forget_plan_cancels after insert on public.friend_blocks for each row execute function public.plan_cancels_forget();

-- 만든 회원이 장소를 지우거나 이름, 주소, 위치를 고치면 취소 표시의 이름을 비운다 (투표 후보와 같다). 잠긴 행을 기다리지 않아 교착이 없다
create function public.plan_cancels_forget_place() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.plan_cancels t set place_name = null, place_id = null, place_mark = null
   where t.id in (select x.id from public.plan_cancels x where x.place_id = old.id for update skip locked);
  return null;
end;
$$;
create trigger places_forget_plan_cancel_on_delete after delete on public.places for each row execute function public.plan_cancels_forget_place();
create trigger places_forget_plan_cancel_on_update after update of place_name, address, lat, lng on public.places
  for each row when ((old.place_name, old.address, old.lat, old.lng) is distinct from (new.place_name, new.address, new.lat, new.lng))
  execute function public.plan_cancels_forget_place();

-- 기간이 지났거나 위 트리거가 건너뛴 표시와 이름도 지운다
create or replace function public.plan_share_sweep() returns void language sql security definer set search_path = '' as $$
  delete from public.plan_shares s where s.id in (
    select x.id from public.plan_shares x
     where not exists (select 1 from public.polls p where p.id = x.poll_id) or not exists (select 1 from public.friend_pairs f where f.id = x.pair_id)
     limit 200 for update skip locked);
  delete from public.plan_cancels t where t.id in (
    select x.id from public.plan_cancels x
     where x.expires_at <= now() or public.friend_blocked_between(x.sender_id, x.recipient_id)
        or not exists (select 1 from auth.users u where u.id = x.sender_id) or not exists (select 1 from auth.users u where u.id = x.recipient_id)
        or (x.pair_id is not null and not exists (select 1 from public.friend_pairs f where f.id = x.pair_id and f.active and f.connected_at < x.created_at))
     limit 200 for update skip locked);
  update public.plan_cancels t set place_name = null, place_id = null, place_mark = null where t.id in (
    select x.id from public.plan_cancels x
     where x.place_id is not null and not exists (select 1 from public.places pl where pl.id = x.place_id and public.poll_place_mark(pl) = x.place_mark)
     limit 200 for update skip locked)
$$;

create or replace function public.purge_expired_polls()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.polls where id in (select p.id from public.polls p where p.purge_at <= now() order by p.purge_at limit 50
    for update skip locked);
  delete from public.plan_cancels where id in (select x.id from public.plan_cancels x where x.expires_at <= now() order by x.expires_at limit 50
    for update skip locked);
$$;

-- 이 회원이 알 수 있는 취소인지
create function public.plan_is_cancelled(p_user uuid, p_token text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.polls p where p.token = p_token and p.cancelled_at is not null and p.purge_at > now())
      or exists (select 1 from public.plan_cancels x where x.recipient_id = p_user and x.token = p_token and x.expires_at > now())
$$;

create function public.plan_cancel_items(p_user uuid)
returns table (id uuid, item jsonb, created_at timestamptz, token text, pair_id uuid, nickname text)
language sql stable security definer set search_path = '' as $$
  select x.id,
         jsonb_build_object('cancel_id', x.id, 'pair_id', x.pair_id, 'nickname', case when x.pair_id is not null then n.nickname end, 'title', x.title,
           -- 장소를 지우거나 고치는 중에 취소해도 지문이 다르면 보이지 않는다
           'place_name', case when x.place_id is null or exists (select 1 from public.places pl where pl.id = x.place_id and public.poll_place_mark(pl) = x.place_mark) then x.place_name end,
           'date', x.plan_date, 'time', x.plan_time, 'course_id', c.id, 'is_new', x.seen_at is null),
         x.created_at, x.token, x.pair_id, case when x.pair_id is not null then n.nickname end
    from public.plan_cancels x
    left join public.friend_pairs f on f.id = x.pair_id
    left join public.friend_profiles n on n.user_id = x.sender_id
    left join public.courses c on c.user_id = p_user and c.received_token = x.token
   where x.recipient_id = p_user and x.dismissed_at is null and x.expires_at > now()
     and case when x.pair_id is null then c.id is not null
         else f.active and f.connected_at < x.created_at and n.nickname is not null and public.friend_is_active(x.sender_id) end
     and not public.friend_blocked_between(x.sender_id, p_user)
   order by x.created_at desc limit 100
$$;

-- 5. 약속 취소 ---------------------------------------------------------------------
create function public.cancel_plan(p_poll_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
begin
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  -- 잠그는 순서는 set_poll_date 와 같다: drawer_rows_lock → polls
  perform public.drawer_rows_lock(v_uid);
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.cancelled_at is not null then
    return public.poll_owner_json(v_poll);
  end if;
  -- 신고로 숨긴 약속은 다시 열거나 지울 수 있다. 숨긴 동안 취소하면 친구에게 표시가 남지 않은 채 다시 열린다
  if v_poll.hidden_at is not null or v_poll.decided_position is null or not public.poll_is_closed(v_poll) or public.poll_plan_date(v_poll) < public.drawer_today() then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  -- polls_course_unlink 이 코스를 떼고 polls_plan_cancelled 가 취소 표시를 만든다
  update public.polls p
     set cancelled_at = clock_timestamp(), cancelled_position = p.decided_position, decided_position = null, closed_at = coalesce(p.closed_at, least(now(), p.closes_at))
   where p.id = p_poll_id
  returning * into v_poll;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 취소한 투표는 다시 정할 수 없고, 바로 약속의 정한 곳은 비울 수 없다
create or replace function public.close_poll(p_poll_id uuid, p_position smallint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
begin
  if v_uid is null then
    raise exception 'close_poll: 로그인 필요' using errcode = '42501';
  end if;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.cancelled_at is not null then
    raise exception 'CLOSED' using errcode = '22023';
  end if;
  if v_poll.direct and p_position is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if p_position is not null and not exists (select 1 from public.poll_options o where o.poll_id = p_poll_id and o.position = p_position) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.polls p
     set closed_at = coalesce(p.closed_at, least(now(), p.closes_at)), decided_position = p_position
   where p.id = p_poll_id
  returning * into v_poll;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 6. 바로 약속 ---------------------------------------------------------------------
-- 제목의 지역: 주소의 구·군, 없으면 시. 직접 적은 코스 이름과 동네는 사용하지 않는다. "대구"와 "홍대입구" 같은 낱말은 구가 아니다
create function public.plan_region(p_address text) returns text language sql immutable set search_path = '' as $$
  select coalesce(
    (select t from regexp_split_to_table(btrim(coalesce(p_address, '')), '\s+') with ordinality r (t, i)
      where i <= 3 and t ~ '^[가-힣]{1,8}[구군]$' and t <> '대구' and (t !~ '(입구|출구|지구|항구|포구)$' or t ~ '^(마포구|영등포구|제물포구)$') order by i limit 1),
    (select t from regexp_split_to_table(btrim(coalesce(p_address, '')), '\s+') with ordinality r (t, i) where i <= 3 and t ~ '^[가-힣]{1,8}시$' order by i limit 1),
    '우리 동네')
$$;

-- p_place_id(내 장소)와 p_course_id(계획 상태의 내 코스) 중 하나. 개수 상한, 중복 요청, 공개 확인은 create_poll·set_poll_course 와 같다
create function public.create_plan(p_request_id uuid, p_place_id uuid, p_course_id uuid, p_date date, p_time text, p_confirmed uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
  v_course public.courses;
  v_place public.places;
  v_stop public.course_stops;
  v_id uuid;
begin
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if p_request_id is null or (p_place_id is null) = (p_course_id is null) or p_time !~ '^([01][0-9]|2[0-3]):[0-5][05]$'
     or p_date < public.drawer_today() or p_date > public.drawer_today() + 90 then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('create_poll:' || v_uid::text, 0));
  select * into v_poll from public.polls p where p.user_id = v_uid and p.request_id = p_request_id and p.purge_at > now();
  if found then
    return public.poll_owner_json(v_poll);
  end if;
  perform public.drawer_rows_lock(v_uid);
  if p_course_id is not null then
    select * into v_course from public.courses c where c.id = p_course_id and c.user_id = v_uid for no key update;
    if not found then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
    select p.id into v_id from public.polls p where p.course_id = p_course_id and p.user_id = v_uid and p.purge_at > now() and p.decided_position is not null order by p.created_at desc limit 1;
    if found then
      return jsonb_build_object('own_poll_id', v_id);
    end if;
    if v_course.status <> 'planned' then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    select * into v_stop from public.course_stops s where s.course_id = p_course_id order by s.position limit 1;
    if not found then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    select * into v_place from public.places pl where pl.id = v_stop.place_id and pl.user_id = v_uid for share;
  else
    select * into v_place from public.places pl where pl.id = p_place_id and pl.user_id = v_uid for share;
    if not found then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
    if v_place.origin = 'user' and not (v_place.id = any (coalesce(p_confirmed, '{}'))) then
      raise exception 'CONFIRM_REQUIRED' using errcode = '22023';
    end if;
  end if;
  if (select count(*) from public.polls p where p.user_id = v_uid and p.purge_at > now()) >= 30
     or public.analyze_consume_quota(array['poll-create:user:' || v_uid || ':d:' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD')], array[10], array[172800]) > 0 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  insert into public.polls (user_id, request_id, region_label, poll_date, direct)
  values (v_uid, p_request_id, public.plan_region(case when p_course_id is null then public.poll_clean_text(v_place.address) else v_stop.address end), p_date, true)
  returning * into v_poll;
  if p_course_id is null then
    insert into public.poll_options (poll_id, position, place_id, place_name, address, category, lat, lng)
    values (v_poll.id, 0, v_place.id, public.poll_clean_text(v_place.place_name), public.poll_clean_text(v_place.address), public.poll_clean_text(v_place.category), v_place.lat, v_place.lng);
  else
    -- 종류는 저장 장소와 같을 때만 (poll_course_json 과 같다)
    insert into public.poll_options (poll_id, position, place_id, place_name, address, category, lat, lng)
    values (v_poll.id, 0, v_place.id, v_stop.place_name, v_stop.address,
            case when v_place.id is null or v_place.category is not distinct from v_stop.category then v_stop.category end, v_stop.lat, v_stop.lng);
  end if;
  -- 정한 곳이 바뀌면 코스를 떼므로(polls_course_unlink) 먼저 정하고 코스와 시간을 저장한다. 만료는 polls_plan_changed 가 계산한다
  update public.polls p set closed_at = now(), decided_position = 0, plan_date = p_date, plan_date_set = p_date is not null where p.id = v_poll.id;
  update public.polls p
     set plan_time = p_time, course_id = p_course_id,
         course_places = case when p_course_id is not null then (
           select coalesce(jsonb_object_agg(pl.id, public.poll_place_mark(pl)), '{}'::jsonb)
             from public.places pl where pl.id in (select s.place_id from public.course_stops s where s.course_id = p_course_id)) end
   where p.id = v_poll.id
  returning * into v_poll;
  if p_course_id is not null then
    if public.poll_course_json(v_poll) is null then
      raise exception 'BAD_REQUEST' using errcode = '22023';
    end if;
    if exists (select 1 from public.course_stops s join public.places pl on pl.id = s.place_id
                where s.course_id = p_course_id and pl.origin = 'user' and not (pl.id = any (coalesce(p_confirmed, '{}')))) then
      raise exception 'CONFIRM_REQUIRED' using errcode = '22023';
    end if;
  end if;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 7. 담기와 받은 목록 ----------------------------------------------------------------
-- 취소된 약속은 담지 않고, 담은 때의 날짜와 시간을 저장한다. 나머지는 20261203030000 과 같다
create or replace function public.save_received_course(p_token text, p_replace boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_poll record;
  v_course public.courses;
  v_stop jsonb;
  v_pos smallint := 0;
  v_place uuid;
  v_existing boolean;
begin
  -- 회원 행을 먼저 잠근다. 순서가 반대면 탈퇴와 교착이 생긴다
  perform 1 from auth.users u where u.id = v_uid and not coalesce(u.is_anonymous, false)
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now()) for key share;
  if not found then
    raise exception 'save_received_course: 로그인 필요' using errcode = '42501';
  end if;
  perform public.drawer_rows_lock(v_uid);
  -- 투표와 코스를 한 문장에서 읽어 떼거나 고치는 중인 값이 섞이지 않게 한다
  select p.id, p.user_id, p.region_label, p.cancelled_at, public.poll_plan_json(p) as plan into v_poll
  from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.user_id = v_uid then
    return jsonb_build_object('own_poll_id', v_poll.id);
  end if;
  select * into v_course from public.courses c where c.user_id = v_uid and c.received_token = p_token for no key update;
  v_existing := found;
  if v_existing and p_replace is not true then
    return jsonb_build_object('course_id', v_course.id, 'created', false, 'replaced', false);
  end if;
  if v_poll.cancelled_at is not null then
    raise exception 'CLOSED' using errcode = '22023';
  end if;
  if v_poll.plan is null then
    raise exception 'NOT_DECIDED' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(v_poll.plan -> 'stops') s where jsonb_typeof(s -> 'lat') <> 'number' or jsonb_typeof(s -> 'lng') <> 'number') then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  if v_existing then
    -- 후기를 쓰는 중이면 기다렸다가 확인한다
    perform 1 from public.course_stops s where s.course_id = v_course.id order by s.position for update;
    if v_course.status <> 'planned' or exists (select 1 from public.reviews r join public.course_stops s on s.id = r.stop_id where s.course_id = v_course.id) then
      raise exception 'NOT_REPLACEABLE' using errcode = '22023';
    end if;
  elsif (select count(*) from public.courses c where c.user_id = v_uid) >= 200 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  if public.analyze_consume_quota(array['plan-receive:user:' || v_uid || ':d:' || to_char(now() at time zone 'Asia/Seoul', 'YYYY-MM-DD')], array[20], array[172800]) > 0 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  if v_existing then
    -- 빠지는 장소는 서랍 여유 7일을 남긴다
    perform public.drawer_hold_ended(v_uid, (select array_agg(s.place_id) from public.course_stops s where s.course_id = v_course.id and s.place_id is not null), public.drawer_course_until(v_course));
    delete from public.course_stops s where s.course_id = v_course.id;
    update public.courses c
       set title = v_poll.region_label || ' 약속', region_label = v_poll.region_label, course_date = (v_poll.plan ->> 'date')::date,
           transport = v_poll.plan ->> 'transport', total_distance_m = (v_poll.plan ->> 'total_distance_m')::integer,
           received_mark = public.poll_plan_mark(v_poll.plan), received_date = (v_poll.plan ->> 'date')::date, received_time = v_poll.plan ->> 'time', updated_at = now()
     where c.id = v_course.id;
  else
    insert into public.courses (user_id, title, region_label, course_date, transport, total_distance_m, received_token, received_mark, received_date, received_time)
    values (v_uid, v_poll.region_label || ' 약속', v_poll.region_label, (v_poll.plan ->> 'date')::date, v_poll.plan ->> 'transport',
            (v_poll.plan ->> 'total_distance_m')::integer, p_token, public.poll_plan_mark(v_poll.plan), (v_poll.plan ->> 'date')::date, v_poll.plan ->> 'time')
    returning * into v_course;
  end if;
  for v_stop in select s from jsonb_array_elements(v_poll.plan -> 'stops') with ordinality t (s, i) order by i loop
    v_place := public.received_place(v_uid, v_stop);
    insert into public.course_stops (course_id, user_id, position, slot, source, place_id, place_name, address, category, lat, lng, naver_map_url, kakao_map_url, leg_distance_m)
    select v_course.id, v_uid, v_pos, v_stop ->> 'slot', case when v_place is null then 'suggested' else 'saved' end, v_place,
           v_stop ->> 'place_name', v_stop ->> 'address', v_stop ->> 'category', (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision,
           m.naver, m.kakao, (v_stop ->> 'leg_distance_m')::integer
    from public.poll_map_links(v_stop ->> 'place_name', v_stop ->> 'address', (v_stop ->> 'lat')::double precision, (v_stop ->> 'lng')::double precision) m;
    v_pos := v_pos + 1;
  end loop;
  return jsonb_build_object('course_id', v_course.id, 'created', not v_existing, 'replaced', v_existing);
end;
$$;

-- link 에 cancelled, 담을 당시와 지금의 날짜·시간, 보낸 친구를 추가한다. p_cancels 는 plan_cancel_items 의 token, pair_id, nickname
create function public.plan_received_json(p_user uuid, p_cancels jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_agg(jsonb_build_object(
        'course_id', c.id, 'token', c.received_token, 'title', c.title, 'date', c.course_date, 'status', c.status, 'created_at', c.created_at,
        'place_name', (select s.place_name from public.course_stops s where s.course_id = c.id order by s.position limit 1),
        'stop_count', (select count(*) from public.course_stops s where s.course_id = c.id),
        'time', case when c.course_date is not null then c.received_time end, 'saved_date', c.received_date, 'saved_time', c.received_time,
        'link_date', case when not z.cancelled then x.plan -> 'date' end, 'link_time', case when not z.cancelled then x.plan -> 'time' end,
        'pair_id', coalesce(w.pair_id, y.pair_id), 'nickname', coalesce(w.nickname, y.nickname),
        'link', case when z.cancelled then 'cancelled' when x.id is null then 'closed' when x.plan is null then 'undecided' else 'open' end,
        'changed', not z.cancelled and x.plan is not null and public.poll_plan_mark(x.plan) <> c.received_mark,
        'replaceable', not z.cancelled and x.plan is not null and c.status = 'planned'
          and not exists (select 1 from public.reviews r join public.course_stops s on s.id = r.stop_id where s.course_id = c.id)
      ) order by c.created_at desc, c.id)
    from public.courses c
    left join lateral (
      select p.id, public.poll_plan_json(p) as plan from public.polls p
      where p.token = c.received_token and p.purge_at > now() and p.hidden_at is null) x on true
    cross join lateral (select c.received_cancelled_at is not null or public.plan_is_cancelled(p_user, c.received_token) as cancelled) z
    -- 연결된 친구가 보냈을 때만 그 친구의 이름
    left join lateral (
      select s.pair_id, n.nickname from public.plan_shares s join public.polls p on p.id = s.poll_id join public.friend_pairs f on f.id = s.pair_id
        join public.friend_profiles n on n.user_id = p.user_id
      where p.token = c.received_token and s.recipient_id = p_user and public.plan_share_live(s, p, f) limit 1) w on true
    left join jsonb_to_recordset(coalesce(p_cancels, '[]')) y (token text, pair_id uuid, nickname text) on y.token = c.received_token
    where c.user_id = p_user and c.received_token is not null), '[]'::jsonb);
$$;

create or replace function public.received_plans()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'received_plans: 로그인 필요' using errcode = '42501';
  end if;
  return public.plan_received_json(v_uid, (select jsonb_agg(jsonb_build_object('token', k.token, 'pair_id', k.pair_id, 'nickname', k.nickname)) from public.plan_cancel_items(v_uid) k));
end;
$$;

create or replace function public.plan_share_items(p_user uuid)
returns table (id uuid, item jsonb, mark text, fresh boolean, on_date date, sent_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with live as materialized (
    select s as share, p as poll, n.nickname, public.poll_plan_json(p) as plan
      from public.plan_shares s
      join public.polls p on p.id = s.poll_id
      join public.friend_pairs f on f.id = s.pair_id
      join public.friend_profiles n on n.user_id = p.user_id
     where s.recipient_id = p_user and s.dismissed_at is null
       -- 정하지 않은 투표는 poll_plan_json 이 null 이다. 100개를 세기 전에 거른다
       and p.decided_position is not null and public.poll_is_closed(p) and public.plan_share_live(s, p, f)
     order by s.sent_at desc limit 100),
  x as (
    select l.*, public.poll_plan_mark(l.plan) as mark, c.id as course_id, c.received_mark, c.received_date, c.received_time
      from live l left join public.courses c on c.user_id = p_user and c.received_token = (l.poll).token
     where l.plan is not null)
  select (x.share).id,
         jsonb_build_object(
           'share_id', (x.share).id, 'pair_id', (x.share).pair_id, 'nickname', x.nickname, 'token', (x.poll).token,
           'title', (x.poll).region_label || ' 약속', 'date', x.plan -> 'date', 'time', x.plan -> 'time', 'saved_date', x.received_date, 'saved_time', x.received_time, 'place_name', x.plan #> '{stops,0,place_name}',
           'stop_count', jsonb_array_length(x.plan -> 'stops'), 'course_id', x.course_id,
           'is_new', (x.share).seen_at is null and x.course_id is null,
           'changed', coalesce(x.mark <> coalesce(x.received_mark, (x.share).seen_mark), false)),
         x.mark, (x.share).seen_at is null and x.course_id is null, (x.plan ->> 'date')::date, (x.share).sent_at
    from x
$$;

-- cancelled 를 추가한다. 나머지는 20261204010000 과 같다
create or replace function public.plan_inbox(p_seen boolean default false) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_out jsonb;
  v_ids uuid[];
  v_marks text[];
  v_votes uuid[];
  v_cancels uuid[];
begin
  if v_uid is null then
    raise exception 'plan_inbox: 로그인 필요' using errcode = '42501';
  end if;
  if not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  -- 담은 코스에 취소된 것을 기록해 취소 표시를 지운 뒤에도 알 수 있게 한다. 잠긴 행은 다음에 기록한다
  if exists (select 1 from public.courses c where c.user_id = v_uid and c.received_token is not null and c.received_cancelled_at is null and public.plan_is_cancelled(v_uid, c.received_token)) then
    perform 1 from auth.users u where u.id = v_uid for key share skip locked;
    if found then
      update public.courses c set received_cancelled_at = now() where c.id in (
        select x.id from public.courses x
         where x.user_id = v_uid and x.received_token is not null and x.received_cancelled_at is null and public.plan_is_cancelled(v_uid, x.received_token)
         for no key update skip locked);
    end if;
  end if;
  -- 정하는 중에도 같은 투표가 votes 와 shares 에 함께 보이지 않고, 취소 표시를 한 번만 계산하도록 한 문장에서 읽는다
  with i as materialized (select * from public.plan_share_items(v_uid)),
       v as materialized (select * from public.plan_vote_items(v_uid)),
       k as materialized (select * from public.plan_cancel_items(v_uid)),
       fresh as (select * from i where i.fresh and (i.on_date is null or i.on_date >= public.drawer_today()))
  select jsonb_build_object(
           'plans', public.plan_received_json(v_uid, (select jsonb_agg(jsonb_build_object('token', k.token, 'pair_id', k.pair_id, 'nickname', k.nickname)) from k)),
           'shares', coalesce((select jsonb_agg(i.item order by i.sent_at desc, i.id) from i), '[]'),
           'votes', coalesce((select jsonb_agg(v.item order by v.sent_at desc, v.id) from v), '[]'),
           'cancelled', coalesce((select jsonb_agg(k.item order by k.created_at desc, k.id) from k), '[]'),
           'summary', jsonb_build_object('new_count', (select count(*) from fresh),
             'next', (select f.item from fresh f order by f.on_date nulls last, f.sent_at, f.id limit 1))),
         (select array_agg(i.id order by i.id) from i), (select array_agg(i.mark order by i.id) from i), (select array_agg(v.id) from v), (select array_agg(k.id) from k)
    into v_out, v_ids, v_marks, v_votes, v_cancels;
  if p_seen and (v_ids is not null or v_votes is not null or v_cancels is not null) then
    perform 1 from auth.users u where u.id = v_uid for key share;
    update public.plan_shares s set seen_at = coalesce(s.seen_at, clock_timestamp()), seen_mark = y.mark
      from (select x.id, m.mark from public.plan_shares x join unnest(v_ids, v_marks) m (id, mark) on m.id = x.id
             where x.recipient_id = v_uid and x.seen_mark is distinct from m.mark for update of x skip locked) y
     where s.id = y.id;
    update public.plan_shares s set vote_seen_at = clock_timestamp()
      from (select x.id from public.plan_shares x where x.id = any (v_votes) and x.recipient_id = v_uid and x.vote_seen_at is null for update of x skip locked) y
     where s.id = y.id;
    update public.plan_cancels t set seen_at = clock_timestamp()
      from (select x.id from public.plan_cancels x where x.id = any (v_cancels) and x.recipient_id = v_uid and x.seen_at is null for update of x skip locked) y
     where t.id = y.id;
  end if;
  return v_out;
end;
$$;

-- 취소 표시의 id 도 받는다
create or replace function public.plan_dismiss(p_share_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  update public.plan_shares s set dismissed_at = coalesce(s.dismissed_at, clock_timestamp()) where s.id = p_share_id and s.recipient_id = v_uid;
  if found then
    return;
  end if;
  update public.plan_cancels t set dismissed_at = coalesce(t.dismissed_at, clock_timestamp()) where t.id = p_share_id and t.recipient_id = v_uid and t.expires_at > now();
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
end;
$$;

-- 8. 알림 ------------------------------------------------------------------------
-- 방금 취소하거나 지운 약속을 알릴 기기. 이름과 날짜는 돌려주지 않는다. 시각과 조건은 plan_push_claim 과 같고 하루 한도는 따로 센다
create function public.plan_cancel_push_claim(p_user uuid, p_poll_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_local constant timestamp := public.friend_now() at time zone 'Asia/Seoul';
  v_day constant text := to_char(v_local, 'YYYY-MM-DD');
  v_ttl constant integer := least(10800, extract(epoch from v_local::date + time '22:00' - v_local))::integer;
  v_out jsonb := '[]';
  x public.plan_cancels;
begin
  for x in
    select t.* from public.plan_cancels t
     where t.sender_id = p_user and t.poll_id = p_poll_id and t.pair_id is not null and t.push_at is null and t.created_at > clock_timestamp() - interval '2 minutes'
     order by t.recipient_id for update of t skip locked
  loop
    update public.plan_cancels t set push_at = clock_timestamp() where t.id = x.id;
    continue when v_local::time < time '08:00' or v_local::time >= time '22:00' or x.seen_at is not null or x.dismissed_at is not null;
    continue when not exists (select 1 from public.plan_cancel_items(x.recipient_id) i where i.id = x.id)
      or not exists (select 1 from public.friend_pairs f where f.id = x.pair_id and not (case when f.user_a = x.recipient_id then f.alert_off_a else f.alert_off_b end))
      or public.friend_is_paused(x.recipient_id) or not public.friend_is_active(x.recipient_id)
      or not exists (select 1 from public.friend_push_tokens t where t.user_id = x.recipient_id and t.updated_at >= public.friend_now() - interval '60 days');
    continue when public.analyze_consume_quota(array['plan-cancel-push:to:' || x.recipient_id || ':d:' || v_day, 'plan-cancel-push:pair:' || x.pair_id || ':' || x.recipient_id || ':d:' || v_day], array[5, 2], array[172800, 172800]) > 0;
    select v_out || coalesce(jsonb_agg(jsonb_build_object('token', t.token, 'ttl', v_ttl, 'at', public.friend_now())), '[]') into v_out
      from public.friend_push_tokens t where t.user_id = x.recipient_id and t.updated_at >= public.friend_now() - interval '60 days';
  end loop;
  return v_out;
end;
$$;

-- 9. 응답 -------------------------------------------------------------------------
-- plan_time, direct, cancelled_at, cancelled_position, linked_course_id 를 추가한다
create or replace function public.poll_owner_json(p public.polls)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'token', p.token, 'region', p.region_label, 'date', p.poll_date, 'kind', p.kind,
    'plan_date', public.poll_plan_date(p), 'plan_date_max', public.poll_plan_date_max(p),
    'plan_time', p.plan_time, 'direct', p.direct, 'cancelled_at', p.cancelled_at, 'cancelled_position', p.cancelled_position,
    'created_at', p.created_at, 'closes_at', p.closes_at, 'purge_at', p.purge_at,
    'closed', public.poll_is_closed(p), 'decided', p.decided_position, 'hidden', p.hidden_at is not null,
    'can_reopen', p.hidden_at is not null and p.reopened_at is null, 'removed', p.removed_count,
    'course_id', case when p.course_id is not null and public.poll_course_json(p) is not null then p.course_id end,
    'linked_course_id', p.linked_course_id,
    'sent_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and not s.sent_voting and public.plan_share_live(s, p, f)),
    'vote_pair_ids', (select coalesce(jsonb_agg(s.pair_id order by s.sent_at, s.pair_id), '[]'::jsonb)
                      from public.plan_shares s join public.friend_pairs f on f.id = s.pair_id
                      where s.poll_id = p.id and s.sent_voting and public.plan_share_live(s, p, f)),
    'voters', (select count(*) from public.poll_voters v where v.poll_id = p.id),
    'options', public.poll_options_json(p.id, true, true));
$$;

-- plan_time, direct, cancelled 를 추가한다. 취소한 약속은 장소, 지역, 날짜를 넣지 않는다
create or replace function public.poll_public_view(p_token text, p_voter_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_poll public.polls;
  v_mine jsonb;
  v_show boolean;
begin
  select * into v_poll from public.polls p where p.token = p_token and p.purge_at > now() and p.hidden_at is null;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_poll.cancelled_at is not null then
    return jsonb_build_object(
      'cancelled', true, 'direct', v_poll.direct, 'region', '', 'date', null, 'kind', null, 'plan_date', null, 'plan_time', null, 'closes_at', null, 'closed', true,
      'decided', null, 'my_votes', '[]'::jsonb, 'removed', 0, 'course', null, 'voters', null, 'options', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(v.position order by v.position), '[]'::jsonb) into v_mine
  from public.poll_votes v where v.poll_id = v_poll.id and v.voter_key = p_voter_key;
  v_show := public.poll_is_closed(v_poll) or v_mine <> '[]'::jsonb;
  return jsonb_build_object(
    'region', v_poll.region_label, 'date', public.poll_plan_date(v_poll), 'kind', v_poll.kind,
    'plan_date', case when v_poll.decided_position is not null and public.poll_is_closed(v_poll) then public.poll_plan_date(v_poll) end,
    'plan_time', case when v_poll.decided_position is not null and public.poll_is_closed(v_poll) then v_poll.plan_time end,
    'cancelled', false, 'direct', v_poll.direct,
    'closes_at', v_poll.closes_at, 'closed', public.poll_is_closed(v_poll), 'decided', v_poll.decided_position,
    'my_votes', v_mine, 'removed', v_poll.removed_count,
    'course', public.poll_course_json(v_poll),
    'voters', case when v_show then (select count(*) from public.poll_voters x where x.poll_id = v_poll.id) end,
    'options', public.poll_options_json(v_poll.id, v_show, false));
end;
$$;

-- 10. 약속과 코스의 짝 -----------------------------------------------------------------
-- linked_course_id 는 이 약속에서 만든 내 코스다. 붙이면 저절로 기록하고, 나만 저장한 코스는 link_poll_course 로 기록한다.
-- 공개와 날짜에는 관계없다. 떼거나 보이지 않게 되어도 남고, 정한 곳이 바뀌거나 비거나 코스를 지우면 빈다
create function public.poll_course_linked() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.decided_position is distinct from old.decided_position or new.reopened_at is distinct from old.reopened_at then
    new.linked_course_id := null;
  elsif new.course_id is not null and new.course_id is distinct from old.course_id then
    new.linked_course_id := new.course_id;
  end if;
  return new;
end;
$$;
-- 이름 순서로 polls_course_unlink 다음에 실행된다
create trigger polls_linked_course before update on public.polls
  for each row when ((old.decided_position, old.reopened_at, old.course_id) is distinct from (new.decided_position, new.reopened_at, new.course_id))
  execute function public.poll_course_linked();

-- 다른 날의 약속에 붙은 코스를 붙이면 코스 날짜가 바뀌고 이후 두 약속의 날짜가 함께 바뀐다. 잠그는 것은 set_poll_course 의 drawer_rows_lock 이 맡는다
create function public.poll_course_taken() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.polls x where x.course_id = new.course_id and x.id <> new.id and x.purge_at > now()
              and public.poll_plan_date(x) <> public.poll_plan_date(new)) then
    raise exception 'BAD_REQUEST' using errcode = '22023', detail = 'OTHER_PLAN';
  end if;
  return new;
end;
$$;
create trigger polls_course_taken before update on public.polls
  for each row when (new.course_id is not null and new.course_id is distinct from old.course_id) execute function public.poll_course_taken();

-- p_course_id null = 연결 해제. 잠그는 순서는 set_poll_course 와 같다
create function public.link_poll_course(p_poll_id uuid, p_course_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_poll public.polls;
begin
  perform 1 from auth.users u where u.id = v_uid for key share;
  if v_uid is null or not public.friend_is_active(v_uid) then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if p_course_id is not null then
    perform public.drawer_rows_lock(v_uid);
    perform 1 from public.courses c where c.id = p_course_id and c.user_id = v_uid and c.received_token is null for key share;
    if not found then
      raise exception 'NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;
  select * into v_poll from public.polls p where p.id = p_poll_id and p.user_id = v_uid and p.purge_at > now() for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_course_id is not null and (v_poll.decided_position is null or not public.poll_is_closed(v_poll) or (v_poll.course_id is not null and v_poll.course_id <> p_course_id)
     or exists (select 1 from public.polls x where x.user_id = v_uid and x.id <> p_poll_id and x.purge_at > now() and p_course_id in (x.course_id, x.linked_course_id))) then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  update public.polls p set linked_course_id = case when p_course_id is null then p.course_id else p_course_id end where p.id = p_poll_id returning * into v_poll;
  return public.poll_owner_json(v_poll);
end;
$$;

-- 11. 권한 -----------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (array[
      'poll_plan_time_check', 'poll_category_kind', 'poll_stop_slot', 'poll_course_linked', 'poll_course_taken', 'link_poll_course', 'set_poll_when', 'poll_plan_json', 'poll_plan_mark', 'plan_share_live', 'plan_cancel_record', 'poll_direct_forgot', 'poll_plan_cancelled',
      'plan_cancels_forget', 'plan_cancels_forget_place', 'plan_received_json', 'plan_share_sweep', 'purge_expired_polls', 'plan_is_cancelled', 'plan_cancel_items', 'cancel_plan', 'close_poll', 'plan_region', 'create_plan',
      'save_received_course', 'received_plans', 'plan_share_items', 'plan_inbox', 'plan_dismiss', 'plan_cancel_push_claim', 'poll_owner_json', 'poll_public_view']) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname in ('set_poll_when', 'link_poll_course', 'cancel_plan', 'close_poll', 'create_plan', 'save_received_course', 'received_plans', 'plan_inbox', 'plan_dismiss') then
      execute format('grant execute on function %s to authenticated', r.sig);
    elsif r.proname in ('purge_expired_polls', 'plan_cancel_push_claim', 'poll_public_view') then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
  end loop;
end $$;
