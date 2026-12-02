# 문장 추천과 장소 투표

상태: 1차 구현(2026-12-02, 운영 미반영). 빌드 8 대상.
계약: `docs/api-contract.md` "문장 추천과 투표 — `polls` 함수". 마이그레이션: `20261202200000_prompt_polls.sql`.

사용자 요청: "성수 토요일 맛집 추천해줘"처럼 쓰거나 말하면 후보를 추천하고, 그 후보로 투표를 만들어 카카오톡으로 보낸다. 저장해 두고 잊은 곳을 친구와의 실제 약속으로 잇는다.

## 1. 흐름과 화면

1. 홈 "어디로 갈지 같이 정하기": 문장을 쓰거나 iPhone 키보드 받아쓰기로 말한다. 앱은 마이크 권한을 요청하지 않는다.
2. 추천 받기 `/poll/new`: 서버가 지역·날짜·종류·키워드를 뽑아 칩으로 보여 준다. 지역을 찾았으면 바로 후보까지 고른다. 조건을 고치면 후보를 지우고 다시 추천받게 한다. 이해하지 못했거나 한도에 닿았으면 칩으로 직접 고른다.
3. 후보 3~5곳: 저장한 곳은 배지와 이유 한 줄("3주 전에 저장하고 아직 안 간 곳")을 보여 준다. 빼기, 바꾸기, 더 넣기를 할 수 있고 2곳부터 보낼 수 있다.
4. "투표로 보내기": 링크를 만들고 iOS 공유 창을 연다. 사용자가 카카오톡을 고른다.
5. 친구는 웹에서 여러 곳을 골라 투표한다. 투표하기 전에는 득표를 숨겨 먼저 나온 결과에 끌려가지 않게 한다.
6. 만든 사람은 `/poll`(목록)과 `/poll/[id]`(결과)에서 득표를 보고, 정하거나 정하지 않고 마감한다. 정한 곳은 지도로 열거나 한 칸짜리 코스로 저장한다. 투표 알림(원격 푸시)은 1차에 없다.

## 2. 데이터

| 테이블 | 내용 |
| --- | --- |
| `polls` | 만든 사람, 링크 토큰, 지역·날짜·종류, 마감·삭제 시각, 정한 곳, 숨김 시각 |
| `poll_options` | 후보 2~5곳의 이름·주소·종류·좌표 복사본. 저장 장소 id는 만든 사람에게만 보인다 |
| `poll_voters`, `poll_votes` | 익명 투표. 브라우저·IP는 링크마다 다른 HMAC |
| `poll_reports` | 신고 사유 |

- 다섯 테이블 모두 anon·authenticated·service_role의 직접 접근을 막았다. 만든 사람은 사용자 토큰으로 security definer RPC 4개, 웹은 Edge Function이 service_role로 RPC 4개만 부른다.
- 지도 링크는 저장하지 않고 응답할 때 이름·주소·좌표로 만든다.
- 제목은 지역·종류·날짜로 만든다. 자유 입력 제목은 받지 않는다.

## 3. 문장에서 조건 뽑기

- Claude Haiku 5.5(`thinking: disabled`, temperature 미지정, 최대 200토큰)는 `region`·`day`·`kind`·`keyword`만 JSON으로 돌려준다.
- 지역과 키워드는 문장에 있는 글자일 때만 받는다. 모델이 지어낸 값과 주입된 값을 버린다.
- 날짜는 모델이 요일 코드("sat", "next_sat", "12-24")만 고르고 서버가 한국 달력으로 계산한다.
- 한도를 셀 수 없으면 Claude를 부르지 않는다. 칩으로 같은 일을 할 수 있어 비용 상한을 우선했다.

## 4. 후보 고르기 (규칙)

1. 지역 중심: 시·도(반경 20km)와 시·군, "성동구"처럼 끝까지 적은 구(10km) → 지하철역(1.5km) → 주소 검색의 동(1.5km) → 이름이 같은 장소. "강남"은 역으로 본다. 넓은 지역은 주소에 지역 이름이 있는 저장 장소도 넣는다. 아무 가게나 중심으로 삼지 않는다.
2. 저장 장소: 안 간 곳, 같은 이름을 다녀온 적 없는 곳, 약속 날짜 전에 끝나지 않는 곳 중 지역·종류·키워드가 맞는 곳. 마감이 가까운 순, 오래 잊은 순으로 5곳까지 고른다.
3. 저장 장소가 3곳이 안 되면 카카오 검색으로 4곳까지 채운다. 저장했거나 다녀온 이름은 뺀다. 나머지는 바꾸기용 예비(10곳)로 준다.
4. 이유는 템플릿이다. 영업 시간·예약 가능 여부는 알 수 없어 말하지 않는다.

