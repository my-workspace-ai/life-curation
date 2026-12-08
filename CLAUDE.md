# Life Curation — Claude Code 작업 맥락

> **결정의 원본은 claude.ai Project "life curation" 지식의 `decisions/decision-log.md`(ADR)다.**
> 이 파일과 다르면 결정 로그가 맞다. 결정 로그를 읽을 수 없는 환경이면 아래 "핵심 결정"을 기준으로 삼는다.
> 작업 중 새 결정이 나오거나 기존 결정이 바뀌면 사용자에게 한 줄로 알리고, 결정 로그(ADR)에 반영할 수 있게 요약을 남긴다.
> 확정되지 않은 방향은 "가안"으로 다룬다 (예: 가격 정책).

## 사용자와 일하는 방식
- **사용자에게 보이는 모든 글은 한국어로 쓴다.** 도구 호출 사이의 짧은 진행 안내, 표, 훅(Quality Guide 등) 응답, 하위 세션·에이전트에게 받은 보고를 전달하는 문장도 포함한다. 영어 시스템 메시지나 영어 도구 결과를 받은 직후에도 한국어로 이어 쓴다. 코드 식별자·명령어·오류 원문만 영어로 둔다.
- 답하기 전에 질문자의 의도를 인터뷰 형식으로 먼저 확인한다 (선택지 질문 1~4개).
- 사용자는 Kotlin/Spring 개발 경험이 있는 풀스택 개발자. 언어보다 최적 구조를 우선한다.
- 빠른 POC가 최우선. 비용은 최소로 (월 3만원 이하).
- **기술 결정은 오케스트레이터 세션이 내린다** (2026-12-01 사용자 위임). 구조·의존성·CI·배포 방식 같은 기술 선택은 사용자에게 묻지 않고 정해 진행하고, 근거와 ADR 요약을 보고에 남긴다. 하위 세션(maker)은 결정이 필요하면 사용자가 아니라 오케스트레이터에게 묻는다. 가격·약관 판단(HikerAPI 등)·비즈니스 방향·결제·계정·키는 계속 사용자가 정한다.
- 하위 세션은 승인 없이 동작하도록 오케스트레이터가 세션을 만들 때 권한 모드를 준다. 저장소에 `bypassPermissions` 설정은 커밋하지 않는다 (저장소를 받는 모든 로컬 환경에 걸리므로).
- 계정 생성, API 키 입력, 결제는 사용자가 직접 한다. Claude는 대신하지 않고, 단계와 명령을 준비한다.

## 저장소와 브랜치
- GitHub `my-workspace-ai/life-curation`
- **작업 브랜치: `redesign/expo-supabase`** (이 파일이 있는 브랜치). 재설계 코드만 있다.
- `main`은 재설계 이전 구버전(Spring Boot + Next.js + Python `poc.py`, 카카오 로그인·포트원 결제·어드민 포함). **건드리지 않는다.** 병합 시점·기존 기능 재사용 여부는 미결정 (ADR-022).

