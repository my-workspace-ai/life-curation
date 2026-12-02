-- 친구 연결과 둘 다 찜한 곳 (설계·위협 모델 docs/product/friends-overlap.md, API 명세 docs/api-contract.md "친구")
-- 1. 원본 posts·places RLS는 그대로 본인만. 친구에게서 온 값은 이름(nickname)뿐이고 겹친 곳은 요청한 회원 자신의 장소 행으로 돌려준다.
-- 2. 테이블은 앱 역할·service_role 모두 직접 접근할 수 없다. security definer RPC만 사용한다.
-- 3. 떠보기를 줄이는 상한은 friend_limit 한곳에 있다. 첫 연결 뒤에는 저장할 때의 비교(20261202230000)와 주 1회 비교가 주 상한을 함께 사용한다.
--    연결을 끊었다 이어도, 장소를 지웠다 다시 저장해도 상한을 다시 주지 않는다 (friend_reveals).
-- 오류: 없음·권한 없음·만료·차단 = P0002 'NOT_FOUND'(구분하지 않는다), 입력 = 22023 'BAD_REQUEST',
--       22023 'NICKNAME_REQUIRED'·'LIMIT_EXCEEDED'·'HIDE_LIMIT', 비로그인·정지·탈퇴·익명 = 42501.

-- 1. 테이블 ------------------------------------------------------------------------
create table public.friend_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  nickname text not null,                          -- 친구에게 보이는 이름. 카카오 이름을 사용하지 않는다
  paused boolean not null default false,           -- true면 겹친 곳을 양쪽 모두 숨기고 비교하지 않는다
  hidden_until timestamptz,                        -- 다시 켜도 다음 월요일까지는 숨긴다 (켜서 본인만 보고 다시 끄는 반복을 막는다)
  updated_at timestamptz not null default now()
);

create table public.friend_invites (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null references auth.users (id) on delete cascade,
  code_hash bytea not null unique,                 -- 코드 원문은 저장하지 않는다
  status text not null default 'open' check (status in ('open', 'accepted', 'closed')),
  acceptor_id uuid references auth.users (id) on delete cascade,
  check_code text check (check_code ~ '^[0-9]{4}$'), -- 수락한 사람에게만 보인다. 초대한 사람이 받아 적어 확정한다
  attempts smallint not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check ((status = 'accepted') <= (acceptor_id is not null and check_code is not null))
);
create index friend_invites_inviter_idx on public.friend_invites (inviter_id, created_at);
create index friend_invites_created_idx on public.friend_invites (created_at);
create index friend_invites_acceptor_idx on public.friend_invites (acceptor_id) where acceptor_id is not null;

-- 회원 두 명에 한 행. 해제해도 행을 남겨 다시 연결할 때 첫 비교를 또 주지 않는다 (180일 뒤 지운다)
create table public.friend_pairs (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references auth.users (id) on delete cascade,
  user_b uuid not null references auth.users (id) on delete cascade,
  active boolean not null default true,
  requested_at timestamptz not null,               -- 초대를 만든 시각. 첫 비교는 이보다 먼저 저장한 곳만
  accepted_at timestamptz not null,
  connected_at timestamptz not null default now(),
  ended_at timestamptz,
  name_a text,                                     -- 끊긴 때의 이름. 그 뒤에 바꾼 이름을 상대에게 보이지 않는다
  name_b text,
  last_batch_week date,                            -- 마지막으로 비교한 주의 월요일 (한국 시간)
  batch_try_week date,                             -- 시간 안에 끝내지 못한 비교의 주(첫 비교는 처음 시도한 주), 시도한 수, 마지막 시도 시각. 끝내면 비운다
  batch_tries smallint not null default 0,
  batch_tried_at timestamptz,
  batch_used_a smallint not null default 0,        -- 끝내지 못한 비교에서 이미 비교에 넣은 수. 첫 비교는 주가 바뀌거나 다시 연결해도 이어서 센다
  batch_used_b smallint not null default 0,
  seen_a date,                                     -- 각자 겹친 곳을 마지막으로 연 주. 겹친 수는 이 주까지 열린 것만 센다
  seen_b date,
  alert_off_a boolean not null default false,      -- 각자 이 친구의 겹침 알림을 끈다 (상대에게 보이지 않는다)
  alert_off_b boolean not null default false,
  unique (user_a, user_b),
  check (user_a < user_b)
);
create index friend_pairs_b_idx on public.friend_pairs (user_b);
create index friend_pairs_ended_idx on public.friend_pairs (ended_at) where not active;

create table public.friend_blocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  blocked_user_id uuid not null references auth.users (id) on delete cascade,
  nickname text not null,
  created_at timestamptz not null default now(),
  unique (user_id, blocked_user_id),
  check (user_id <> blocked_user_id)
);

-- 비교에서 뺀 가게. 같은 가게를 다시 저장해도 빠지도록 장소 id가 아니라 이름 키·좌표를 저장한다 (가게마다 키 1~3행)
create table public.friend_hidden_places (
  user_id uuid not null references auth.users (id) on delete cascade,
  key text not null,
  lat double precision,                            -- null = 좌표가 없거나 유효하지 않은 저장. 이름 키가 같으면 거리와 관계없이 숨긴다
  lng double precision,
  until timestamptz,                               -- null = 계속 숨김. 다시 넣으면 다음 월요일까지만 숨긴다
  unique nulls not distinct (user_id, key, lat, lng),
  check ((lat is null) = (lng is null)),
  check (lat is null or (lat between -90 and 90 and lng between -180 and 180)) -- NaN·Infinity도 거절한다
);

-- 이 연결에서 비교에 넣은 장소와 그때의 이름 키 (키가 같은 장소만 같은 가게인지 판정한다).
-- 장소 id는 외래 키가 아니다. 두 회원의 삭제와 탈퇴가 같은 행을 다른 순서로 잠가 교착하기 때문이다. 장소를 지우면 friend_place_changed가 지운다
create table public.friend_compared (
  pair_id uuid not null references public.friend_pairs (id) on delete cascade,
  place_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  k text not null,                                 -- friend_name_key(이름)
  b text not null,                                 -- friend_name_key(friend_base_name(이름))
  primary key (pair_id, place_id)
);
create index friend_compared_place_idx on public.friend_compared (place_id);

-- 이름 키가 같은 쌍의 판정 결과. 같은 쌍을 매주 다시 판정하지 않는다
create table public.friend_judged (
  pair_id uuid not null references public.friend_pairs (id) on delete cascade,
  place_a uuid not null,
  place_b uuid not null,
  same boolean not null,
  seen date,                                       -- 숨겼거나 고쳐서 열지 못한 것을 확인한 주. 다음에는 뒤로 미룬다
  primary key (pair_id, place_a, place_b)
);
create index friend_judged_a_idx on public.friend_judged (place_a);
create index friend_judged_b_idx on public.friend_judged (place_b);

-- 드러난 겹친 곳. 어느 한쪽이 장소를 지우면 함께 지운다 (friend_place_changed). 조회는 항상 places와 조인한다
create table public.friend_matches (
  pair_id uuid not null references public.friend_pairs (id) on delete cascade,
  place_a uuid not null,
  place_b uuid not null,
  week date not null,                              -- 열린 주의 월요일
  source text not null default 'batch' check (source in ('batch', 'save')),
  saver uuid,                                      -- source = 'save'일 때 나중에 저장한 회원
  instant boolean not null default true,           -- saver가 shared_at 전에 볼 수 있는지
  shared_at timestamptz not null default now(),    -- 이때부터 양쪽에 보인다. 저장 시각이 아니라 저녁 알림 시각이다
  noticed_at timestamptz,                          -- saver에게 안내를 보여 준 시각
  primary key (pair_id, place_a, place_b),
  check ((source = 'save') = (saver is not null))
);
create index friend_matches_evening_idx on public.friend_matches (shared_at) where source = 'save';
create index friend_matches_a_idx on public.friend_matches (place_a);
create index friend_matches_b_idx on public.friend_matches (place_b);

-- 지금까지 열린 기록. 장소를 지우거나 연결을 끊어도 남아 상한과 "한 번만"이 초기화되지 않는다 (연결 기록과 함께 180일 뒤 지운다).
-- 이름은 연결마다 다른 해시, 좌표는 약 100m 단위로만 저장한다. 장소 id는 외래 키가 아니다 (지운 장소의 id도 남긴다)
create table public.friend_reveals (
  id bigint generated always as identity primary key,
  pair_id uuid not null references public.friend_pairs (id) on delete cascade,
  kind text not null check (kind in ('first', 'batch', 'save')),
  day date not null,
  week date not null,
  place_a uuid not null,
  place_b uuid not null,
  saver uuid,
  saver_place uuid,
  instant boolean not null default false,
  shared_at timestamptz,                           -- 저장할 때 열린 곳이 친구에게 보이는 시각
  evaded boolean not null default false,           -- 바로 본 뒤 친구에게 보이기 전에 감추거나 지우거나 고친 적이 있다. 되돌려도 남는다
  keys bytea[] not null,
  lat double precision not null,
  lng double precision not null
);
create index friend_reveals_pair_idx on public.friend_reveals (pair_id, week);
create index friend_reveals_saver_idx on public.friend_reveals (saver) where instant;
create index friend_reveals_saver_place_idx on public.friend_reveals (saver_place) where instant;

-- 서버 분석 결과에 있던 장소인지 확인하는 해시 (게시물 키·이름·주소·좌표). 회원·원문이 없다
create table public.friend_place_evidence (hash bytea primary key);

do $$
declare t text;
begin
  foreach t in array array['friend_profiles', 'friend_invites', 'friend_pairs', 'friend_blocks', 'friend_hidden_places', 'friend_compared', 'friend_judged', 'friend_matches', 'friend_reveals', 'friend_place_evidence'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- 좌표가 유한하고 범위 안인지. save_analysis는 회원이 직접 부를 수 있고 좌표 범위를 검사하지 않는다 (NaN은 어떤 값보다 크다고 비교되어 false)
create function public.friend_valid_point(p_lat double precision, p_lng double precision) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_lat between -90 and 90 and p_lng between -180 and 180, false)
$$;

-- 2. 서버 분석 증거 --------------------------------------------------------------------
-- analyze_cache는 service_role만 저장한다. 저장할 때마다 장소의 해시를 남겨 캐시가 만료된 뒤에도 확인한다.
create function public.friend_evidence_hash(p_key text, p_name text, p_address text, p_lat double precision, p_lng double precision)
returns bytea language sql immutable set search_path = '' as $$
  select sha256(convert_to(p_key || E'\x1f' || p_name || E'\x1f' || coalesce(p_address, '') || E'\x1f' || p_lat::text || E'\x1f' || p_lng::text, 'UTF8'))
$$;

