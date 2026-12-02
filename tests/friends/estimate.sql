-- 합성 데이터로 같은 가게를 얼마나 알아보는지, 다른 가게를 얼마나 잘못 묶는지 센다. 가정은 docs/product/friends-overlap.md 5절.
\set VERBOSITY terse
do $$ begin perform setseed(0.42); end $$;
create temp table est (kind text, same_video double precision, n integer, hit integer);
-- 한 번 저장할 때의 표기: 이름 변형, 좌표 오차, 주소 유무
create function t.variant(p_lat double precision, p_addr text, p_name text, p_noise double precision, p_vary double precision, p_nogeo double precision)
returns table (name text, addr text, lat double precision, lng double precision) language plpgsql as $$
declare r double precision := random(); g double precision := random(); z double precision := sqrt(-2 * ln(1 - random())) * cos(2 * pi() * random()); w double precision := sqrt(-2 * ln(1 - random())) * cos(2 * pi() * random());
begin
  name := case when r < p_vary * 0.5 then p_name || ' 성수점' when r < p_vary * 0.75 then '카페 ' || p_name when r < p_vary then p_name || ' Seongsu' else p_name end;
  addr := case when random() < 0.6 then p_addr end;
  if g < p_nogeo then lat := null; lng := null;
  elsif g < p_nogeo + (1 - p_nogeo) * 0.6 then lat := p_lat; lng := 127.05;                 -- 카카오 검색 좌표
  else lat := p_lat + z * p_noise / 111320; lng := 127.05 + w * p_noise / 88300; end if;      -- 위치 태그 등
  return next;
end $$;
\echo === 같은 가게를 저장한 두 사람의 판정 성공률 (시나리오마다 4,000쌍)
\echo 같은영상비율 | 좌표오차m | 표기차이 | 좌표없음 | 성공률
do $$
declare s record; k integer; a record; b record; hit integer;
begin
  for s in select * from (values (0.0, 30, 0.15, 0.1), (0.0, 30, 0.3, 0.25), (0.0, 60, 0.3, 0.25), (0.3, 30, 0.15, 0.1), (0.3, 30, 0.3, 0.25), (0.6, 30, 0.3, 0.25)) v (sv, noise, vary, nogeo) loop
    hit := 0;
    for k in 1..4000 loop
      select * into a from t.variant(37.54, '서울 성동구 왕십리로 ' || k, '가게' || k, s.noise, s.vary, s.nogeo);
      if random() < s.sv then b := a; else select * into b from t.variant(37.54, '서울 성동구 왕십리로 ' || k, '가게' || k, s.noise, s.vary, s.nogeo); end if;
      if public.friend_same_place(a.name, a.addr, a.lat, a.lng, b.name, b.addr, b.lat, b.lng) then hit := hit + 1; end if;
    end loop;
    insert into est values (format('%s|%s|%s|%s', s.sv, s.noise, s.vary, s.nogeo), s.sv, 4000, hit);
  end loop;
end $$;
select kind, round(100.0 * hit / n, 1) || '%' from est;
\echo === 다른 가게를 같은 가게로 묶은 수 (각 4,000쌍)
do $$
declare k integer; a record; b record; c1 integer := 0; c2 integer := 0; c3 integer := 0;
begin
  for k in 1..4000 loop
    select * into a from t.variant(37.54, '서울 성동구 왕십리로 ' || k, '가게' || k, 30, 0.3, 0);
    -- 옆 가게(이름 다름, 20m)
    select * into b from t.variant(37.5402, '서울 성동구 왕십리로 ' || k + 1, '다른집' || k, 30, 0.3, 0);
    if public.friend_same_place(a.name, a.addr, a.lat, a.lng, b.name, b.addr, b.lat, b.lng) then c1 := c1 + 1; end if;
    -- 같은 체인의 60m 떨어진 두 매장 (지점 표기는 30%만)
    if public.friend_same_place('스타벅스' || case when random() < 0.3 then ' 성수점' else '' end, a.addr, a.lat, a.lng,
         '스타벅스' || case when random() < 0.3 then ' 성수역점' else '' end, b.addr, b.lat + 0.00036, b.lng) then c2 := c2 + 1; end if;
    -- 목록에 없는 소규모 체인의 40m 떨어진 두 매장 (지점 표기 30%)
    if public.friend_same_place('동네체인' || case when random() < 0.3 then ' 1호점' else '' end, a.addr, a.lat, a.lng,
         '동네체인' || case when random() < 0.3 then ' 2호점' else '' end, b.addr, a.lat + 0.00036, b.lng) then c3 := c3 + 1; end if;
  end loop;
  raise notice '이름이 다른 옆 가게 % / 4000, 큰 체인 60m 두 매장 % / 4000, 목록에 없는 체인 40m 두 매장 % / 4000', c1, c2, c3;