## 현재 상태 (2026-12-02)
- **이어받는 세션은 `docs/handoff.md`를 먼저 읽는다** (진행 중인 단계·막힌 곳·합의된 작업 방식).
- POC 실기기 검증 완료 (iOS 실기기, 2026-12-01). YouTube 쇼츠·Instagram 릴스 공유 → 결과 카드까지 동작. 테스트 138개 통과.
- Supabase 프로젝트 `txxxapjwlakspgzydgtl` (Free, 서울). secrets: `ANTHROPIC_API_KEY`, `YOUTUBE_API_KEY`, `HIKERAPI_KEY`.
- **디벨롭 진행 중** (사용자 합의 순서): ① 여러 장소 추출 ✅ → ② 지도 연동 ✅ → ③ 결과 화면 개선(썸네일) ✅ → ④ 저장 + My Page ✅ (코드 완료, 실기기·실 Supabase 미검증).
  - ① `analyze` 응답에 `places[]`(0~10개, 좌표 `lat`/`lng` 포함). `result`는 구버전 앱 호환용 deprecated(`places[0]`). Instagram 위치 태그는 이름이 맞는 장소에만 주소·좌표 적용. 결과 화면은 장소별 카드.
  - ② 장소마다 `naver_map_url`·`kakao_map_url`(웹 링크, 백엔드 `_shared/maps.ts`에서 조립, 유료 API 없음). 좌표 있으면 카카오 핀·네이버 좌표 중심. 결과 카드에 "네이버 지도"·"카카오맵" 버튼.
  - ③ 응답에 `thumbnailUrl`(YouTube snippet 최대 크기 / Instagram HikerAPI `thumbnail_url` / TikTok oEmbed). 결과 화면 = 게시물 요약 카드(썸네일·플랫폼·장소 수·캡션) + 번호 붙은 장소 카드. 썸네일 로드 실패 시 숨김. 테스트 174개 통과. QA 지적(서로게이트, 동네 태그 매칭, 잡담 속 배열 등) 반영 후 195개.
  - ④ 사용자 결정(2026-12-01): **카카오 로그인**(Supabase Auth Kakao, PKCE + `lifecuration://auth-callback`) / 분석 성공 시 **자동 저장** / **posts + places** 분리(`unique(user_id, post_key)` — post_key = 캐시 키, RLS 본인 조회·삭제만, 추가는 security definer RPC) / 썸네일 **Supabase Storage 복사**(`thumbnails/{uid}/`, 허용 CDN만).
    - 마이그레이션 `supabase/migrations/20261201100000_posts_places.sql` (로컬 Postgres 16에서 RLS·cascade·중복 방지 검증). 백엔드는 사용자 토큰으로 PostgREST·Storage를 호출(service_role 미사용). 같은 URL 재공유는 외부 호출 없이 저장분 응답.
    - 앱: 결과 화면 저장 안내, My Page(`/my`: 목록·지도·삭제·로그아웃), `AUTH_INVALID` 시 세션 갱신 후 재시도.
    - 토큰 확인(2026-12-02, `_shared/jwt.ts`): JWKS ES256 서명을 로컬에서 검증하고 HS256·모르는 kid·JWKS 장애·다른 iss·aud만 `GET /auth/v1/user`로 확인한다. 확인할 수 없으면 503 `SERVICE_UNAVAILABLE`, 무효(`user_banned` 포함)면 `AUTH_INVALID`. 로컬 검증은 로그아웃·정지 회원도 토큰 만료까지 통과시킨다.
    - 오케스트레이터 QA 반영: auth 401·403은 GoTrue 토큰 오류 코드일 때만 AUTH_INVALID(게이트웨이 키 오류로 전원 로그아웃 방지), 앱 signOut은 `scope: 'local'`, 요청 전체 마감 40초(`_shared/deadline.ts`, 썸네일보다 RPC 우선), 원본 썸네일 URL 보존(`thumbnail_source_url`), `X-Analyze-Cache: saved`.
    - 사용자 할 일: 카카오 개발자 앱·Supabase Kakao 공급자·Redirect URL 등록, 배포 순서 secrets(`ANALYZE_IP_SALT`) → `supabase db push` → 함수 배포 (`docs/setup.md` 6-1). 테스트 349개 통과(todo 1: Instagram /share/ 캐시 키, 다른 세션 범위).
  - ④ QA 반영(2026-12-01): 저장 중복 키 = 캐시 키(`posts.post_key`, `unique(user_id, post_key)`), 저장은 `save_analysis` security definer RPC로만(입력 상한 검증, 직접 INSERT 정책 없음), 요청 마감 40초(`_shared/deadline.ts`, 썸네일보다 RPC 우선), `AUTH_INVALID`는 GoTrue 토큰 오류 코드일 때만, 로그아웃은 `local` scope.
  - **analyze 보호(캐시·호출 제한)** ✅: 성공 결과 30일 캐시(키 = 플랫폼+게시물 ID, `X-Analyze-Cache: hit|miss|off|saved`), 회원당 시간 20·하루 50, 비로그인(익명 로그인 포함)은 IP당 시간 5·하루 10과 비로그인 전체 하루 30, 합산 전체 하루 150(캐시 미스만, 429 `RATE_LIMITED`, 관리자 한도 탭에서 조정), IP는 HMAC(`ANALYZE_IP_SALT`) 해시만 저장. DB 장애 시 fail-open. 마이그레이션 `20261201090000_analyze_cache_rate_limit.sql`, 회원별 한도 `20261202185000_user_rate_limits.sql`. HikerAPI 402·429면 Instagram만 잠시 503(`block:instagram`).
  - 처리 순서: 토큰 확인 → 저장분 조회 → 캐시 조회 → (Instagram) 막힘 확인 → 호출 한도 → 분석 → 캐시 저장(백그라운드) → 자동 저장 → 응답. 테스트 347개 통과(todo 2).
  - **운영 상태** (2026-12-07): 마이그레이션은 `20261202185000`까지와 `20261202200000`~`20261207010000` 적용, `20261202190000` 보류. 함수 `analyze`·`places`·`admin`·`polls`·`friend-alerts`·`friend-invite`·`parking-sync`·`naver-list-probe` 배포(빌드 9 서버, 차 코스·주차장, 네이버 리스트 가져오기와 끊김 대응 반영, 점검 cron 매일 09시 등록). `DATA_GO_KR_KEY`·`PARKING_SYNC_SECRET`을 등록했고 `parking_lots`에 17,850곳(요금 있는 곳 12,439곳)을 들여왔다(2026-12-06, `scripts/parking-sync-setup.sh --import-only`로 다시 들여온다). 빌드 9 앱과 투표 웹의 새 버전은 아직 올리지 않았다. secret `ANALYZE_IP_SALT`·`POLL_WEB_BASE_URL`·`FRIEND_ALERT_SECRET`·`EXPO_ACCESS_TOKEN`과 cron `friend-alerts` 등록, 투표 페이지 게시. GitHub Secrets가 없어 CI 함수 배포를 건너뛰므로 수동으로 배포한다. 빌드 8 기능의 실기기, 카카오톡 공유, 투표 접속 IP 구분은 확인 전이다.
  - 백엔드 미배포 상태면 실기기 앱은 구버전 서버(`result`만)도 1개짜리 `places`로 처리한다.
  - **관리자 화면** (2026-12-02): 앱 `/admin`(탭: 회원 / 사용 / 비용·수입). 회원 역할 `user_profiles.role`(`user`|`super_admin`, 가입 트리거 + backfill, 변경은 SQL Editor만). 최고 관리자에게만 "내 장소"에 "관리자" 링크. 데이터는 security definer RPC `admin_overview`·`admin_list_users`·`admin_daily_usage`·`admin_month_usage`로만 읽고 각 함수가 `is_super_admin()`을 검사(일반 회원 42501). 요청 기록 `analyze_events`(요청당 1행, service_role만, URL·캡션·IP 없음, BAD_REQUEST·UNSUPPORTED_URL 제외, 180일 정리): Claude 토큰·HikerAPI 호출·YouTube unit·캐시·결과. 비용 단가는 `app/src/lib/adminCost.ts` `COST_RATES`(HikerAPI 단가 미정 → "₩—"). 수입은 가안 가격 × 화면 입력 전환율 × 30일 활성 회원 시뮬레이션(저장 안 함). 마이그레이션 `20261202090000_admin.sql`, 지정 절차 `docs/setup.md` 6-2. **운영 반영 완료**(2026-12-02: db push·analyze 배포·super_admin 1명 지정).
  - **관리자 화면 고도화** (2026-12-02, 운영 반영 완료): 탭 지표(첫 탭) / 한도 / 실패 추가, 상단 80% 한도 경고. 지표는 `admin_core_metrics()`(저장 → 가 봤어요, 방문까지 일수, 주간 활성, 리마인드 → 방문, 코스 퍼널, 최고 관리자 데이터 제외). 리마인드 노출·코스 도착 알림 열람은 `reminder_events`(본인 것만 `log_reminder_shown`·`log_course_arrival_opened` RPC, 180일). 한도 9개는 `app_settings`(service_role만 읽기, `admin_set_setting`으로 범위 검증·이력)로 옮기고 `_shared/settings.ts`가 60초 캐시로 읽음(실패 시 코드 기본값). HikerAPI 잔액은 새 함수 `admin`이 `/sys/balance`로 조회(실패 시 요청 기록 추정). 실패 탭은 `admin_failure_insights()`(회원 식별자 없이, AI 장소만). 새 탭 코드는 `app/src/components/admin/`. 마이그레이션 `20261202180000_admin_insights.sql`, 설계 `docs/product/admin.md`.
  - **VIP 역할** (2026-12-02): `user` < `vip` < `super_admin`. 최고 관리자가 앱 "회원" 탭에서 일반 ↔ VIP 지정·해제(`admin_set_user_role`, 본인·최고 관리자 대상 불가, `role_updated_at/by` 기록). VIP = 가격 정책 도입 뒤 최고 등급 플랜 무료. 연결점 `my_plan()`(VIP·최고 관리자 `premium`, 나머지 `free`). 회원 목록 이메일은 `auth.users.email`이 비면 카카오 identity 이메일을 가려서 표시. 마이그레이션 `20261202100000_admin_vip_role.sql`.

  - **네이버 지도 리스트 가져오기** (2026-12-07, 빌드 10 후보, 서버는 운영 반영, 앱은 미반영): 네이버 지도 공개 리스트 링크(`naver.me`·`map.naver.com`·`m.map.naver.com`)를 공유하거나 붙여 넣으면 앱 `/import/naver`가 미리보기를 보여 주고, 확인하면 리스트 하나를 게시물 하나(`source_platform` `naver_list`, 장소 `origin` `naver`)로 저장한다. 서버는 places `naver-list-preview`·`naver-list-import` 액션과 RPC `import_naver_list`(한 번에 300곳, 회원당 리스트 50개, 마이그레이션 `20261206010000`)다. 네이버 비공식 경로라 약관 위험을 사용자가 감수하기로 했다. 친구 겹침은 저녁 묶음에서만 비교하고, 공유로 저장한 곳을 먼저 비교한다. 카카오맵은 정책상 가져오지 않고 안내만 한다. 설계 `docs/product/naver-list-import.md`. Edge Function에서 네이버를 불러도 막히지 않는 것은 점검 함수로 확인했다(2026-12-08). 비공개 리스트 응답과 로그인 회원의 실제 가져오기는 아직이다.
  - **차로 다니는 코스와 주차장** (2026-12-04, 빌드 10 후보, 서버와 요금 표는 2026-12-06 운영 반영, 앱은 미반영): 코스 만들기에서 "차로 다니세요?"를 한 번 묻고 기기에 기억한다(`lc.hasCar`, 설정 "코스"). 차 코스는 1km 안은 걸어서 묶고 차로 이동하는 구간을 줄인다(투표 코스 포함). 첫 장소와 차로 이동한 뒤의 장소마다 근처 주차장 한 곳과 더 싼 곳을 보여 준다(places `parking` 액션, 카카오 PK6). 공영 요금은 공공데이터 "전국주차장정보표준데이터"를 `parking_lots`로 들여와 맞춘다(함수 `parking-sync`, secret `DATA_GO_KR_KEY`, 마이그레이션 `20261204050000`). 키가 없으면 위치와 거리만 나온다. 설계 `docs/product/course-and-review.md` 4-5절, 앱 흐름 `docs/product/connected-flow.md` 17절, 사용자 절차 `docs/setup.md` 6-7. 첫 들여오기에서 API 경로와 필드 이름이 맞는 것을 확인했다. 실제 응답은 문서 예시와 달리 `response` 감싸기 없이 `{ header, body }`로 온다.
  - **빌드 9 통합** (2026-12-03, `redesign/expo-supabase`에 병합, 서버는 2026-12-04 운영 반영, 앱·웹 미반영, 실기기 미검증): 연결에서 다녀옴까지 화면을 이어서 안내(`docs/product/connected-flow.md`, 여정 점검 `docs/product/journey.md`).
    - 약속: 투표에 코스 붙이기, 약속 날짜와 링크 기간, 담기, 친구에게 보내기(`docs/product/prompt-poll.md` 11~14절), 약속 장소 주변 코스(`docs/product/course-and-review.md` 4-4절).
    - 친구: 수락하면 바로 연결, 초대에 붙이는 장소, 초대 페이지 함수 `friend-invite`(`docs/product/friends-overlap.md` 2-1·2-2절). 최대 5곳, 자동 채우기, 로그인 없는 공개는 가안.
    - 담았어요 표시와 담은 뒤의 연결 요청: `docs/product/connected-flow.md` 16절, 마이그레이션 `20261204040000`.
    - 의견 보내기: 앱 `/feedback`, 관리자 "의견" 탭(`docs/product/admin.md`).
    - 전문가 검토(2026-12-04): 친구 앱 투표, 다녀옴 한 번에 기록, 약속 다음 날 알림, 좌표와 종류 판정. 선정 이유는 `docs/product/expert-review.md`, 동작은 `docs/product/connected-flow.md` 11절.
    - 적용 순서 `20261203010000` → `020000` → `030000` → `120000` → `140000` → `150000` → `160000` → `20261204010000` → `20261204020000` → `20261204030000` → `20261204040000`, 이어서 함수 → 앱 → 투표 웹. 절차와 되돌리기는 `docs/setup.md` 6-6.
  - **빌드 8 통합** (2026-12-03, 투표와 서랍, 친구 기능의 서버는 운영 반영, 앱은 실기기 미검증): 컨셉 "시들기 전에, 같이 가요."(`docs/product/direction.md` 0절).
    - 문장 추천과 투표: 앱 `/poll`, 함수 `polls`, 웹 `web/poll`(주소 `https://life-curation-poll.lifecuration.workers.dev`, secret `POLL_WEB_BASE_URL`). 설계·반영 순서 `docs/product/prompt-poll.md`, 사용자 절차 `docs/setup.md` 6-3.
    - 책갈피 서랍: 앱 `/drawer`, 저장하고 38일 동안 안 간 곳을 내 장소 기본 목록에서 빼고 주간 로컬 알림을 보낸다. 배포할 함수 없음. 설계 `docs/product/bookmark-drawer.md`.
    - 친구 연결과 둘 다 찜한 곳(브랜치 `claude/build8-friends`): 앱 `/friends`(홈과 설정에서 진입), 저장할 때 겹침 안내, 저녁 알림 함수 `friend-alerts`. 저녁 19시(목요일 20시), 하루 3곳·주 5곳 상한은 확정(2026-12-03 사용자 위임, 오케스트레이터 결정). "같이 가자고 하기"는 겹친 곳의 id만 메모리로 넘겨 `/poll/new`에 투표 초안을 연다(준비 전이면 공유 창). 설계 `docs/product/friends-overlap.md`, 사용자 절차 `docs/setup.md` 6-4. 추천 화면의 후보는 앱이 켜져 있는 동안 30분 기억한다(`keepPollDraft`).
    - 옆으로 밀어 탭 이동과 키보드: 탭 첫 화면을 `components/TabSwipe.tsx`가 감싸고, 입력칸이 있는 화면은 `components/KeyboardForm.tsx`를 사용한다. 새 네이티브 의존성 없음. 설계 `docs/product/motion.md` 2-6·2-7절.
    - 마이그레이션은 `20261202200000_prompt_polls.sql` → `20261202210000_bookmark_drawer.sql` 순서로 적용한다(서랍은 투표 테이블이 없으면 실패). `20261202190000_course_community.sql`은 보류(`claude/course-community` 브랜치). DB 테스트는 `tests/db/run.sh`.