-- 장소 하나의 형식이 이상해도 나머지를 기록하고 호출한 쪽을 막지 않는다
create function public.friend_add_evidence(p_key text, p_payload jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if jsonb_typeof(p_payload -> 'places') is distinct from 'array' then return; end if;
  for v in select * from jsonb_array_elements(p_payload -> 'places') loop
    begin
      if jsonb_typeof(v) = 'object' and jsonb_typeof(v -> 'place_name') = 'string'
         and jsonb_typeof(v -> 'lat') = 'number' and jsonb_typeof(v -> 'lng') = 'number'
         and public.friend_valid_point((v ->> 'lat')::double precision, (v ->> 'lng')::double precision) then
        insert into public.friend_place_evidence (hash)
        values (public.friend_evidence_hash(p_key, v ->> 'place_name', v ->> 'address', (v ->> 'lat')::double precision, (v ->> 'lng')::double precision))
        on conflict do nothing;
      end if;
    exception when others then
      raise warning 'friend_evidence: %', sqlstate;
    end;
  end loop;
end;
$$;

create function public.friend_evidence_from_cache()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.friend_add_evidence(new.key, new.payload);
  return null;
end;
$$;
create trigger friend_evidence_from_cache
  after insert or update of payload on public.analyze_cache
  for each row execute function public.friend_evidence_from_cache();

do $$ begin perform public.friend_add_evidence(c.key, c.payload) from public.analyze_cache c; end $$;

-- 3. 같은 가게 판정 ---------------------------------------------------------------------
create function public.friend_name_key(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(lower(normalize(coalesce(p, ''), NFKC)), '[^0-9a-z+가-힣ㄱ-ㅎㅏ-ㅣぁ-ヿ一-龥]+', '', 'g')
$$;

-- 기호까지 비교하는 이름 ("A&B"와 "AB", "1/2"과 "12"를 구분한다). 띄어쓰기와 양 끝의 문장 부호만 지우고 숫자 사이의 띄어쓰기는 남긴다
create function public.friend_name_sig(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(regexp_replace(regexp_replace(lower(normalize(coalesce(p, ''), NFKC)), '([0-9])\s+(?=[0-9])', '\1_', 'g'), '\s+', '', 'g'),
    '^[!?~.,''"‘’“”]+|[!?~.,''"‘’“”]+$', '', 'g')
$$;

-- 동네·업종·흔한 말만으로 된 이름인지 ("성수 카페", "소품샵", "wine bar")
create function public.friend_is_generic(p_key text) returns boolean language sql immutable set search_path = '' as $$
  select p_key ~ ('^(?:(?:서울|성수|서울숲|뚝섬|건대|강남|역삼|선릉|삼성|코엑스|압구정|신사|가로수길|청담|도산|도산공원|논현|서초|방배|잠실|석촌|송파|송리단길|문정|홍대|연남|합정|상수|망원|망리단길|신촌|이대|을지로|힙지로|명동|종로|광화문|서촌|북촌|안국|익선|삼청|혜화|대학로|동대문|신당|이태원|경리단길|한남|용산|신용산|용리단길|해방촌|여의도|영등포|문래|마포|공덕|구로|가산|목동|마곡|노원|수유|왕십리|성신여대|성북|판교|분당|정자|수원|행궁|행리단길|광교|동탄|일산|하남|인천|송도|부천|안양|부산|서면|전포|해운대|해리단길|광안리|남포|기장|대구|동성로|대전|광주|전주|울산|강릉|속초|양양|춘천|제주|애월|경주|황리단길|여수|더현대|현대백화점|신세계백화점|신세계|롯데백화점|롯데월드몰|롯데월드타워|스타필드|아이파크몰|타임스퀘어)(?:동|역|구|시|길|점|도)?'
    || '|seoul|seongsu|hongdae|gangnam|hannam|itaewon|yeonnam|jamsil|busan|jeju|korea|korean'
    || '|카페|커피|커피숍|커피집|찻집|다방|티룸|디저트|케이크|빵|빵집|베이커리|도넛|베이글|소금빵|크로플|와플|아이스크림|젤라또|빙수|식당|밥|밥집|맛집|음식점|한식|중식|일식|양식|분식|분식집|백반|백반집|국밥|국밥집|국수|국수집|칼국수|냉면|우동|라멘|라면|돈까스|돈가스|덮밥|초밥|스시|오마카세|이자카야|횟집|회|해산물|고깃집|고기집|고기|삼겹살|갈비|곱창|막창|닭갈비|닭발|치킨|통닭|치맥|피자|파스타|버거|햄버거|수제버거|샌드위치|샐러드|브런치|타코|쌀국수|마라탕|훠궈|떡볶이|떡집|김밥|만두|족발|보쌈|술집|호프|맥주|맥주집|수제맥주|포차|포장마차|실내포차|주점|와인|와인바|칵테일|칵테일바|위스키|위스키바|바|펍|라운지|클럽|노래방|소품샵|소품|편집샵|편집숍|쇼룸|옷가게|빈티지|빈티지샵|문구점|꽃집|서점|책방|독립서점|만화카페|보드게임|보드게임카페|방탈출|방탈출카페|피시방|pc방|스튜디오|사진관|셀프사진관|네컷사진|포토부스|포토존|공방|원데이클래스|미용실|헤어샵|네일|네일샵|마사지|스파|찜질방|사우나|헬스장|필라테스|요가|편의점|마트|슈퍼|약국|병원|은행|시장|전통시장|푸드트럭|푸드코트|야시장|플리마켓|팝업|팝업스토어|전시|전시회|전시장|갤러리|미술관|박물관|공원|산책로|놀이터|전망대|루프탑|테라스|주차장|화장실|호텔|모텔|펜션|게스트하우스|한옥|한옥카페|루프탑카페|애견카페|고양이카페|북카페|대형카페|감성카페|디저트카페|브런치카페|베이커리카페|가게|매장|스토어|샵|숍|집|레스토랑|비스트로|다이닝|키친|하우스|맛있는|맛난|예쁜|분위기좋은|감성|핫플|핫플레이스|신상|근처|골목|본점|the|a|my|our|and|of|in|at|cafe|caffe|coffee|coffeeshop|espresso|espressobar|roastery|roasters|tea|tearoom|teahouse|dessert|cake|bakery|bread|bagel|donut|gelato|icecream|brunch|restaurant|diner|dining|bistro|kitchen|table|food|foodtruck|pasta|pizza|burger|taco|tacos|sushi|ramen|izakaya|omakase|bbq|chicken|bar|winebar|wine|cocktail|cocktailbar|whisky|whiskey|beer|pub|lounge|club|rooftop|store|shop|showroom|select|selectshop|vintage|bookstore|books|book|flower|studio|photo|photobooth|gallery|museum|exhibition|market|fleamarket|park|garden|hotel|hostel|guesthouse|house|home|room|place|space|popup|popupstore)+$')
$$;

-- 이름 끝의 지점 표기를 뗀 이름. 확실한 표기(본점, ○○역점, 아는 동네 + 점)만 뗀다. "정육점" 같은 업종과 "2호점"은 떼지 않는다
create function public.friend_base_name(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(btrim(normalize(coalesce(p, ''), NFKC)),
    '\s+(본점|직영점|[가-힣]{2,6}역점|(서울|성수|서울숲|뚝섬|건대|강남|역삼|선릉|삼성|코엑스|압구정|신사|가로수길|청담|도산|논현|서초|방배|잠실|송파|송리단길|문정|홍대|연남|합정|상수|망원|신촌|이대|을지로|명동|종로|광화문|서촌|북촌|안국|익선|삼청|혜화|대학로|동대문|이태원|한남|용산|용리단길|해방촌|여의도|영등포|문래|마포|공덕|구로|가산|목동|마곡|노원|수유|왕십리|성신여대|판교|분당|정자|수원|행궁동|광교|동탄|일산|하남|인천|송도|부천|안양|부산|서면|전포|해운대|광안리|남포|기장|대구|동성로|대전|광주|전주|울산|강릉|속초|양양|춘천|제주|애월|경주|여수)점)$', '')
$$;

-- 숨기기에 사용하는 이름 키. 판정에 사용하는 키를 모두 포함하고 "○○점"은 종류와 관계없이 뗀 키도 넣는다
create function public.friend_hide_keys(p text) returns text[] language sql immutable set search_path = '' as $$
  select array[public.friend_name_key(p), public.friend_name_key(public.friend_base_name(p)),
               public.friend_name_key(regexp_replace(btrim(normalize(coalesce(p, ''), NFKC)), '\s+\S+점$', ''))]
$$;

-- 주소의 도로명 + 건물 번호 ("왕십리로 83", "강남대로102길 30"). 확실하지 않으면 null
create function public.friend_road_no(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(m[1], '\s', '', 'g') || ' ' || m[2]
    from regexp_match(normalize(coalesce(p, ''), NFKC), '([가-힣0-9]+(?:로|길)(?:\s*[0-9]+(?:번|[가-힣])?길)?)\s+(?:지하\s*)?([0-9]+(?:-[0-9]+)?)(?![0-9가-힣-])') m
$$;

-- 유효하지 않은 좌표는 무한히 멀다. 소수점 7자리(약 1cm)로 맞춰 아주 작은 수의 언더플로(22003)도 막는다
create function public.friend_distance_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select case when lat1 between -90 and 90 and lng1 between -180 and 180 and lat2 between -90 and 90 and lng2 between -180 and 180 then
    111320 * sqrt(power((round(lat1 * 1e7) - round(lat2 * 1e7)) / 1e7, 2)
                + power((round(lng1 * 1e7) - round(lng2 * 1e7)) / 1e7 * cos(radians((round(lat1 * 1e7) + round(lat2 * 1e7)) / 2e7)), 2))
    else 'Infinity' end
$$;

-- 확실할 때만 true. 이름이 기호까지 같고(지점 표기 포함) 도로명 번호도 같으면 80m 안, 번호를 모르면 50m 안, 한쪽만 지점 표기가 있으면 40m 안.
-- 도로명 번호가 둘 다 있는데 다르면 다른 곳. 지점을 적지 않은 체인은 도로명 번호가 같고 20m 안이어야 한다.
create function public.friend_same_place(
  p_name1 text, p_addr1 text, p_lat1 double precision, p_lng1 double precision,
  p_name2 text, p_addr2 text, p_lat2 double precision, p_lng2 double precision
) returns boolean language plpgsql immutable cost 1000 set search_path = '' as $$
declare
  v_bad constant text := U&'[\0001-\001F\007F-\009F\00AD\034F\061C\115F\1160\17B4\17B5\180B-\180F\200B-\200F\202A-\202E\2060-\206F\3164\FE00-\FE0F\FEFF\FFA0]';
  v_unknown constant text := '[^ -~가-힣ㄱ-ㅎㅏ-ㅣぁ-ヿ一-龥·‘’“”…–—]';
  -- 세 글자 이상이면 이름 어디에 있어도, 두 글자면 이름 앞에 있을 때 체인으로 본다
  v_chains constant text[] := array['스타벅스', 'starbucks', '투썸', 'twosome', '이디야', 'ediya', '메가커피', '메가mgc커피', 'megacoffee', '컴포즈커피', 'composecoffee', '빽다방', '할리스', 'hollys', '파스쿠찌', '폴바셋', 'paulbassett', '블루보틀', 'bluebottle', '맥도날드', 'mcdonald', '버거킹', 'burgerking', '롯데리아', 'lotteria', '맘스터치', 'kfc', '서브웨이', 'subway', '쉐이크쉑', 'shakeshack', '파이브가이즈', 'fiveguys', '파리바게뜨', 'parisbaguette', '뚜레쥬르', 'touslesjours', '던킨', 'dunkin', '배스킨라빈스', 'baskinrobbins', '크리스피크림', '올리브영', 'oliveyoung', '다이소', 'daiso', 'gs25', 'cu', '세븐일레븐', '7eleven', 'seveneleven', '이마트24', 'emart24', '미니스톱', '교촌치킨', 'bhc', 'bbq', '굽네', '푸라닭', '노브랜드', '본죽', '역전할머니맥주', '성심당', '런던베이글뮤지엄', 'londonbagelmuseum', '노티드', 'knotted', '아우어베이커리', '누데이크', 'nudake', '젠틀몬스터', 'gentlemonster', '탬버린즈', 'tamburins', '아더에러', 'adererror', '무신사', 'musinsa', '공차', 'gongcha', '매머드', '더벤티', '커피빈', 'coffeebean', '엔제리너스', '탐앤', '설빙', 'sulbing', '감성커피', '하삼동커피', '명륜진사갈비', '새마을식당', '홍콩반점', '한신포차', '본도시락', '한솥', '김밥천국', '이삭토스트', '에그드랍', 'eggdrop', '샤브올데이', '애슐리', '빕스', '아웃백', 'outback',
    '인생네컷', 'life4cuts', '포토이즘', 'photoism', '하루필름', 'harufilm', '포토그레이', 'photogray', '셀픽스', 'selfix', '모노맨션', '돈룩업', '비룸', '포토시그니처', '플랜비스튜디오', '아트박스', 'artbox', '버터', '모던하우스', '교보문고', '영풍문고', '알라딘', '핫트랙스', '유니클로', 'uniqlo', '자라', 'zara', '에잇세컨즈', '스파오', 'spao', '탑텐', '나이키', 'nike', '아디다스', 'adidas', '뉴발란스', 'newbalance', '에이비씨마트', 'abcmart', '시코르', '이니스프리', 'innisfree', '오설록', 'osulloc', '이솝', 'aesop', '러쉬', '논픽션', 'nonfiction', '이케아', '자주', '무인양품', 'muji', '카카오프렌즈', '라인프렌즈', '마뗑킴', 'matinkim', '마리떼', '커버낫', '디스이즈네버댓', 'thisisneverthat', '이미스', '코인노래', '메가박스', 'cgv', '롯데시네마'];
  k1 text; k2 text; b1 text; b2 text; n1 text; n2 text; r1 text; r2 text; d double precision;
begin
  -- 좌표 범위를 먼저 확인한 뒤에만 계산한다 (Infinity 등은 뺄셈에서 22003)
  if not public.friend_valid_point(p_lat1, p_lng1) or not public.friend_valid_point(p_lat2, p_lng2) then return false; end if;
  if abs(p_lat1 - p_lat2) > 0.0008 or abs(p_lng1 - p_lng2) > 0.0012 then return false; end if;
  if p_name1 ~ v_bad or p_name2 ~ v_bad then return false; end if;
  -- 이름 키에서 지워지는 문자(키릴, 강세 문자, 그림 문자 등)가 있으면 비교하지 않는다
  if normalize(p_name1, NFKC) ~ v_unknown or normalize(p_name2, NFKC) ~ v_unknown then return false; end if;
  d := public.friend_distance_m(p_lat1, p_lng1, p_lat2, p_lng2);
  if d > 80 then return false; end if;
  n1 := public.friend_base_name(p_name1);
  n2 := public.friend_base_name(p_name2);
  k1 := public.friend_name_key(p_name1);
  k2 := public.friend_name_key(p_name2);
  b1 := public.friend_name_key(n1);
  b2 := public.friend_name_key(n2);
  if not (k1 = k2 and public.friend_name_sig(p_name1) = public.friend_name_sig(p_name2))
     and not (b1 = b2 and public.friend_name_sig(n1) = public.friend_name_sig(n2)) then return false; end if;
  if char_length(b1) < 2 or char_length(b2) < 2 or public.friend_is_generic(b1) or public.friend_is_generic(b2) then return false; end if;
  -- 둘 다 지점 표기가 있는데 다르면 다른 지점
  if k1 <> k2 and k1 <> b1 and k2 <> b2 then return false; end if;
  if k1 <> k2 and d > 40 then return false; end if;
  r1 := public.friend_road_no(p_addr1);
  r2 := public.friend_road_no(p_addr2);
  if r1 is not null and r2 is not null and r1 <> r2 then return false; end if;
  if (r1 is null or r2 is null) and d > 50 then return false; end if;
  if (k1 <> k2 or k1 = b1) and (r1 is null or r2 is null or d > 20)
     and exists (select 1 from unnest(v_chains) c where case when char_length(c) > 2 then strpos(k1, c) > 0 else starts_with(k1, c) end) then
    return false;
  end if;
  return true;
end;
$$;

-- 4. 내부 함수 -------------------------------------------------------------------------
-- 공개·비교 상한. 근거 docs/product/friends-overlap.md 3절
create function public.friend_limit(p text) returns integer language sql immutable set search_path = '' as $$
  select case p
    when 'first_compare' then 100   -- 첫 연결: 회원마다 비교하는 곳
    when 'first_reveal' then 10     -- 첫 비교로 열리는 곳. 처음 열린 주 하나만 주 상한도 10곳이다
    when 'week_reveal' then 5       -- 연결마다 한 주에 열리는 곳 (저장할 때 + 주 1회 비교)
    when 'batch_reveal' then 2      -- 그중 주 1회 비교의 몫
    when 'day_reveal' then 3        -- 저장할 때 하루에 열리는 곳 (저장한 회원마다). 저녁 알림에 적는 수의 상한이기도 하다
    when 'batch_compare' then 5     -- 주 1회 비교: 회원마다 한 주에 새로 비교하는 곳
    when 'batch_scan' then 300      -- 한 번의 비교에서 회원마다 살펴보는 곳 (같은 가게라 건너뛴 저장도 센다)
    when 'batch_tries' then 3       -- 시간 안에 끝내지 못한 비교를 한 주에 시도하는 수. 마지막 시도는 판정을 마친 곳을 열고 그 주를 끝낸다. 첫 비교는 시도마다 열고 이어서 한다
    when 'first_tries' then 30      -- 첫 비교는 이만큼 시도했고 처음 시도한 주에서 first_weeks가 지나야 끝내지 못해도 끝난다
    when 'first_weeks' then 2
    when 'batch_gap' then 10        -- 다음 시도까지의 간격(분). 시도할 때마다 늘어 60분까지. 첫 비교는 세 번째 시도까지 1분
    when 'name_length' then 60      -- 이름(NFKC)이 이보다 길면 비교하지 않는다 (이름 키 계산으로 비교 시간을 다 쓰지 못하게)
    when 'save_compare' then 15     -- 저장할 때: 연결마다 회원이 한 주에 비교하는 곳
    when 'save_days' then 3         -- 저장한 지 이 일수 안의 곳만 저장할 때 비교
    when 'instant_off_days' then 28 -- 바로 보고 감춘 적이 있으면 이 일수 동안 저녁에 함께 본다
    when 'day_attempts' then 100    -- 저장할 때의 비교를 회원이 하루에 시도하는 수
    when 'candidates' then 20       -- 장소 하나와 이름 키가 같은 주변 저장이 이보다 많으면 애매하다
  end
$$;

-- 지금 시각 (테스트에서 바꾼다)
create function public.friend_now() returns timestamptz language sql stable set search_path = '' as $$ select now() $$;

create function public.friend_is_active(p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users u where u.id = p_user and u.deleted_at is null and not coalesce(u.is_anonymous, false)
                    and (u.banned_until is null or u.banned_until <= now()))
$$;

-- 로그인한 회원 id. 비로그인·정지·탈퇴·익명은 42501 (토큰이 남아 있어도 거절한다)
create function public.friend_me() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid := auth.uid();
begin
  if v is null or not public.friend_is_active(v) then
    raise exception 'friend: 로그인 필요' using errcode = '42501';
  end if;
  return v;
end;
$$;

create function public.friend_blocked_between(a uuid, b uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friend_blocks f where (f.user_id = a and f.blocked_user_id = b) or (f.user_id = b and f.blocked_user_id = a))
$$;

create function public.friend_week() returns date language sql stable set search_path = '' as $$
  select date_trunc('week', public.friend_now() at time zone 'Asia/Seoul')::date
$$;

create function public.friend_next_week_at() returns timestamptz language sql stable set search_path = '' as $$
  select (public.friend_week() + 7)::timestamp at time zone 'Asia/Seoul'
$$;

-- 서버 분석 결과 그대로이고 비교할 수 있는 길이의 이름인지 (직접 추가·수정한 곳 제외)
create function public.friend_is_analyzed(p public.places) returns boolean language sql stable security definer set search_path = '' as $$
  select p.origin = 'ai' and p.lat between -90 and 90 and p.lng between -180 and 180
     and char_length(normalize(p.place_name, NFKC)) <= public.friend_limit('name_length') and exists (
    select 1 from public.posts po
      join public.friend_place_evidence e on e.hash = public.friend_evidence_hash(po.post_key, p.place_name, p.address, p.lat, p.lng)
     where po.id = p.post_id and po.user_id = p.user_id)
$$;

-- 본인이 숨긴 가게인지. 이름 키가 하나라도 같고 300m 안이면 숨긴 것으로 판정한다 (판정보다 넓다).
-- 어느 쪽이든 좌표가 없거나 유효하지 않으면 이름만으로 숨긴 것으로 판정한다
create function public.friend_is_hidden(p public.places) returns boolean language sql stable security definer set search_path = '' as $$
  with h as materialized (   -- 이름 키로 먼저 좁힌다 (거리 계산이 비싸다)
    select x.lat, x.lng from unnest(public.friend_hide_keys(p.place_name)) k
      join public.friend_hidden_places x on x.user_id = p.user_id and x.key = k
     where (x.until is null or x.until > now())
       and (x.lat is null or abs(x.lat - p.lat) < 0.004 or not public.friend_valid_point(p.lat, p.lng)))
  select exists (select 1 from h
    where h.lat is null or not public.friend_valid_point(p.lat, p.lng) or public.friend_distance_m(h.lat, h.lng, p.lat, p.lng) <= 300)
$$;

-- 비교 대상: 최근에 저장한 2,000행 안에서 1,000곳. 화면(friend_candidates)과 같은 목록이라 비교하는 곳은 모두 미리 뺄 수 있다.
-- 먼저 잘라야 상대가 장소를 많이 저장해도 내 조회가 느려지지 않는다 (places_user_created_idx)
create function public.friend_pool(p_user uuid) returns setof public.places language sql stable security definer set search_path = '' as $$
  with recent as materialized (
    select pl.* from public.places pl where pl.user_id = p_user order by pl.created_at desc limit 2000)
  select pl.* from recent pl
   where pl.lat between -90 and 90 and pl.lng between -180 and 180 and public.friend_is_analyzed(pl::public.places)
   order by pl.created_at desc, pl.id
   limit 1000
$$;

create function public.friend_is_paused(p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.friend_profiles f where f.user_id = p_user and (f.paused or f.hidden_until > now()))
$$;

-- p_only가 있으면 그 장소가 들어간 것만 확인한다
create function public.friend_visible_matches(p_pair uuid, p_only uuid[] default null)
returns table (place_a uuid, place_b uuid, week date) language sql stable security definer set search_path = '' as $$
  select m.place_a, m.place_b, m.week
    from public.friend_pairs p
    join public.friend_matches m on m.pair_id = p.id
    join public.places a on a.id = m.place_a and a.user_id = p.user_a
    join public.places b on b.id = m.place_b and b.user_id = p.user_b
   where p.id = p_pair and p.active
     and (p_only is null or m.place_a = any (p_only) or m.place_b = any (p_only))
     and public.friend_is_active(p.user_a) and public.friend_is_active(p.user_b)
     and not public.friend_is_paused(p.user_a) and not public.friend_is_paused(p.user_b)
     and public.friend_is_analyzed(a) and public.friend_is_analyzed(b)
     and not public.friend_is_hidden(a) and not public.friend_is_hidden(b)
$$;

-- 이 회원에게 보이는 겹친 곳. 저장할 때 열린 곳은 저녁 시각이 되어야 양쪽에 보이고 저장한 사람은 instant면 먼저 본다
create function public.friend_shown_matches(p_pair uuid, p_user uuid)
returns table (place_id uuid, week date, source text, saver uuid, noticed_at timestamptz) language sql stable security definer set search_path = '' as $$
  select case when p.user_a = p_user then m.place_a else m.place_b end, m.week, m.source, m.saver, m.noticed_at
    from public.friend_visible_matches(p_pair) v
    join public.friend_pairs p on p.id = p_pair
    join public.friend_matches m on m.pair_id = p.id and m.place_a = v.place_a and m.place_b = v.place_b
   where m.shared_at <= public.friend_now() or (m.saver = p_user and m.instant)
$$;

create function public.friend_reveal_keys(p_pair uuid, p_name text) returns bytea[] language sql immutable set search_path = '' as $$
  select array_agg(distinct sha256(convert_to(p_pair::text || E'\x1f' || k, 'UTF8'))) from unnest(public.friend_hide_keys(p_name)) k where k <> ''
$$;

create function public.friend_add_reveal(p_pair uuid, p_kind text, p_a public.places, p_b public.places, p_saver uuid, p_instant boolean, p_shared timestamptz) returns void language sql security definer set search_path = '' as $$
  insert into public.friend_reveals (pair_id, kind, day, week, place_a, place_b, saver, saver_place, instant, shared_at, keys, lat, lng)
  values (p_pair, p_kind, (public.friend_now() at time zone 'Asia/Seoul')::date, public.friend_week(), p_a.id, p_b.id, p_saver,
          case when p_saver = p_a.user_id then p_a.id when p_saver = p_b.user_id then p_b.id end, p_instant, p_shared,
          coalesce(public.friend_reveal_keys(p_pair, p_a.place_name), '{}') || coalesce(public.friend_reveal_keys(p_pair, p_b.place_name), '{}'),
          round(p_a.lat::numeric, 3), round(p_a.lng::numeric, 3))
$$;

-- 바로 본 곳을 친구에게 보이기 전에 감추면(잠시 숨기기, 장소 숨기기, 연결 끊기) 기록한다. 삭제와 수정은 아래 트리거가 기록한다
create function public.friend_mark_evaded(p_user uuid, p_pair uuid, p_all boolean) returns void language sql security definer set search_path = '' as $$
  update public.friend_reveals r set evaded = true
   where r.saver = p_user and r.instant and not r.evaded and r.shared_at > public.friend_now() and (p_pair is null or r.pair_id = p_pair)
     and (p_all or exists (select 1 from public.places pl where pl.id = r.saver_place and public.friend_is_hidden(pl)))
$$;

-- 지운 장소의 비교 기록과 겹친 곳을 지우고 감춘 기록을 남긴다. 친구에게 보인 뒤의 삭제와 수정은 감춘 것으로 기록하지 않는다.
-- 장소의 삭제와 수정은 이 트리거의 실패와 관계없이 처리한다. 다른 트랜잭션이 잠근 행은 기다리지 않는다 (그 트랜잭션도 지우거나 감춘 것으로 기록하는 중이다).
-- 남은 행은 friend_sweep이 지운다. 탈퇴하는 회원의 행은 연결과 함께 지워지므로 여기서 잠그지 않는다
create function public.friend_place_changed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from auth.users u where u.id = old.user_id) then return null; end if;
  update public.friend_reveals r set evaded = true
   where r.id in (select x.id from public.friend_reveals x
                   where x.saver_place = old.id and x.instant and not x.evaded and x.shared_at > public.friend_now()
                     and exists (select 1 from public.friend_pairs f where f.id = x.pair_id) for update of x skip locked);
  if tg_op = 'DELETE' then
    delete from public.friend_matches m using (select x.pair_id, x.place_a, x.place_b from public.friend_matches x where x.place_a = old.id or x.place_b = old.id for update skip locked) y
     where m.pair_id = y.pair_id and m.place_a = y.place_a and m.place_b = y.place_b;
    delete from public.friend_judged m using (select x.pair_id, x.place_a, x.place_b from public.friend_judged x where x.place_a = old.id or x.place_b = old.id for update skip locked) y
     where m.pair_id = y.pair_id and m.place_a = y.place_a and m.place_b = y.place_b;
    delete from public.friend_compared c using (select x.pair_id from public.friend_compared x where x.place_id = old.id for update skip locked) y
     where c.pair_id = y.pair_id and c.place_id = old.id;
  end if;
  return null;
exception when others then
  raise warning 'friend_place_changed: %', sqlstate;
  return null;
end;
$$;
create trigger friend_place_deleted after delete on public.places
  for each row execute function public.friend_place_changed();
create trigger friend_place_edited after update on public.places
  for each row when ((old.place_name, old.address, old.lat, old.lng, old.origin) is distinct from (new.place_name, new.address, new.lat, new.lng, new.origin))
  execute function public.friend_place_changed();

-- 탈퇴를 차례로 처리한다. 연결을 공유한 회원들이 동시에 탈퇴하면 연결, 초대, 차단 행을 서로 다른 순서로 잠근다.
-- 회원 행을 잠그기 전에 얻어야 한 트랜잭션에서 여러 회원을 지워도 교착하지 않는다. 연쇄 삭제는 제약 트리거 이름 순서라 복원한 DB에서 달라진다.
-- auth.users의 트리거라 실패해도 탈퇴를 막지 않고 5초까지만 기다린다
create function public.friend_withdraw_lock() returns trigger language plpgsql security definer set search_path = '' set lock_timeout = '5s' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('friend_withdraw', 0));
  return null;
exception when others then
  raise warning 'friend_withdraw_lock: %', sqlstate;
  return null;
end;
$$;
create trigger friend_withdraw_lock before delete on auth.users
  for each statement execute function public.friend_withdraw_lock();

-- 연결 하나에서 지운 장소나 끊긴 뒤에 남은 기록을 지운다 (건너뛴 삭제, 취소된 삭제). 잠긴 행은 다음에 지운다
create function public.friend_sweep(p_pair uuid, p_limit integer) returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.friend_matches m using (
    select x.pair_id, x.place_a, x.place_b from public.friend_matches x
     where x.pair_id = p_pair
       and (not exists (select 1 from public.places pl where pl.id = x.place_a) or not exists (select 1 from public.places pl where pl.id = x.place_b)
            or exists (select 1 from public.friend_pairs f where f.id = x.pair_id and not f.active))
     limit p_limit for update of x skip locked) y
   where m.pair_id = y.pair_id and m.place_a = y.place_a and m.place_b = y.place_b;
  delete from public.friend_judged m using (
    select x.pair_id, x.place_a, x.place_b from public.friend_judged x
     where x.pair_id = p_pair
       and (not exists (select 1 from public.places pl where pl.id = x.place_a) or not exists (select 1 from public.places pl where pl.id = x.place_b)
            or exists (select 1 from public.friend_pairs f where f.id = x.pair_id and not f.active))
     limit p_limit for update of x skip locked) y
   where m.pair_id = y.pair_id and m.place_a = y.place_a and m.place_b = y.place_b;
  delete from public.friend_compared c using (
    select x.pair_id, x.place_id from public.friend_compared x
     where x.pair_id = p_pair
       and (not exists (select 1 from public.places pl where pl.id = x.place_id)
            or exists (select 1 from public.friend_pairs f where f.id = x.pair_id and not f.active))
     limit p_limit for update of x skip locked) y
   where c.pair_id = y.pair_id and c.place_id = y.place_id;
end;
$$;

-- 기한이 지난 기록을 조금씩 지운다. 예약 작업이 없어도 앱 요청(초대 만들기, 그 주 처음 여는 겹친 곳)이 부른다.
-- 탈퇴와 같은 잠금을 얻지 못하면 건너뛴다. 실패해도 부른 요청에 영향이 없다. 20261202230000에서 알림 테이블을 더한다
create function public.friend_purge(p_limit integer) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not pg_try_advisory_xact_lock(hashtextextended('friend_withdraw', 0)) then return; end if;
  delete from public.friend_invites f where f.id in (select x.id from public.friend_invites x where x.created_at < now() - interval '30 days' limit p_limit for update skip locked);
  delete from public.friend_pairs f where f.id in (select x.id from public.friend_pairs x where not x.active and x.ended_at < now() - interval '180 days' limit p_limit for update skip locked);
exception when others then
  raise warning 'friend_purge: %', sqlstate;
end;
$$;

-- 이번 주에 열 수 있는 수. 첫 비교가 처음 열린 주 하나만 10곳이고 다른 주는 5곳이다.
-- p_first(첫 비교의 공개)는 첫 공개 10곳의 남은 몫도 넘지 않는다. 열린 기록으로 세어 나눠 열거나 끊었다 이어도 같다
create function public.friend_week_room(p_pair uuid, p_first boolean default false) returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, least(
           case when w.first_week = public.friend_week() or (p_first and w.first_week is null) then public.friend_limit('first_reveal') else public.friend_limit('week_reveal') end - w.used,
           case when p_first then public.friend_limit('first_reveal') - w.firsts else public.friend_limit('first_reveal') end))
    from (select min(r.week) filter (where r.kind = 'first') as first_week, (count(*) filter (where r.kind = 'first'))::integer as firsts,
                 (count(*) filter (where r.week = public.friend_week()))::integer as used
            from public.friend_reveals r where r.pair_id = p_pair) w
$$;

-- 계정 삭제와 교착하지 않도록 다른 행보다 먼저 회원 행을 id 순서로 잠근다
create function public.friend_lock_users(a uuid, b uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from auth.users u where u.id in (a, b) order by u.id for key share;
end;
$$;

-- 이번 주 비교를 실행하고 새로 열린 장소 id(양쪽)를 돌려준다. 잠금 없이 2초 안에 계산하고 기록할 때만 연결 행을 잠근다.
-- 시간 안에 끝내지 못해도 비교에 넣은 장소와 판정한 쌍을 기록해 다음 시도에서 이어서 한다. 단계마다 최소한의 양은 시간이 지나도 처리해 진행이 멈추지 않게 한다.
-- 양쪽이 동시에 불러도 잠근 뒤 last_batch_week를 다시 확인해 한 번만 기록한다. 잠긴 행을 기다리지 않는다
create function public.friend_run_batch(p_pair uuid) returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  v_week constant date := public.friend_week();
  v_now constant timestamptz := public.friend_now();
  v_begun constant timestamptz := clock_timestamp();
  v_cap constant integer := public.friend_limit('candidates');
  p public.friend_pairs;
  v_first boolean;
  v_try integer;              -- 앞서 끝내지 못한 시도의 수
  v_last boolean;             -- 끝내지 못해도 판정을 마친 곳을 연다
  v_end boolean;              -- 끝내지 못해도 끝낸다
  v_cutoff timestamptz;
  v_until timestamptz;
  v_user uuid;
  v_room integer;
  v_scan integer;
  v_n integer;
  v_ok boolean := true;       -- 모두 끝냈다
  v_judged boolean := false;  -- 비교할 쌍의 판정을 모두 마쳤다
  v_pool public.places[];
  v_rest public.places[] := '{}'; -- 아직 비교에 넣지 않은 저장. 다 비교하기 전에 열 때 애매한지 확인한다
  v_ks text[];
  v_bs text[];
  v_near public.places[];
  e public.places;
  x public.places;
  v_ids uuid[] := '{}';       -- 새로 비교에 넣을 장소: id, 회원, 이름 키
  v_users uuid[] := '{}';
  v_k text[] := '{}';
  v_b text[] := '{}';
  v_todo_a uuid[] := '{}';    -- 아직 판정하지 않은 쌍
  v_todo_b uuid[] := '{}';
  v_new_a uuid[] := '{}';     -- 이번에 판정한 쌍
  v_new_b uuid[] := '{}';
  v_same boolean[] := '{}';
  v_same_a uuid[] := '{}';    -- 같은 가게인 쌍 (앞에서 판정한 것 포함)
  v_same_b uuid[] := '{}';
  v_hit_a uuid[] := '{}';     -- 열 수 있는 쌍
  v_hit_b uuid[] := '{}';
  v_amb boolean;
  v_good uuid[] := '{}';
  v_bad uuid[] := '{}';
  v_new uuid[] := '{}';
  v_a public.places;
  v_b_row public.places;
  v_id uuid;
  r record;
  i integer;
begin
  -- 연결마다 동시에 한 번만 계산한다
  if not exists (select 1 from public.friend_pairs f where f.id = p_pair and f.active and (f.last_batch_week is null or f.last_batch_week < v_week))
     or not pg_try_advisory_xact_lock(hashtextextended('friend_batch:' || p_pair::text, 0)) then return v_new; end if;
  select * into p from public.friend_pairs f where f.id = p_pair and f.active and (f.last_batch_week is null or f.last_batch_week < v_week);
  if not found or not public.friend_is_active(p.user_a) or not public.friend_is_active(p.user_b)
     or public.friend_is_paused(p.user_a) or public.friend_is_paused(p.user_b)
     or (p.batch_tried_at <= v_now and p.batch_tried_at > v_now - make_interval(mins => case
           when p.last_batch_week is null and p.batch_tries <= 3 then 1
           else public.friend_limit('batch_gap') * least(greatest(p.batch_tries - case when p.last_batch_week is null then 3 else 0 end, 1), 6) end)) then
    return v_new;
  end if;
  v_first := p.last_batch_week is null;
  v_try := case when v_first or p.batch_try_week = v_week then p.batch_tries else 0 end;
  v_end := case when v_first then v_try + 1 >= public.friend_limit('first_tries') and p.batch_try_week <= v_week - 7 * public.friend_limit('first_weeks')
                else v_try + 1 >= public.friend_limit('batch_tries') end;
  v_last := v_first or v_end;
  v_cutoff := case when v_first then p.requested_at else v_week::timestamp at time zone 'Asia/Seoul' end;

  -- 1. 잠금 없이 계산
  begin
    -- 1-1. 비교에 넣을 장소. 회원마다 0.5초
    foreach v_user in array array[p.user_a, p.user_b] loop
      v_until := v_begun + case when v_user = p.user_a then interval '500 milliseconds' else interval '1 second' end;
      v_room := public.friend_limit(case when v_first then 'first_compare' else 'batch_compare' end)
        - case when v_try = 0 then 0 when v_user = p.user_a then p.batch_used_a else p.batch_used_b end;
      continue when v_room <= 0;
      v_scan := public.friend_limit('batch_scan');
      v_pool := array(
        select pl::public.places from public.friend_pool(v_user) pl
         where pl.created_at < v_cutoff
           -- 저장할 때의 비교가 아직 볼 수 있는 저장은 남겨 둔다 (일요일 저녁 저장을 월요일 조회가 먼저 가져가지 않게)
           and (v_first or pl.created_at <= p.connected_at or pl.created_at <= v_now - make_interval(days => public.friend_limit('save_days')))
           and pl.visited_at is null and (pl.ends_on is null or pl.ends_on >= (now() at time zone 'Asia/Seoul')::date)
           and not exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = pl.id)
         -- 다시 시도할 때는 섞는다 (숨긴 곳이나 같은 가게만 확인하다가 매번 같은 곳에서 멈추지 않게)
         order by case when v_try > 0 then random() end, pl.created_at, pl.id);
      v_rest := v_rest || v_pool;
      v_ks := '{}'; v_bs := '{}';
      foreach e in array v_pool loop
        if cardinality(v_bs) >= 20 and clock_timestamp() > v_until - interval '200 milliseconds' then v_ok := false; exit; end if;
        v_ks := v_ks || public.friend_name_key(e.place_name);
        -- 떼는 지점 표기는 모두 "점"으로 끝난다
        v_bs := v_bs || case when normalize(btrim(e.place_name), NFKC) like '%점%' then public.friend_name_key(public.friend_base_name(e.place_name)) else v_ks[cardinality(v_ks)] end;
      end loop;
      -- 새 이름부터 확인한다 (같은 가게를 여러 번 저장한 행이 앞에 쌓여도 새 이름이 밀리지 않게)
      v_n := 0;
      for r in
        select n.o, n.k, n.b from unnest(v_ks, v_bs) with ordinality n (k, b, o)
         order by exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.user_id = v_user and (c.k = n.k or c.b = n.b)), n.o
      loop
        exit when v_room = 0 or v_scan = 0;
        if v_n >= 2 and clock_timestamp() > v_until then v_ok := false; exit; end if;
        v_n := v_n + 1;
        e := v_pool[r.o];
        continue when public.friend_is_hidden(e);
        v_scan := v_scan - 1;
        -- 이름 키가 같은 주변의 비교한 곳만 판정한다. 같은 가게를 또 저장한 행은 비교한 수에 세지 않는다
        v_near := array(
          select pl::public.places from (
            select c.place_id from public.friend_compared c where c.pair_id = p.id and c.user_id = v_user and (c.k = r.k or c.b = r.b)
            union all
            select n.id from unnest(v_ids, v_users, v_k, v_b) n (id, u, k, b) where n.u = v_user and (n.k = r.k or n.b = r.b)) y
            join public.places pl on pl.id = y.place_id
           where pl.origin = 'ai'
             -- case라야 범위를 확인하기 전에 빼지 않는다
             and case when pl.lat between -90 and 90 and pl.lng between -180 and 180 then abs(pl.lat - e.lat) < 0.0008 and abs(pl.lng - e.lng) < 0.0012 else false end
           limit v_cap + 1);
        continue when cardinality(v_near) > v_cap;
        continue when exists (select 1 from unnest(v_near) n where public.friend_same_place(n.place_name, n.address, n.lat, n.lng, e.place_name, e.address, e.lat, e.lng));
        v_ids := v_ids || e.id; v_users := v_users || v_user; v_k := v_k || r.k; v_b := v_b || r.b;
        v_room := v_room - 1;
      end loop;
    end loop;

    -- 1-2. 이름 키가 같고 가까운 쌍 중 아직 판정하지 않은 것만 판정한다. 한 곳에 걸린 쌍이 상한을 넘으면 애매한 것으로 처리한다
    with c as materialized (
           select c.place_id as id, c.user_id, c.k, c.b from public.friend_compared c where c.pair_id = p.id
           union all select n.id, n.u, n.k, n.b from unnest(v_ids, v_users, v_k, v_b) n (id, u, k, b)),
         cp as materialized (
           select c.*, pl.lat, pl.lng from c join public.places pl on pl.id = c.id and pl.user_id = c.user_id
            where pl.origin = 'ai' and pl.lat between -90 and 90 and pl.lng between -180 and 180),
         -- 한 회원에게 같은 이름이 너무 많으면 애매하다 (쌍이 수백만으로 늘지 않게)
         many as materialized (select cp.k from cp group by cp.user_id, cp.k having count(*) > v_cap * 10),
         manyb as materialized (select cp.b from cp group by cp.user_id, cp.b having count(*) > v_cap * 10),
         m as materialized (
           select a.id as a_id, o.id as b_id from cp a join cp o on o.k = a.k
            where a.user_id = p.user_a and o.user_id = p.user_b and abs(a.lat - o.lat) < 0.0008 and abs(a.lng - o.lng) < 0.0012
              and not exists (select 1 from many g where g.k = a.k)
           union
           select a.id, o.id from cp a join cp o on o.b = a.b
            where a.user_id = p.user_a and o.user_id = p.user_b and abs(a.lat - o.lat) < 0.0008 and abs(a.lng - o.lng) < 0.0012
              and not exists (select 1 from manyb g where g.b = a.b)),
         n as (select m.*, count(*) over (partition by m.a_id) as na, count(*) over (partition by m.b_id) as nb from m),
         w as (select n.a_id, n.b_id, case when f.pair_id is not null then true else j.same end as same
                 from n
                 left join public.friend_judged j on j.pair_id = p.id and j.place_a = n.a_id and j.place_b = n.b_id
                 left join public.friend_matches f on f.pair_id = p.id and f.place_a = n.a_id and f.place_b = n.b_id
                where n.na <= v_cap and n.nb <= v_cap)
    select coalesce(array_agg(w.a_id order by w.a_id, w.b_id) filter (where w.same is null), '{}'),
           coalesce(array_agg(w.b_id order by w.a_id, w.b_id) filter (where w.same is null), '{}'),
           coalesce(array_agg(w.a_id order by w.a_id, w.b_id) filter (where w.same), '{}'),
           coalesce(array_agg(w.b_id order by w.a_id, w.b_id) filter (where w.same), '{}')
      into v_todo_a, v_todo_b, v_same_a, v_same_b from w;
    v_until := v_begun + interval '1800 milliseconds';
    for i in 1 .. cardinality(v_todo_a) loop
      if i > 20 and clock_timestamp() > v_until then v_ok := false; exit; end if;
      select * into e from public.places pl where pl.id = v_todo_a[i];
      select * into x from public.places pl where pl.id = v_todo_b[i];
      v_same := v_same || coalesce(public.friend_same_place(e.place_name, e.address, e.lat, e.lng, x.place_name, x.address, x.lat, x.lng), false);
      if v_same[i] then v_same_a := v_same_a || e.id; v_same_b := v_same_b || x.id; end if;
    end loop;
    v_judged := v_ok;

    -- 1-3. 열 수 있는 쌍. 판정하지 않은 쌍이 남은 곳은 열지 않는다. 숨겼거나 고친 곳은 빼고 상대의 여러 곳과 맞으면 애매하다
    if v_judged or v_last then
      -- 다 비교하지 못했으면 같은 가게로 판정한 곳 주변의 나머지 저장만 남긴다
      v_rest := case when v_judged then '{}' else array(
        with s as materialized (
          select pl.user_id, pl.lat, pl.lng from public.places pl where pl.id = any (v_same_a || v_same_b) and pl.lat between -90 and 90 and pl.lng between -180 and 180)
        select n::public.places from unnest(v_rest) n
         where exists (select 1 from s where s.user_id <> n.user_id and abs(s.lat - n.lat) < 0.0008 and abs(s.lng - n.lng) < 0.0012)) end;
      v_until := v_begun + interval '2 seconds';
      v_n := 0;
      for r in
        with h as materialized (select h.a_id, h.b_id from unnest(v_same_a, v_same_b) h (a_id, b_id)),
             open as materialized (select m.place_a, m.place_b from public.friend_matches m join public.places oa on oa.id = m.place_a join public.places ob on ob.id = m.place_b where m.pair_id = p.id),
             wait as materialized (select t.a_id, t.b_id from unnest(v_todo_a, v_todo_b) with ordinality t (a_id, b_id, o) where t.o > cardinality(v_same))
        select h.a_id, h.b_id,
               array(select y.b_id from h y where y.a_id = h.a_id and y.b_id <> h.b_id) as other_b,
               array(select y.a_id from h y where y.b_id = h.b_id and y.a_id <> h.a_id) as other_a
          from h join public.places a on a.id = h.a_id join public.places b on b.id = h.b_id
          left join public.friend_judged j on j.pair_id = p.id and j.place_a = h.a_id and j.place_b = h.b_id
         where not exists (select 1 from open o where o.place_a = h.a_id) and not exists (select 1 from open o where o.place_b = h.b_id)
           and not exists (select 1 from wait y where y.a_id = h.a_id) and not exists (select 1 from wait y where y.b_id = h.b_id)
         order by j.seen nulls first, greatest(a.created_at, b.created_at), h.a_id, h.b_id
      loop
        exit when cardinality(v_hit_a) >= public.friend_limit(case when v_first then 'first_reveal' else 'batch_reveal' end) + v_cap;
        if v_n >= 5 and clock_timestamp() > v_until then v_ok := false; exit; end if;
        v_n := v_n + 1;
        foreach v_id in array array[r.a_id, r.b_id] || r.other_a || r.other_b loop
          exit when r.a_id = any (v_bad) or r.b_id = any (v_bad);
          if not v_id = any (v_good) and not v_id = any (v_bad) then
            select * into e from public.places pl where pl.id = v_id;
            if found and public.friend_is_analyzed(e) and not public.friend_is_hidden(e) then v_good := v_good || v_id; else v_bad := v_bad || v_id; end if;
          end if;
        end loop;
        if r.a_id = any (v_good) and r.b_id = any (v_good) and not (r.other_a || r.other_b) && v_good then
          -- 나머지 저장과도 맞으면 애매하다. 확인을 마치지 못하면 열지 않고 다음 시도에 맡긴다
          v_amb := false;
          foreach e in array v_rest loop
            continue when e.id in (r.a_id, r.b_id);
            select * into x from public.places pl where pl.id = case when e.user_id = p.user_a then r.b_id else r.a_id end;
            v_amb := clock_timestamp() > v_until or public.friend_same_place(e.place_name, e.address, e.lat, e.lng, x.place_name, x.address, x.lat, x.lng);
            exit when v_amb;
          end loop;
          continue when v_amb;
          v_hit_a := v_hit_a || r.a_id; v_hit_b := v_hit_b || r.b_id;
        end if;
      end loop;
      -- 열 수 있는 만큼 찾았으면 나머지를 확인하지 못해도 끝낸 것이다
      v_ok := v_ok or (v_judged and cardinality(v_hit_b) >= public.friend_limit(case when v_first then 'first_reveal' else 'batch_reveal' end));
    end if;
  exception when query_canceled or others then
    if sqlstate <> '57014' then raise warning 'friend_run_batch: %', sqlstate; end if;
    v_ok := false;
    -- 판정 도중이면 열지 않는다. 다음 시도에서 이어서 한다
    if not v_judged then v_hit_a := '{}'; v_hit_b := '{}'; end if;
  end;

  -- 2. 기록. 회원 → 연결 순서로 잠근다
  begin
    if (select count(*) from (select 1 from auth.users u where u.id in (p.user_a, p.user_b) order by u.id for key share skip locked) y) < 2 then return v_new; end if;
    select * into p from public.friend_pairs f where f.id = p_pair for update skip locked;
    if not found or not p.active or p.last_batch_week >= v_week
       or not public.friend_is_active(p.user_a) or not public.friend_is_active(p.user_b)
       or public.friend_is_paused(p.user_a) or public.friend_is_paused(p.user_b) then
      return v_new;
    end if;
    perform public.friend_sweep(p.id, 1000);
    if v_try = 0 then p.batch_used_a := 0; p.batch_used_b := 0; end if;
    for i in 1 .. cardinality(v_b) loop
      -- 지우는 중이거나 이미 지운 장소는 건너뛴다
      perform 1 from public.places pl where pl.id = v_ids[i] for key share skip locked;
      continue when not found;
      insert into public.friend_compared (pair_id, place_id, user_id, k, b) values (p.id, v_ids[i], v_users[i], v_k[i], v_b[i]) on conflict do nothing;
      if v_users[i] = p.user_a then p.batch_used_a := p.batch_used_a + 1; else p.batch_used_b := p.batch_used_b + 1; end if;
    end loop;
    insert into public.friend_judged (pair_id, place_a, place_b, same)
    select p.id, t.a_id, t.b_id, t.same from unnest(v_todo_a, v_todo_b, v_same) t (a_id, b_id, same)
     where t.same is not null
       and exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = t.a_id)
       and exists (select 1 from public.friend_compared c where c.pair_id = p.id and c.place_id = t.b_id)
    on conflict do nothing;
    update public.friend_judged j set seen = v_week
      from (select y.place_a, y.place_b from public.friend_judged y where y.pair_id = p.id and y.same and (y.place_a = any (v_bad) or y.place_b = any (v_bad)) for update skip locked) y
     where j.pair_id = p.id and j.place_a = y.place_a and j.place_b = y.place_b;
    if v_ok or v_last then
      v_room := case when v_first then public.friend_week_room(p.id, true)
                     else least(public.friend_limit('batch_reveal'), public.friend_week_room(p.id)) end;
      for r in
        select h.a_id, h.b_id from unnest(v_hit_a, v_hit_b) h (a_id, b_id)
          join public.places a on a.id = h.a_id join public.places b on b.id = h.b_id
         where not exists (select 1 from public.friend_matches f join public.places fa on fa.id = f.place_a join public.places fb on fb.id = f.place_b
                            where f.pair_id = p.id and (f.place_a = h.a_id or f.place_b = h.b_id))
         order by greatest(a.created_at, b.created_at), h.a_id
      loop
        exit when v_room <= 0;
        select * into v_a from public.places pl where pl.id = r.a_id for key share skip locked;
        continue when not found;
        select * into v_b_row from public.places pl where pl.id = r.b_id for key share skip locked;
        continue when not found;
        -- 계산하는 동안 숨기거나 고친 곳은 열지 않는다
        continue when public.friend_is_hidden(v_a) or public.friend_is_hidden(v_b_row) or not public.friend_is_analyzed(v_a) or not public.friend_is_analyzed(v_b_row);
        v_room := v_room - 1;
        insert into public.friend_matches (pair_id, place_a, place_b, week, shared_at) values (p.id, r.a_id, r.b_id, v_week, public.friend_now());
        perform public.friend_add_reveal(p.id, case when v_first then 'first' else 'batch' end, v_a, v_b_row, null, false, null);
        v_new := v_new || r.a_id || r.b_id;
      end loop;
    end if;
    if v_ok or v_end then
      update public.friend_pairs f set last_batch_week = v_week, batch_try_week = null, batch_tries = 0, batch_tried_at = null, batch_used_a = 0, batch_used_b = 0 where f.id = p.id;
    else
      -- 끝내지 못했다. 다음 시도에서 이어서 한다
      update public.friend_pairs f set batch_try_week = case when v_first then coalesce(f.batch_try_week, v_week) else v_week end, batch_tries = least(v_try + 1, 1000), batch_tried_at = v_now,
             batch_used_a = p.batch_used_a, batch_used_b = p.batch_used_b where f.id = p.id;
    end if;
  exception when query_canceled or others then
    if sqlstate not in ('57014', '55P03') then raise warning 'friend_run_batch: %', sqlstate; end if;
    return '{}';
  end;
  return v_new;
