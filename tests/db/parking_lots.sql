-- 주차장 요금 표 마이그레이션 확인 (run.sh 가 빈 DB에 전체 마이그레이션을 적용한 뒤 실행). 실패하면 예외로 끝난다.
\set ON_ERROR_STOP on
create or replace function pg_temp.expect(p_sql text, p_want text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECT_FAIL: % 가 성공함 (기대 %)', p_sql, p_want;
exception when others then
  if sqlerrm like 'EXPECT_FAIL%' then raise; end if;
  if sqlerrm not like '%' || p_want || '%' and sqlstate <> p_want then raise exception 'EXPECT_FAIL: % → % % (기대 %)', p_sql, sqlstate, sqlerrm, p_want; end if;
end $$;
create or replace function pg_temp.ok(p boolean, p_name text) returns void language plpgsql as $$
begin if p is not true then raise exception 'EXPECT_FAIL: %', p_name; end if; end $$;

-- API 역할은 읽지도 쓰지도 못한다
set role anon;
select pg_temp.expect('select * from public.parking_lots', 'permission denied');
set role authenticated;
select pg_temp.expect('select * from public.parking_lots', 'permission denied');
select pg_temp.expect('insert into public.parking_lots (lot_no, name, lat, lng) values (''x'', ''x'', 37.5, 127)', 'permission denied');

-- service_role은 upsert·조회·삭제
set role service_role;
insert into public.parking_lots (lot_no, name, kind, lat, lng, fee_info, basic_minutes, basic_won, extra_minutes, extra_won)
values ('123-1-000001', '성수1가 공영주차장', 'public', 37.5445, 127.0557, '유료', 30, 1000, 10, 500);
insert into public.parking_lots (lot_no, name, kind, lat, lng, fee_info)
values ('123-1-000001', '이름 바뀐 주차장', 'public', 37.5445, 127.0557, '무료')
on conflict (lot_no) do update set name = excluded.name, fee_info = excluded.fee_info, synced_at = now();
select pg_temp.ok((select name = '이름 바뀐 주차장' and fee_info = '무료' from public.parking_lots where lot_no = '123-1-000001'), 'upsert');
select pg_temp.ok((select count(*) = 1 from public.parking_lots where lat between 37.54 and 37.55 and lng between 127.05 and 127.06), '사각형 조회');
select pg_temp.expect('insert into public.parking_lots (lot_no, name, lat, lng) values (''y'', ''y'', 40, 127)', '23514');
select pg_temp.expect('insert into public.parking_lots (lot_no, name, kind, lat, lng) values (''y'', ''y'', ''etc'', 37.5, 127)', '23514');
select pg_temp.expect('insert into public.parking_lots (lot_no, name, lat, lng, basic_won) values (''y'', ''y'', 37.5, 127, -1)', '23514');
delete from public.parking_lots where synced_at < now() + interval '1 second';
select pg_temp.ok((select count(*) = 0 from public.parking_lots), '삭제');
reset role;
select '주차장 표 DB 테스트 통과';