### POC 실기기 검증 결과 (2026-12-01)
| 항목 | 결과 |
|---|---|
| 공유 시트에 앱 표시 (iOS) | 됨. Personal Team(무료 계정)으로도 App Group 서명 통과 (빌드 8의 푸시 자격 추가 전) |
| 공유 payload | URL 한 개만 옴 (`shareType: "url"`). YouTube는 `?si=`, Instagram은 `?knvt=`/`?img_index=` 같은 추적 파라미터가 붙음 |
| YouTube 쇼츠 | 성공. 약 2초 |
| Instagram 릴스·게시물 | 메타 태그 방식은 서버·일반 네트워크 모두 로그인 페이지만 받아 항상 실패 → HikerAPI로 교체 후 성공. 약 2~5초 |
| TikTok | 미검증 (사용자 기기에 앱 없음) |
| Haiku 5.5 추출 품질 | 캡션에 가게명·주소가 있으면 정확. `thinking: disabled` 수용 |
| 한계 | 여러 곳을 정리한 게시물은 첫 곳만 추출하거나 장소를 못 찾음. 가게명이 사진 속 글자에만 있으면 추출 불가 |

### 로컬 빌드 주의 (iOS)
- Mac이 macOS 15(Sequoia)라 Xcode 26.3이 최신. Expo SDK 58의 `expo-modules-jsi`(58.0.24)가 Swift 6.2.4 동시성 검사로 컴파일되지 않는다 → `app/patches/expo-modules-jsi+58.0.24.patch`(`JavaScriptObject`를 `@unchecked Sendable`로)를 `patch-package`가 `npm install`/`npm ci` 뒤 `postinstall`로 자동 적용한다. 손으로 고칠 필요 없다. 이유·제거 조건은 `app/patches/README.md` (macOS·Xcode를 올려 패치 없이 빌드되면 지운다). `expo-modules-jsi` 버전이 바뀌면 패치를 다시 만든다.
- `app/.npmrc`에 `legacy-peer-deps=true`. Expo SDK 58의 react 19.3.0 고정과 react-dom 19.3.1 peer 범위가 충돌해 기본 설정으론 ERESOLVE로 설치가 실패한다. lockfile도 이 설정으로 만든다. SDK를 올려 충돌이 없어지면 지운다.
- 실기기 테스트는 Release 빌드(`npx expo run:ios --device <UDID> --configuration Release`)로 한다. Debug 빌드는 같은 Wi‑Fi의 Metro 접속이 필요한데 회사 네트워크에서 막혔다.
- 빌드 8부터 Push Notifications capability(`aps-environment`)가 들어간다. Personal Team(무료 계정)으로는 실기기 로컬 빌드에 서명할 수 없어 유료 팀으로 서명한다. 빌드 8의 EAS 빌드는 프로비저닝 프로필을 다시 만들어야 하므로 `--non-interactive` 없이 실행한다(`docs/setup.md` 6-4).