end $$;
\echo === 이름 유형별로 같은 가게(20m, 주소 없음)를 알아본 수. 흔한 이름·체인 규칙이 고유한 이름을 빼는지 본다 (손으로 정한 이름)
select kind, count(*) filter (where public.friend_same_place(a, null, 37.5, 127, b, null, 37.50018, 127)) || ' / ' || count(*)
  from (select '고유한 이름' kind, x a, x b from unnest(array['어니언', '대림창고', '난포', '온량', '소문난성수감자탕', '자그마치', '블루스퀘어', '오우드', '로우키', '센터커피', '메쉬커피', '밀도', '누메로', '할머니의레시피', '성수연방', '뚝섬미역국', '천상가옥', '카페 할아버지공장', '포배', '바이산', '텅 비어있는 삶', '도렐', '커피한약방', '을지면옥', '평양면옥', '우래옥', '명동교자', '광장시장 박가네', '통인시장 엽전도시락', '연남서식당', '망원동즉석우동', '프릳츠 커피', '앤트러사이트', '테라로사', '가배도', '오랑오랑', '호랑이', '식물', '온지음', '밍글스', '금돼지식당', '몽탄', '한강진역 버거집 롸카두들', '다운타우너', '호커스 포커스', '미미옥', '파이프그라운드', '리틀넥', '아우프글렛', '누하의 숲', '레이어드', '도토리가든', '카페 온화', '포인트오브뷰', '오브젝트', '땡스북스', '유어마인드', 'Cafe Layered', 'Center Coffee', 'Paul & Paulina', 'Table by Table']) x
        union all select '흔한 말로만 된 실제 상호', x, x from unnest(array['커피 하우스', '을지로 골목', '성수 다이닝', 'Kitchen House', '밥집', '한남 와인바', '연남 빵집', '안국 커피', '북촌 만두', '서촌 식당']) x
        union all select '기호 표기만 다름', a, b from (values ('Dr.Kim', 'Dr Kim'), ('카페 공-명', '카페 공명'), ('A&B 서점', 'A & B 서점'), ('로우키 커피', '로우키·커피'), ('오버코트(Overcote)', '오버코트 (Overcote)'), ('앤드,밀', '앤드밀'), ('몽탄!', '몽탄'), ('''오우드''', '오우드')) v (a, b)
        union all select '한쪽만 N호점', x, x || ' 1호점' from unnest(array['난포', '온량', '오우드', '몽탄']) x
        union all select '체인, 지점 없음', x, x from unnest(array['스타벅스', '인생네컷', '무신사 스토어 성수', '유니클로', '포토이즘']) x) t
 group by kind order by kind;
\echo === 두 사람이 N곳씩 저장했을 때 실제 겹침과 드러나는 겹침 (가게 2,000곳, 인기도 1/순위, 300번 평균)
create temp table shops as select g as id, sum(1.0 / (g + 20)) over (order by g) / sum(1.0 / (g + 20)) over () as cum from generate_series(1, 2000) g;
create index on shops (cum);
create function t.pick() returns integer language sql volatile as $$ select id from shops, (select random() r) x where cum >= x.r order by cum limit 1 $$;
\echo N | 취향을 나눈 비율(같은 영상) | 실제 겹침 | 성공률 45%일 때 | 70%일 때
do $$
declare n integer; sh double precision; k integer; tot bigint;
begin
  foreach n in array array[10, 30, 60, 100] loop
    foreach sh in array array[0, 0.1, 0.2]::double precision[] loop
      tot := 0;
      for k in 1..300 loop
        tot := tot + (with a as materialized (select t.pick() id from generate_series(1, n)),
                           b as materialized (select case when random() < sh then (select id from a offset (g * 7919 % n) limit 1) else t.pick() end id from generate_series(1, n) g)
                      select count(distinct a.id) from a join b using (id));
      end loop;
      raise notice '% | %%% | % | % | %', n, round(sh * 100), round(tot / 300.0, 1), round(tot / 300.0 * 0.45, 1), round(tot / 300.0 * 0.7, 1);
    end loop;
  end loop;
end $$;