## 5. 개인정보와 악용

| 위험 | 대응 |
| --- | --- |
| 추천 문장에 사생활이 들어감 | DB·로그에 남기지 않는다. Claude에 보낸다고 입력칸 아래에 알린다. Claude 오류 본문도 로그에 넣지 않는다 |
| 링크로 만든 사람이 드러남 | 이름·이메일·메모·캡션·영상 링크·저장 시점·저장 장소 id를 싣지 않는다 |
| 집 주소 공개 | 직접 추가하거나 고친 장소가 있으면 앱이 이름을 보여 주며 묻고, 서버도 확인한 장소 id를 하나씩 검사한다 |
| 링크 추측 | 무작위 122비트. 32자 hex가 아니면 DB를 부르지 않는다 |
| 검색 노출·링크 유출 | `noindex` 메타·헤더, `Referrer-Policy: no-referrer`, 호스팅 요청 로그 비활성화 |
| 중복 투표 | 브라우저마다 무작위 값 하나. 다시 투표하면 바뀐다. 브라우저를 바꾸면 한 번 더 할 수 있다 |
| 도배 | 같은 IP 20명(통신사·회사 IP 공유를 감안), 투표 하나 100명, IP당 시간 60회. DB가 투표 행을 잠그고 센다 |
| IP 저장 | 원문을 저장하지 않는다. 투표·신고에는 링크별 HMAC, 호출 카운터에는 기존 방식 HMAC을 쓴다. 솔트가 없으면 거절한다 |
| XSS | 웹은 `textContent`만 쓴다. CSP `default-src 'none'`, 인라인 스크립트 없음, 지도 도메인 링크만 연다 |
| 스팸·피싱 링크 | 자유 제목·URL이 없다. 이름·주소에 `://`, 제어 문자, 글자 방향을 바꾸는 문자를 금지한다. 회원 하루 10개 |
| 신고 | 서로 다른 IP 3곳에서 신고하면 링크를 닫는다. 장난 신고로 닫힐 수 있지만 다시 만들면 되므로 공개를 막는 편을 선택했다 |

- 마감 7일, 삭제 14일. 14일이 지나면 바로 열 수 없고, 누군가 투표 목록이나 링크(만료된 링크 포함)를 열 때 DB에서 지운다. pg_cron은 쓰지 않는다. 회원을 지우면 투표도 함께 지운다.
- 신고 확인과 복구는 SQL Editor에서 한다: `select p.id, p.region_label, r.reason, r.created_at from public.polls p join public.poll_reports r on r.poll_id = p.id order by r.created_at desc;` 복구는 신고 행을 지우고 `hidden_at = null`로 바꾼다. 관리자 화면 탭은 다음 차수에 넣는다.
- App Store 심사 1.2(사용자 생성 콘텐츠): 공개되는 것은 장소 정보뿐이며 신고·자동 숨김·만든 사람 삭제가 있다.

## 6. 한도와 비용

| 항목 | 한도 | 비용 |
| --- | --- | --- |
| 문장 분석 | 회원 하루 20, 전체 하루 200 | 한 번에 입력 약 700·출력 약 60토큰. 100만 토큰당 $0.10·$0.50 기준 약 $0.0001. 한도를 매일 다 써도 월 약 $0.6(약 900원) |
| 추천 | 회원 시간 20, 하루 60 | 카카오 최대 4번 호출. 카카오 무료 쿼터 안에서 쓴다 |
| 투표 만들기 | 회원 하루 10개(지워도 줄지 않음), 보관 30개 | 없음 |
| 웹 조회·투표 | IP 시간 240·60 | Supabase 무료 한도(함수 호출 월 50만) 안, 정적 페이지 무료 |

한도는 코드 상수다. `app_settings`에 키를 추가하려면 `app_setting_specs()`·`admin_list_settings()`를 다시 정의해야 하고, 아직 적용되지 않은 `20261202190000_course_community.sql`과 충돌한다. 두 마이그레이션이 모두 운영에 반영된 뒤 관리자 한도 탭에 옮긴다. Claude 토큰은 기존 outcome `course_taste`("비용만 세는 보조 호출")로 기록해 관리자 함수도 바꾸지 않았다.