## 작업 방식: 오케스트레이터 + maker 서브에이전트 (ADR-015)
메인 세션이 오케스트레이터다: 작업 분배, 계약 관리, 병합, 결정 정리, 디자인 sync(사용자와 직접).
`.claude/agents/`에 등록된 서브에이전트에게 일을 나눈다.

| 에이전트 | 담당 | 범위 |
|---|---|---|
| `app-maker` | Expo 앱 | `app/` |
| `backend-maker` | Supabase Edge Functions | `supabase/` |
| `qa-maker` | 독립 검증 (만든 쪽과 분리) | `tests/e2e/`, 리뷰 보고 |

- 앱과 백엔드의 유일한 인터페이스는 `docs/api-contract.md`. 바꾸려면 오케스트레이터가 먼저 합의하고 양쪽에 알린다.
- 앱·백엔드는 병렬, QA는 둘이 끝난 뒤. 각자 브랜치(또는 worktree)에서 작업하고 오케스트레이터가 `redesign/expo-supabase`에 병합.
- 디자인 값은 `app/src/theme/tokens.ts`에만. 화면에 색 하드코딩 금지.

## 테스트
```bash
# 전체 (Node 22+, 설치 불필요 — 순수 로직 + 가짜 fetch)
node --experimental-strip-types --no-warnings --test \
  'supabase/functions/_shared/__tests__/*.test.ts' \
  'app/src/lib/__tests__/*.test.ts' \
  'tests/e2e/*.test.ts'
```
- strip-types는 상대 import에 `.ts` 확장자가 필요하다 (백엔드 코드는 Deno와 같이 `.ts`를 붙인다).
- Edge Function 핸들러는 `handleAnalyze(req, deps)` 순수 함수로 분리돼 있고 `index.ts`는 얇은 진입점.