end;
$$;

-- 장소를 지우는 중인 행은 건너뛴다 (장소 삭제와 교착하지 않게). 삭제가 취소돼 남은 행은 끊긴 연결에서 보이지 않고 friend_sweep이나 다시 연결할 때 지운다
create function public.friend_clear_pair(p_pair uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.friend_matches f using (select m.place_a, m.place_b from public.friend_matches m where m.pair_id = p_pair for update skip locked) x
   where f.pair_id = p_pair and f.place_a = x.place_a and f.place_b = x.place_b;
  delete from public.friend_judged f using (select m.place_a, m.place_b from public.friend_judged m where m.pair_id = p_pair for update skip locked) x
   where f.pair_id = p_pair and f.place_a = x.place_a and f.place_b = x.place_b;
  delete from public.friend_compared f using (select c.place_id from public.friend_compared c where c.pair_id = p_pair for update skip locked) x
   where f.pair_id = p_pair and f.place_id = x.place_id;
end;
$$;

-- 연결을 끝내고 겹친 곳과 비교 기록을 지운다. 알리지 않는다
create function public.friend_end_pair(p_pair uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.friend_mark_evaded(auth.uid(), p_pair, true);
  update public.friend_pairs f set active = false, ended_at = now(),
         name_a = (select n.nickname from public.friend_profiles n where n.user_id = f.user_a),
         name_b = (select n.nickname from public.friend_profiles n where n.user_id = f.user_b)
   where f.id = p_pair and f.active;
  perform public.friend_clear_pair(p_pair);
end;
$$;

-- 확정과 차단이 엇갈리지 않게 두 회원의 프로필 행을 id 순서로 잠근다
create function public.friend_lock_two(a uuid, b uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.friend_lock_users(a, b);
  perform 1 from public.friend_profiles f where f.user_id in (a, b) order by f.user_id for update;
end;
$$;

create function public.friend_count(p_user uuid) returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer from public.friend_pairs f where f.active and p_user in (f.user_a, f.user_b)
     and public.friend_is_active(case when f.user_a = p_user then f.user_b else f.user_a end)
$$;

create function public.friend_code_hash(p_code text) returns bytea language sql immutable set search_path = '' as $$
  select sha256(convert_to(upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')), 'UTF8'))
$$;

-- 5. 이름과 잠시 멈추기 -------------------------------------------------------------------
create function public.friend_set_profile(p_nickname text, p_paused boolean) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_name text := normalize(btrim(coalesce(p_nickname, '')), NFC);
begin
  if v_name !~ '^[가-힣a-zA-Z0-9]([가-힣a-zA-Z0-9 ]{0,10}[가-힣a-zA-Z0-9])?$' or p_paused is null then
    raise exception 'BAD_REQUEST' using errcode = '22023';
  end if;
  insert into public.friend_profiles as f (user_id, nickname, paused) values (v_uid, v_name, p_paused)
  on conflict (user_id) do update set nickname = excluded.nickname, paused = excluded.paused, updated_at = now(),
    hidden_until = case when excluded.paused then null when f.paused then public.friend_next_week_at() else f.hidden_until end;
  if p_paused then perform public.friend_mark_evaded(v_uid, null, true); end if;
end;
$$;

-- 6. 초대 ------------------------------------------------------------------------------
create function public.friend_create_invite() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_bytes bytea;
  v_code text := '';
  v_id uuid;
  v_exp timestamptz := now() + interval '48 hours';
  i integer;
begin
  perform public.friend_lock_users(v_uid, v_uid);
  perform 1 from public.friend_profiles f where f.user_id = v_uid for update;
  if not found then
    raise exception 'NICKNAME_REQUIRED' using errcode = '22023';
  end if;
  if public.friend_count(v_uid) >= 10
     or (select count(*) from public.friend_invites f where f.inviter_id = v_uid and f.status <> 'closed' and f.expires_at > now()) >= 3
     or (select count(*) from public.friend_invites f where f.inviter_id = v_uid and f.created_at > now() - interval '24 hours') >= 10 then
    raise exception 'LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  -- 무작위 uuid 두 개(244비트)를 해시해 32진수 16자(80비트)로 만든다
  v_bytes := sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8'));
  for i in 0..15 loop
    v_code := v_code || substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', 1 + get_byte(v_bytes, i) % 32, 1);
  end loop;
  insert into public.friend_invites (inviter_id, code_hash, expires_at) values (v_uid, public.friend_code_hash(v_code), v_exp) returning id into v_id;
  perform public.friend_purge(100);
  return jsonb_build_object('id', v_id, 'code', v_code, 'expires_at', v_exp);
end;
$$;

-- 초대한 사람의 취소·거절, 수락한 사람의 취소
create function public.friend_cancel_invite(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  update public.friend_invites f set status = 'closed', check_code = null
   where f.id = p_id and f.status <> 'closed' and (f.inviter_id = v_uid or f.acceptor_id = v_uid)
     and (f.acceptor_id is null or (public.friend_is_active(f.inviter_id) and public.friend_is_active(f.acceptor_id)));
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
end;
$$;

-- 쓸 수 있는 초대가 내 것이거나 이미 연결된 친구의 것이면 이유를 알린다. 본인의 초대와 친구 목록(friend_state)에서 이미 볼 수 있는 사실만 알리고
-- 차단·정지·만료·끊긴 연결은 앞에서 NOT_FOUND로 끝나거나 새 초대와 똑같이 처리한다
create function public.friend_invite_mine(p_user uuid, p_inviter uuid) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_inviter = p_user then raise exception 'SELF_INVITE' using errcode = 'P0002'; end if;
  if exists (select 1 from public.friend_pairs p where p.active and p.user_a = least(p_inviter, p_user) and p.user_b = greatest(p_inviter, p_user)) then
    raise exception 'ALREADY_FRIENDS' using errcode = 'P0002';
  end if;
end;
$$;

create function public.friend_peek_invite(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v jsonb;
  v_inviter uuid;
begin
  select jsonb_build_object('nickname', pr.nickname, 'expires_at', f.expires_at), f.inviter_id into v, v_inviter
    from public.friend_invites f join public.friend_profiles pr on pr.user_id = f.inviter_id
   where f.code_hash = public.friend_code_hash(p_code) and f.status = 'open' and f.expires_at > now()
     and public.friend_is_active(f.inviter_id) and not public.friend_blocked_between(f.inviter_id, v_uid);
  if v is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_invite_mine(v_uid, v_inviter);
  return v;
end;
$$;

-- 코드는 한 번만 쓴다. 연결은 초대한 사람이 확인 숫자를 입력해야 된다
create function public.friend_accept_invite(p_code text, p_nickname text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  f public.friend_invites;
  v_check text;
  v_nick text;
begin
  perform public.friend_lock_users(v_uid, v_uid);
  perform public.friend_set_profile(p_nickname, coalesce((select pr.paused from public.friend_profiles pr where pr.user_id = v_uid), false));
  select * into f from public.friend_invites x where x.code_hash = public.friend_code_hash(p_code) for update;
  if not found or f.status <> 'open' or f.expires_at <= now()
     or not public.friend_is_active(f.inviter_id) or public.friend_blocked_between(f.inviter_id, v_uid) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.friend_invite_mine(v_uid, f.inviter_id);
  if public.friend_count(v_uid) >= 10 then raise exception 'LIMIT_EXCEEDED' using errcode = '22023'; end if;
  v_check := lpad(((('x' || substr(md5(gen_random_uuid()::text), 1, 7))::bit(28)::integer) % 10000)::text, 4, '0');
  update public.friend_invites x set status = 'accepted', acceptor_id = v_uid, check_code = v_check, expires_at = now() + interval '48 hours' where x.id = f.id;
  select pr.nickname into v_nick from public.friend_profiles pr where pr.user_id = f.inviter_id;
  return jsonb_build_object('id', f.id, 'nickname', v_nick, 'check_code', v_check);
end;
$$;

-- 초대한 사람이 친구에게 들은 숫자로 확정한다. 다섯 번 틀리면 초대가 끝난다 (횟수를 기록하려고 오류 대신 결과로 돌려준다)
create function public.friend_confirm_invite(p_id uuid, p_check_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  f public.friend_invites;
  v_other uuid;
  v_pair uuid;
  v_new boolean;
begin
  select x.acceptor_id into v_other from public.friend_invites x where x.id = p_id and x.inviter_id = v_uid and x.status = 'accepted';
  if v_other is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_lock_two(v_uid, v_other);
  select * into f from public.friend_invites x where x.id = p_id for update;
  if not found or f.status <> 'accepted' or f.expires_at <= now() or f.acceptor_id <> v_other
     or not public.friend_is_active(v_other) or public.friend_blocked_between(v_uid, v_other) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if f.check_code <> coalesce(p_check_code, '') then
    update public.friend_invites x
       set attempts = x.attempts + 1, status = case when x.attempts + 1 >= 5 then 'closed' else x.status end
     where x.id = f.id;
    return jsonb_build_object('result', 'mismatch', 'attempts_left', greatest(0, 4 - f.attempts));
  end if;
  if public.friend_count(v_uid) >= 10 then raise exception 'LIMIT_EXCEEDED' using errcode = '22023'; end if;
  if public.friend_count(v_other) >= 10 then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  insert into public.friend_pairs as p (user_a, user_b, requested_at, accepted_at, seen_a, seen_b)
  values (least(v_uid, v_other), greatest(v_uid, v_other), f.created_at, f.expires_at - interval '48 hours', public.friend_week(), public.friend_week())
  on conflict (user_a, user_b) do update
     set active = true, ended_at = null, name_a = null, name_b = null, requested_at = excluded.requested_at, accepted_at = excluded.accepted_at, connected_at = now(),
         seen_a = excluded.seen_a, seen_b = excluded.seen_b
   where not p.active
  returning p.id into v_pair;
  v_new := v_pair is not null;
  if v_pair is null then
    select p.id into v_pair from public.friend_pairs p where p.user_a = least(v_uid, v_other) and p.user_b = greatest(v_uid, v_other);
  end if;
  -- 새로 연결했거나 다시 연결했을 때만
  if v_new then perform public.friend_clear_pair(v_pair); end if;
  -- 두 사람 사이에 남은 다른 초대도 끝낸다
  update public.friend_invites x set status = 'closed', check_code = null
   where x.id = f.id or (x.status = 'accepted' and (x.inviter_id, x.acceptor_id) in ((v_uid, v_other), (v_other, v_uid)));
  -- 첫 비교는 friend_overlaps가 잠금 없이 실행한다
  return jsonb_build_object('result', 'connected', 'pair_id', v_pair);
end;
$$;

-- 7. 해제와 차단 ------------------------------------------------------------------------
-- 상대가 정지 중이어도 끊는다 (정지가 풀려도 되살아나지 않게). 이미 끊긴 연결도 같은 응답이라 상대가 정지됐는지 알 수 없다
create function public.friend_disconnect(p_pair_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  perform 1 from public.friend_pairs p where p.id = p_pair_id and v_uid in (p.user_a, p.user_b) for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_end_pair(p_pair_id);
end;
$$;

-- 지금·지난 연결(p_pair_id) 또는 받은·보낸 요청(p_invite_id)의 상대를 차단한다
create function public.friend_block(p_pair_id uuid, p_invite_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  v_other uuid;
  v_pair uuid;
begin
  if (p_pair_id is null) = (p_invite_id is null) then raise exception 'BAD_REQUEST' using errcode = '22023'; end if;
  if p_pair_id is not null then
    select case when p.user_a = v_uid then p.user_b else p.user_a end into v_other
      from public.friend_pairs p where p.id = p_pair_id and v_uid in (p.user_a, p.user_b);
  else
    select case when x.inviter_id = v_uid then x.acceptor_id else x.inviter_id end into v_other
      from public.friend_invites x where x.id = p_invite_id and x.status = 'accepted' and x.expires_at > now() and v_uid in (x.inviter_id, x.acceptor_id)
       and public.friend_is_active(x.inviter_id) and public.friend_is_active(x.acceptor_id);
  end if;
  if v_other is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform public.friend_lock_two(v_uid, v_other);
  insert into public.friend_blocks (user_id, blocked_user_id, nickname)
  select v_uid, v_other, coalesce((select case when p.user_a = v_uid then p.name_b else p.name_a end from public.friend_pairs p where p.id = p_pair_id and not p.active),
                                      (select pr.nickname from public.friend_profiles pr where pr.user_id = v_other), '친구')
  on conflict do nothing;
  update public.friend_invites x set status = 'closed', check_code = null
   where x.status = 'accepted' and (x.inviter_id, x.acceptor_id) in ((v_uid, v_other), (v_other, v_uid));
  select p.id into v_pair from public.friend_pairs p where p.user_a = least(v_uid, v_other) and p.user_b = greatest(v_uid, v_other) for update;
  if v_pair is not null then perform public.friend_end_pair(v_pair); end if;
end;
$$;

create function public.friend_unblock(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  delete from public.friend_blocks f where f.id = p_id and f.user_id = v_uid;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
end;
$$;

-- 8. 비교에 사용하는 내 장소 --------------------------------------------------------------------
create function public.friend_candidates() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := public.friend_me();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object('place_id', c.id, 'place_name', c.place_name, 'address', c.address, 'category', c.category, 'excluded', c.hidden,
             'returns_at', case when c.hidden then c.returns_at end) order by c.created_at desc, c.id), '[]')
      from (
        select pl.*, h.n > 0 as hidden, h.returns_at
          from public.friend_pool(v_uid) pl
          -- 다시 넣어 다음 월요일에 돌아오는 곳이면 returns_at. 계속 숨기는 행이 하나라도 있으면 null
         cross join lateral (
           select count(*) as n, case when bool_and(x.until is not null) then max(x.until) end as returns_at
             from (select y.* from unnest(public.friend_hide_keys(pl.place_name)) k
                     join public.friend_hidden_places y on y.user_id = v_uid and y.key = k
                    where y.until is null or y.until > now() offset 0) x   -- offset 0: 이름 키로 먼저 좁힌 뒤 거리를 계산한다
            where x.lat is null or public.friend_distance_m(x.lat, x.lng, pl.lat, pl.lng) <= 300) h) c
     where c.visited_at is null or c.hidden);
end;
$$;

-- 숨기기는 바로, 다시 넣기는 다음 월요일부터 반영한다. 좌표가 없거나 유효하지 않으면 이름만으로 숨긴다
create function public.friend_set_place_excluded(p_place_id uuid, p_excluded boolean) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  r public.places;
  v_keys text[];
begin
  if p_excluded is null then raise exception 'BAD_REQUEST' using errcode = '22023'; end if;
  perform public.friend_lock_users(v_uid, v_uid);
  select * into r from public.places pl where pl.id = p_place_id and pl.user_id = v_uid;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  if not public.friend_valid_point(r.lat, r.lng) then r.lat := null; r.lng := null; end if;
  v_keys := public.friend_hide_keys(r.place_name);
  delete from public.friend_hidden_places h where h.user_id = v_uid and h.until <= now();
  if not p_excluded then
    update public.friend_hidden_places h set until = public.friend_next_week_at()
     where h.user_id = v_uid and h.until is null and h.key = any (v_keys)
       and (h.lat is null or r.lat is null or public.friend_distance_m(h.lat, h.lng, r.lat, r.lng) <= 300);
    return;
  end if;
  if (select count(*) from public.friend_hidden_places h where h.user_id = v_uid) >= 6000 then
    raise exception 'HIDE_LIMIT' using errcode = '22023';
  end if;
  insert into public.friend_hidden_places as h (user_id, key, lat, lng) select distinct v_uid, k, r.lat, r.lng from unnest(v_keys) k
  on conflict (user_id, key, lat, lng) do update set until = null;
  -- 함께 숨는 저장도 각자 행을 만들어, 하나를 다시 넣어도 나머지가 풀리지 않게 한다
  insert into public.friend_hidden_places as h (user_id, key, lat, lng)
  select distinct v_uid, k, pl.lat, pl.lng
    from public.places pl cross join lateral unnest(public.friend_hide_keys(pl.place_name)) k
   where pl.user_id = v_uid
     and case when pl.lat between -90 and 90 and pl.lng between -180 and 180 then r.lat is null or abs(pl.lat - r.lat) < 0.004 else false end
     and (r.lat is null or public.friend_distance_m(pl.lat, pl.lng, r.lat, r.lng) <= 300)
     and public.friend_hide_keys(pl.place_name) && v_keys
   order by k, pl.lat, pl.lng
   limit 300
  on conflict (user_id, key, lat, lng) do update set until = null;
  perform public.friend_mark_evaded(v_uid, null, false);
end;
$$;

-- 9. 조회 -----------------------------------------------------------------------------
create function public.friend_overlaps(p_pair_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
  p public.friend_pairs;
  v_other uuid;
  v_ids uuid[];
begin
  select * into p from public.friend_pairs f where f.id = p_pair_id and f.active and v_uid in (f.user_a, f.user_b);
  v_other := case when p.user_a = v_uid then p.user_b else p.user_a end;
  if v_other is null or not public.friend_is_active(v_other) then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- 보이는 곳은 연결 행을 잠그기 전에 확인한다. 새로 열린 곳은 비교에서 확인했다
  v_ids := array(select m.place_id from public.friend_shown_matches(p.id, v_uid) m);
  v_ids := v_ids || public.friend_run_batch(p.id);
  update public.friend_pairs f
     set seen_a = case when f.user_a = v_uid then public.friend_week() else f.seen_a end,
         seen_b = case when f.user_b = v_uid then public.friend_week() else f.seen_b end
   where f.id = p.id and f.active and (case when f.user_a = v_uid then f.seen_a else f.seen_b end) is distinct from public.friend_week();
  if found then perform public.friend_purge(100); end if;
  return jsonb_build_object(
    'nickname', (select f.nickname from public.friend_profiles f where f.user_id = v_other),
    'next_batch_at', public.friend_next_week_at(),
    -- 이번 주(또는 첫) 비교를 아직 끝내지 못했다. 잠시 숨기는 중이면 비교하지 않으므로 false
    'pending', exists (select 1 from public.friend_pairs f where f.id = p.id and (f.last_batch_week is null or f.last_batch_week < public.friend_week()))
               and not public.friend_is_paused(p.user_a) and not public.friend_is_paused(p.user_b),
    'places', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'place_id', pl.id, 'post_id', pl.post_id, 'place_name', pl.place_name, 'address', pl.address, 'category', pl.category,
               'lat', pl.lat, 'lng', pl.lng, 'naver_map_url', pl.naver_map_url, 'kakao_map_url', pl.kakao_map_url,
               'visited', pl.visited_at is not null) order by pl.place_name, pl.id), '[]')
        from public.places pl where pl.id = any (v_ids) and pl.user_id = v_uid),
    'alert_on', case when p.user_a = v_uid then not p.alert_off_a else not p.alert_off_b end);
end;
$$;

-- 친구 목록의 겹친 수. 주 1회 비교에서 열린 곳은 본인이 마지막으로 연 주까지만 센다 (상대가 먼저 열어 비교한 시각이 수에 드러나지 않게).
-- 한 친구의 계산이 실패해도 목록 전체를 막지 않는다 (끊기와 차단을 계속 할 수 있게)
create function public.friend_overlap_count(p_pair uuid, p_seen date, p_user uuid) returns integer language plpgsql stable security definer set search_path = '' as $$
begin
  return (select count(*)::integer from public.friend_shown_matches(p_pair, p_user) m where m.source = 'save' or m.week <= p_seen);
exception when others then
  raise warning 'friend_overlap_count: %', sqlstate;
  return 0;
end;
$$;

-- 비교를 실행하지 않는다. 비교가 오래 걸려도 목록을 열어 끊거나 차단할 수 있게 한다
create function public.friend_state() returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.friend_me();
begin
  return jsonb_build_object(
    'profile', (select jsonb_build_object('nickname', f.nickname, 'paused', f.paused, 'hidden_until', case when f.hidden_until > now() then f.hidden_until end) from public.friend_profiles f where f.user_id = v_uid),
    'next_batch_at', public.friend_next_week_at(),
    'friends', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', f.nickname, 'overlap_count', public.friend_overlap_count(p.id, case when p.user_a = v_uid then p.seen_a else p.seen_b end, v_uid)) order by p.connected_at, p.id), '[]')
        from public.friend_pairs p
        join public.friend_profiles f on f.user_id = case when p.user_a = v_uid then p.user_b else p.user_a end
       where p.active and v_uid in (p.user_a, p.user_b) and public.friend_is_active(f.user_id)),
    -- 지금 보이지 않는 연결(이유 구분 없음). 완전히 끊거나 차단할 수 있다
    'past', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', coalesce(case when p.user_a = v_uid then p.name_b else p.name_a end, f.nickname)) order by p.id), '[]')
        from public.friend_pairs p
        join public.friend_profiles f on f.user_id = case when p.user_a = v_uid then p.user_b else p.user_a end
       where v_uid in (p.user_a, p.user_b) and (not p.active or not public.friend_is_active(f.user_id))
         and not exists (select 1 from public.friend_blocks b where b.user_id = v_uid and b.blocked_user_id = f.user_id)),
    -- 내 초대를 수락한 사람 (확인 숫자는 주지 않는다)
    'requests', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'nickname', f.nickname) order by x.created_at, x.id), '[]')
        from public.friend_invites x join public.friend_profiles f on f.user_id = x.acceptor_id
       where x.inviter_id = v_uid and x.status = 'accepted' and x.expires_at > now() and public.friend_is_active(x.acceptor_id)),
    -- 내가 수락하고 확정을 기다리는 것
    'waiting', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'nickname', f.nickname, 'check_code', x.check_code) order by x.created_at, x.id), '[]')
        from public.friend_invites x join public.friend_profiles f on f.user_id = x.inviter_id
       where x.acceptor_id = v_uid and x.status = 'accepted' and x.expires_at > now() and public.friend_is_active(x.inviter_id)),
    'invites', (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'expires_at', x.expires_at) order by x.created_at, x.id), '[]')
        from public.friend_invites x where x.inviter_id = v_uid and x.status = 'open' and x.expires_at > now()),
    'blocks', (
      select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'nickname', b.nickname) order by b.created_at, b.id), '[]')
        from public.friend_blocks b where b.user_id = v_uid));
end;
$$;

-- 10. 권한 ----------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'friend\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.sig);
    if r.proname = any (array['friend_set_profile', 'friend_create_invite', 'friend_cancel_invite', 'friend_peek_invite', 'friend_accept_invite',
      'friend_confirm_invite', 'friend_disconnect', 'friend_block', 'friend_unblock', 'friend_candidates', 'friend_set_place_excluded', 'friend_state', 'friend_overlaps']) then
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
  end loop;
end $$;
