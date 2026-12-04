-- 주차장 요금 표 (계약 docs/api-contract.md "주차장 — parking action", 설계 docs/product/course-and-review.md 4-5)
-- 공공데이터포털 "전국주차장정보표준데이터"를 parking-sync 함수가 service_role로 upsert하고, places 함수의 parking 액션이 service_role로 읽는다.
-- 앱(anon·authenticated)은 직접 읽지 않는다. 회원 정보는 없다.
-- 월 1회 들여오기(pg_cron)는 가안이라 여기 넣지 않는다. 절차는 docs/setup.md 6-7.

create table if not exists public.parking_lots (
  -- 주차장관리번호 (prkplceNo)
  lot_no text primary key check (char_length(lot_no) between 1 and 100),
  name text not null check (char_length(name) between 1 and 200),
  kind text check (kind in ('public', 'private')),
  address text check (address is null or char_length(address) <= 300),
  lat double precision not null check (lat between 32.9 and 38.7),
  lng double precision not null check (lng between 124.5 and 132),
  -- 요금정보 원문 (유료·무료·혼합)
  fee_info text check (fee_info is null or char_length(fee_info) <= 20),
  basic_minutes integer check (basic_minutes is null or basic_minutes between 0 and 1440),
  basic_won integer check (basic_won is null or basic_won between 0 and 10000000),
  extra_minutes integer check (extra_minutes is null or extra_minutes between 0 and 1440),
  extra_won integer check (extra_won is null or extra_won between 0 and 10000000),
  day_won integer check (day_won is null or day_won between 0 and 10000000),
  synced_at timestamptz not null default now()
);

comment on table public.parking_lots is '공공데이터 전국주차장정보표준데이터 (parking-sync 함수가 채움). service_role만 접근';

-- 좌표 사각형 조회 (위도 범위로 먼저 좁히고 경도로 거른다)
create index if not exists parking_lots_lat_lng_idx on public.parking_lots (lat, lng);
-- 들여오기 뒤 오래된 행 정리
create index if not exists parking_lots_synced_at_idx on public.parking_lots (synced_at);

alter table public.parking_lots enable row level security;
-- 정책 없음: API 역할(anon·authenticated)은 읽지도 쓰지도 못한다
revoke all on table public.parking_lots from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.parking_lots to service_role;