---

## 핵심 결정 (요약, 원본은 결정 로그)
| 영역 | 결정 | ADR |
|---|---|---|
| 서비스 | 쇼츠·릴스·틱톡을 공유 한 번으로 저장 → 게시글 캡션을 AI가 분석해 장소 정리 → My Page. 이후 AI 추천·여행 코스 | 001 |
| 앱 | Expo (React Native) + `expo-sharing`, 설치형 앱 (PWA 아님 — iOS PWA는 공유 시트 대상 불가) | 010 |
| 백엔드 | Supabase Edge Functions (TypeScript/Deno), 직접 운영하는 서버 없음 | 009 |
| DB | Supabase Postgres + pgvector | 006 |
| 분석 입력 | 게시글 캡션(제목·설명·해시태그)만. 자막·영상 미사용 | 011 |
| 분석 모델 | Claude Haiku 5.5 (`claude-haiku-5-5`). temperature 미지정(보내면 400), `thinking: {type: "disabled"}` | 020 |
| RAG | MVP는 저장 장소를 텍스트로 통째 전달, 데이터 증가 시 pgvector로 ~20개 선별 | 007 |
| 분석 실패 처리 | 별도 마일스톤 (POC·MVP 범위 아님) | 013 |
| 디자인 | 깔끔·미니멀. 시그니처 Coral 라이트 #FF6B57 / 다크 #FF8574 (아쉬우면 Ultramarine #3D4BFF / #6E78FF). 메뉴바·칩은 연한 회색 | 016–018 |
| 인프라 | 무료 티어 중심. POC·베타는 Supabase Free + Expo 무료 + Claude 선불. 정식 출시 때 Supabase Pro 검토 | 019 |
| 가격 | **가안** — 무료 ₩0 / 스타터 ₩2,900 / 프리미엄 ₩6,900. 비즈니스 전략과 함께 나중에 확정. 결제 구현 금지 | 021 |