## 7. 웹 호스팅

| 후보 | 비용 | HTML | 링크별 미리보기 | 조건 |
| --- | --- | --- | --- | --- |
| **Cloudflare Workers Static Assets (권장)** | 정적 요청 무료·무제한, Worker 실행은 하루 10만 회까지 무료 | 가능, `_headers` | Worker 하나를 추가하면 링크별 `og` 생성 가능 | 공식 문서가 새 정적 사이트에 Workers를 권장. `*.workers.dev` 무료, 자체 도메인 연결 가능 |
| Cloudflare Pages | 같음 | 가능 | Pages Functions로 가능 | 쓸 수 있지만 새 프로젝트에는 Workers를 권장한다고 안내한다 |
| GitHub Pages | 무료 | 가능 | 불가 (정적만) | 온라인 사업용 호스팅으로 쓰는 것을 금지. Free 계정은 공개 저장소만. 응답 헤더 설정은 문서에서 확인 못 함 |
| Vercel Hobby | 무료 | 가능 | 가능 | 개인·비상업용 조건이 알려져 있으나 이번에 읽은 공식 문서에서는 확인 못 함 |
| Supabase Edge Function | 무료 | **불가** | 불가 | 공식 문서: 커스텀 도메인이 아니면 GET의 `text/html`을 `text/plain`으로 바꾼다 |

출처(2026-12-02 확인): [Supabase Functions 한도](https://supabase.com/docs/guides/functions/limits), [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/), [Cloudflare Pages](https://developers.cloudflare.com/pages/), [Pages Functions 요금](https://developers.cloudflare.com/pages/functions/pricing/), [GitHub Pages 한도](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), [Vercel 공정 사용](https://vercel.com/docs/limits/fair-use-guidelines), [Claude 요금](https://platform.claude.com/docs/en/about-claude/pricing).

카카오톡이 미리보기를 만들 때 JavaScript를 실행하는지는 공식 문서에서 확인하지 못했다. 공통 미리보기는 정적 `og` 태그로 넣어 영향을 받지 않는다. `og:image`는 도메인을 정한 뒤 넣는다.

## 8. 운영 반영 순서

1. 사용자: Cloudflare 무료 가입(카드 불필요한 무료 플랜), `workers.dev` 서브도메인 정하기.
2. 사용자: `web/poll`에서 `npx wrangler login`(브라우저 승인) → `npx wrangler deploy`. 나온 주소를 기록한다.
3. `supabase db push` — `20261202190000_course_community.sql`을 나중에 올리면 번호가 더 앞이라 `--include-all`이 필요하다. 되도록 190000을 먼저 반영한다.
4. 사용자: `supabase secrets set POLL_WEB_BASE_URL=https://<정한 주소>`. `ANALYZE_IP_SALT`·`KAKAO_REST_API_KEY`·`ANTHROPIC_API_KEY`는 이미 있는 값을 쓴다.
5. `supabase functions deploy polls --no-verify-jwt` (CI 배포 단계에도 추가했다).
6. 개인정보 처리방침(`docs/privacy.md`) 게시, 빌드 8.

`POLL_WEB_BASE_URL`이 없으면 추천까지 동작하고 투표 만들기만 "준비하고 있어요"로 답한다. 2~5단계 순서가 섞여도 기존 기능에는 영향이 없다.

## 9. 결정 대기 (권장안으로 만들었다)

1. 호스팅: Cloudflare Workers Static Assets.
2. 투표자 닉네임: 받지 않는다. 개인정보·사칭·욕설 문제가 없고 바로 투표할 수 있다. 누가 골랐는지 알고 싶다는 요구가 생기면 선택 입력으로 추가한다.

## 10. 로컬 확인

- `tests/db/run.sh`: 빈 `postgres:16`에 전체 마이그레이션을 적용하고 권한·익명 접근·마감·도배·삭제를 확인한다.
- `tests/db/dev.sh`: 같은 DB에 PostgREST, `polls` 함수, 웹 페이지를 붙여 `http://localhost:8788`로 띄운다. 로그인·카카오·Claude는 가짜다. 시뮬레이터 앱은 `EXPO_PUBLIC_SUPABASE_URL=http://localhost:8788`로 붙는다.