### 플랫폼별 캡션 수집 (ADR-011)
| 플랫폼 | 방법 | 주의 |
|---|---|---|
| YouTube | Data API `videos.list` (snippet), 키는 `X-Goog-Api-Key` 헤더 | 키가 로그·응답에 새지 않게 |
| TikTok | oEmbed `https://www.tiktok.com/oembed?url=...` (인증 불필요), `title` = 캡션 | 기존 Embed Videos 종료 예정 공지 → 응답 변경 가능 |
| Instagram | HikerAPI(유료 외부 API) `GET /v1/media/by/code`, 키는 `x-access-key` 헤더. `caption_text`와 위치 태그(`location`)를 합쳐 캡션으로 만듦. `/share/`는 리다이렉트로 게시물 코드만 얻음 | 비공식 수집 대행이라 약관 회색지대(**가안**, ADR 반영 대기). 공식 oEmbed는 추출·저장 금지, Business Discovery는 username이 필요해 불가 |
- YouTube·TikTok은 위치 태그를 공식 경로로 받기 어려워 캡션 본문·해시태그에서 추출. Instagram은 HikerAPI가 위치 태그(장소명·주소·좌표)를 준다. Claude 입력 캡션은 6,000자 제한.

### 처리 흐름 — `analyze`
공유 → 앱이 텍스트에서 URL 추출 → `POST /functions/v1/analyze {url}` (헤더 `Authorization: Bearer` + `apikey`) → 플랫폼 판별·정규화 → 캡션 수집 → Claude로 JSON 추출 → 로그 + 응답. 계약 상세는 `docs/api-contract.md`.

### 데이터 설계 (POC는 DB 저장 안 함)
```sql
places (
  id UUID PRIMARY KEY, user_id UUID REFERENCES auth.users(id),
  source_url VARCHAR, source_platform VARCHAR, caption TEXT,
  place_name VARCHAR, address VARCHAR, category VARCHAR,
  recommended_menu JSONB, mood VARCHAR,
  naver_map_url VARCHAR, kakao_map_url VARCHAR, thumbnail_url VARCHAR,
  is_public BOOLEAN DEFAULT false, embedding vector(1536), created_at TIMESTAMP
)
```

## 프로젝트 구조
```
├── CLAUDE.md
├── .claude/agents/               ← app-maker, backend-maker, qa-maker
├── .github/workflows/ci.yml      ← 테스트·앱 타입 체크(main·redesign/expo-supabase push, PR) + redesign/expo-supabase 병합 시 analyze·places·admin·polls·friend-invite 자동 배포 (Secrets 필요, 수동 실행 가능)
├── docs/
│   ├── api-contract.md           ← 앱↔백엔드 유일한 계약
│   └── setup.md                  ← 사용자가 직접 할 계정·키·결제 단계
├── scripts/setup-backend.sh      ← 백엔드 원클릭 세팅
├── app/                          ← Expo SDK 58, Expo Router
│   ├── app.json / eas.json
│   ├── patches/                  ← patch-package 패치 (expo-modules-jsi Swift 6 우회, README에 제거 조건)
│   ├── plugins/share-extension/  ← 공유 확장 백그라운드 저장(config plugin + Swift, test.sh). docs/product/background-share.md
│   └── src/
│       ├── app/                  ← _layout, index, handle-share, +native-intent
│       ├── app/my.tsx            ← My Page (카카오 로그인, 저장 목록)
│       ├── app/admin.tsx         ← 관리자 화면 (super_admin만: 회원·사용·비용·수입)
│       ├── components/           ← Button, PlaceCard, Thumbnail, KakaoLoginButton 등
│       ├── lib/                  ← extractUrl, analyzeClient, analyzeWithAuth, authCallback, myPosts, saveNotice, supabase, auth (+ __tests__)
│       └── theme/                ← tokens.ts (라이트·다크), useTheme.ts
├── supabase/
│   ├── config.toml               ← [functions.analyze] verify_jwt = false
│   ├── migrations/               ← 캐시·호출 제한(090000), posts·places·thumbnails(100000), posts·places 권한(110000), 관리자(20261202090000: user_profiles·analyze_events·admin_* RPC), VIP 역할(20261202100000), 관리자 고도화(20261202180000: app_settings·reminder_events·지표·실패 RPC), 투표(20261202200000), 서랍(20261202210000), 친구(20261202220000~20261203000000), 빌드 9(20261203010000~20261204040000). 새 테이블은 GRANT를 직접 적는다 (기본 권한 없음)
│   └── functions/
│       ├── analyze/              ← index.ts(진입점), handler.ts, README.md
│       ├── polls/                ← 문장 추천·투표·약속 (회원 액션 + 웹 공개 액션)
│       ├── friend-invite/        ← 초대 페이지 조회 (로그인 없음, 초대 코드)
│       ├── friend-alerts/        ← 저녁 겹침 알림 (pg_cron, 전용 시크릿)
│       ├── admin/                ← 관리자 전용(HikerAPI 잔액). 사용자 토큰으로 is_super_admin() 확인
│       └── _shared/              ← platform, claude, places, maps, save·auth·posts·thumbnail·supabase·deadline(저장), guard·store(캐시·호출 제한), events(요청 기록), types, collectors/{youtube,tiktok,instagram} (+ __tests__)
├── web/poll/                     ← 투표 웹 페이지 (Cloudflare Workers Static Assets)
├── tests/db/                     ← 빈 Postgres에 전체 마이그레이션을 적용하는 DB 테스트 (run.sh)
└── tests/e2e/                    ← 공유 문구 → extractUrl → handleAnalyze 통합 테스트
```

## 개발 시 주의
- 공유 수신은 네이티브 코드 → **Expo Go 불가**, 개발 빌드(`npx expo run:*`) 필요. `expo-sharing`의 공유 수신은 문서상 실험적 기능 (대안: `expo-share-intent`).
- iOS는 공유 시 메인 앱이 열리는 방식. Share Extension의 App Group 때문에 iOS 실기기는 Apple 개발자 계정이 필요할 가능성이 높다.
- 로컬 백엔드(`127.0.0.1:54321`)는 폰·Android 에뮬레이터에서 안 보인다 → LAN IP 또는 `10.0.2.2`.
- `analyze`는 비로그인 호출도 받는다 (구버전 앱 호환·미리보기). IP·비로그인 전체 호출 제한이 있다. 회원 단위 한도는 적용했고(`rateLimitSubject`), 로그인 필수 전환은 베타 전에 검토.
- secret / service_role 키는 앱에 넣지 않는다.

## 미결정 사항
- 가격 정책 확정 (ADR-021 가안)
- 기존 main 처리와 병합 시점, 카카오 로그인·포트원 결제·어드민 재사용 여부 (ADR-022)
- 베타 때 iOS 포함 여부
- 베타 전 사용자당 저장 게시물 수 상한
- 캡션 분석 실패 영상 처리 (ADR-013), 한국 스토어 구독 수수료, 도메인
- Instagram 수집을 HikerAPI로 계속할지 (약관 회색지대, 정식 출시 전 재판단. 무료 100회 이후 비용)
- 응답의 deprecated `result` 제거 시점 (설치된 앱이 모두 `places`를 읽게 된 뒤)
- `analyze` 비로그인 호출을 언제 막을지 (로그인 필수 전환 시점)
- App Store 출시 시 Sign in with Apple(유료 개발자 계정)·앱 내 계정 삭제 — 4단계 범위 밖
