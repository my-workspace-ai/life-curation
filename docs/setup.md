# 세팅 가이드 — 사용자가 직접 해야 하는 것

코드·설정 파일은 저장소에 모두 준비돼 있다. 아래는 **계정 생성, API 키 발급, 결제**처럼 본인만 할 수 있는 단계다.
인프라 구성과 비용 근거는 결정 로그 ADR-019 (Project 지식 `decisions/decision-log.md`).

## 한눈에 보기

| 순서 | 할 일 | 비용 | 소요 |
|---|---|---|---|
| 0 | claude.ai에 GitHub 연결 | 무료 | 1분 |
| 1 | Supabase 가입 + 프로젝트 생성 | 무료 | 3분 |
| 2 | Claude API 키 발급 + 크레딧 충전 | 최소 $5 (선불) | 3분 |
| 3 | YouTube Data API 키 발급 | 무료 | 5분 |
| 4 | `bash scripts/setup-backend.sh` 실행 | — | 3분 |
| 5 | 내 폰에서 앱 실행 | 무료 | 10분+ |
| 6 | (베타) 지인에게 배포 | Android 무료 / iOS $99·년 | — |
| 7 | (선택) GitHub 자동 배포 | 무료 | 3분 |

## 0. claude.ai에 GitHub 연결
claude.ai → Settings → Connectors → GitHub 연결. 그래야 오케스트레이터 세션이 `my-workspace-ai/life-curation`에 커밋을 올릴 수 있다.

## 1. Supabase 프로젝트 (무료)
1. https://supabase.com 가입 → New project
2. 이름 `life-curation`, 리전은 **Northeast Asia (Seoul)** 권장, Free 플랜
3. DB 비밀번호는 비밀번호 관리자에 저장 (POC에서는 쓰지 않음)

무료 프로젝트는 1주일 동안 사용이 없으면 일시정지된다. 대시보드에서 언제든 다시 켤 수 있다.

## 2. Claude API 키
1. https://platform.claude.com → Settings → Billing에서 크레딧 충전 (최소 $5)
2. API Keys → Create Key → 복사해 둔다 (`sk-ant-...`)

분석 모델은 `claude-haiku-5-5` — 분석 1회 약 $0.0003, $5로 1만 회 이상.

## 3. YouTube Data API 키
1. https://console.cloud.google.com → 새 프로젝트 `life-curation`
2. API 및 서비스 → 라이브러리 → **YouTube Data API v3** → 사용 설정
3. 사용자 인증 정보 → 사용자 인증 정보 만들기 → API 키
4. 키 제한 → API 제한사항에서 **YouTube Data API v3만** 허용

## 4. 백엔드 한 번에 세팅
```bash
# Supabase CLI (macOS)
brew install supabase/tap/supabase

# 저장소 루트에서
bash scripts/setup-backend.sh
```
스크립트가 로그인 → 프로젝트 연결 → API 키 저장(화면에 안 보임) → DB 마이그레이션 적용(캐시·호출 제한 테이블) → `analyze` 배포 → `app/.env` 작성 → 동작 확인까지 한다.

이미 세팅을 끝냈다면 새 마이그레이션이 생길 때마다 저장소 루트에서 아래 세 줄을 순서대로 실행한다 (첫 줄은 처음 한 번만):
```bash
supabase secrets set ANALYZE_IP_SALT=$(openssl rand -hex 32)   # 처음 한 번만: 호출 제한용 IP 해시 키
supabase db push                                   # supabase/migrations/ 적용 (처음 한 번은 DB 비밀번호를 물을 수 있음)
supabase functions deploy analyze --no-verify-jwt
supabase functions deploy places --no-verify-jwt   # 장소 편집·검색·주변 추천
```

장소 검색·좌표 보강·주변 추천에는 카카오 REST API 키가 필요하다. 카카오 개발자 콘솔에서 앱의 **카카오맵 사용 설정을 켜고**(계정당 한 앱만 일간 무료 쿼터를 받는다) 키를 secret으로 넣는다. 키가 없으면 검색은 `CONFIG_MISSING`, 좌표 보강과 주변 추천의 카카오 결과는 건너뛴다.
```bash
supabase secrets set KAKAO_REST_API_KEY=<REST API 키>
```

마이그레이션은 아래 순서로 적용한다. 함수 배포보다 먼저 적용한다. 2026-12-03 기준 운영 DB에는 `20261203000000`까지 적용했다(`20261202190000`은 보류).

| 파일 | 내용 |
|---|---|
| `20261201090000_analyze_cache_rate_limit.sql` | 결과 캐시, 호출 제한 |
| `20261201100000_posts_places.sql` | posts·places, `save_analysis`, thumbnails 버킷 |
| `20261201110000_posts_places_grants.sql` | posts·places 조회·삭제 권한 |
| `20261202090000_admin.sql` | 관리자 역할, `analyze_events` |
| `20261202100000_admin_vip_role.sql` | VIP 역할 |
| `20261202110000_place_editing.sql` | 장소 추가·수정 RPC, `origin`·`updated_at` |
| `20261202120000_place_visits.sql` | 가 봤어요(`visited_at`·`visit_note`), `set_place_visit` |
| `20261202130000_courses.sql` | 코스와 후기 |
| `20261202140000_course_activation.sql` | 코스 시작 |
| `20261202150000_public_courses.sql` | 공개 코스 |
| `20261202160000_place_deadline.sql` | 마감일 |
| `20261202170000_course_moderation.sql` | 공개 코스 신고와 숨기기 |
| `20261202180000_admin_insights.sql` | 관리자 지표·한도·실패 |
| `20261202185000_user_rate_limits.sql` | 회원별 한도 |
| `20261202200000_prompt_polls.sql` | 문장 추천 투표. 서랍보다 먼저 적용한다 |
| `20261202210000_bookmark_drawer.sql` | 책갈피 서랍. 투표 테이블이 없으면 적용이 실패한다 |
| `20261202220000_friends_overlap.sql` | 친구 연결, 둘 다 찜한 곳 |
| `20261202230000_friend_alerts.sql` | 저장할 때의 겹침 안내, 저녁 알림 |
| `20261203000000_friend_alert_ran_where.sql` | 저녁 알림의 실행 기록 보완 |
| `20261203010000_poll_course.sql` | 투표에 코스 붙이기 |
| `20261203020000_plan_date.sql` | 약속 날짜와 링크 기간 |
| `20261203030000_received_plans.sql` | 받은 약속 담기 |
| `20261203120000_friend_direct_invite.sql` | 수락하면 바로 연결. 확인 숫자는 빌드 8이 만들거나 수락한 초대에만 사용한다 |
| `20261203140000_friend_invite_places.sql` | 초대에 붙이는 장소와 수락하면서 저장하기. `20261203120000` 다음에 적용한다 |
| `20261203150000_feedback.sql` | 의견 보내기와 관리자 의견 탭 |
| `20261203160000_plan_shares.sql` | 친구에게 약속 보내기. `20261203030000`과 `20261203140000` 다음에 적용한다 |
| `20261204010000_vote_shares.sql` | 정하기 전의 투표를 친구에게 보내기. `20261203160000` 다음에 적용한다 |
| `20261204020000_plan_lifecycle.sql` | 바로 약속, 약속 시간, 약속 취소. `20261204010000` 다음에 적용한다 |
| `20261204030000_visit_undo_drawer.sql` | 가 봤어요를 되돌리면 방문 전 서랍 예정일로 돌아간다. 서랍(`20261202210000`)이 있어야 한다 |
| `20261204040000_saved_mark_connect.sql` | 담았어요 표시, 약속을 담은 뒤의 연결 요청. `20261204020000` 다음에 적용한다 |

빌드 9의 열한 개(`20261203010000` → `20261203020000` → `20261203030000` → `20261203120000` → `20261203140000` → `20261203150000` → `20261203160000` → `20261204010000` → `20261204020000` → `20261204030000` → `20261204040000`)를 반영하는 순서는 6-6절에 있다.

Project ref와 publishable 키 위치는 스크립트가 안내한다. **secret / service_role 키는 앱에 넣지 않는다.**

## 5. 내 폰에서 앱 실행
```bash
cd app
npm install                 # 끝에 "Applying patches... expo-modules-jsi@58.0.24 ✔"가 나와야 한다 (app/.npmrc가 peer 충돌을 우회)
npx expo install --fix      # SDK 58에 맞게 버전 보정
npx expo prebuild
npx expo run:android        # Android 폰을 USB로 연결하거나 에뮬레이터
npx expo run:ios --device <UDID> --configuration Release   # iPhone 실기기 (Xcode에서 서명 팀 선택 필요)
```
- `npm install`/`npm ci` 뒤 `postinstall`이 `patch-package`로 `app/patches/`를 자동 적용한다. 지금은 macOS 15 + Xcode 26.3(Swift 6.2.4)에서 `expo-modules-jsi`가 컴파일되지 않는 문제를 우회하는 패치 하나뿐이다. 손으로 `node_modules`를 고칠 필요 없다. 이유와 제거 조건은 `app/patches/README.md`.
- `app/.npmrc`의 `legacy-peer-deps=true` 때문에 플래그 없이 `npm install`/`npm ci`가 된다. Expo SDK 58(react 19.3.0 고정)과 react-dom 19.3.1의 peer 범위 충돌 우회용이다. 지우면 ERESOLVE로 설치가 실패한다.
- `npx expo install --fix`로 `expo-modules-jsi` 버전이 바뀌면 패치가 "버전 불일치" 경고와 함께 건너뛰어진다 → iOS 빌드가 다시 깨지면 `app/patches/README.md`의 "다시 만드는 법"대로 새로 만든다.
- 실기기는 Release 빌드를 쓴다. Debug 빌드는 같은 Wi‑Fi의 Metro 접속이 필요하고 회사 네트워크에서는 막힐 수 있다.
- Expo Go로는 공유 수신이 동작하지 않는다 (네이티브 코드 필요).
- iPhone 실기기에서 Share Extension을 쓰려면 Apple 개발자 계정이 필요할 가능성이 높다. 시뮬레이터는 무료 계정으로 가능.
- 테스트: 유튜브/틱톡/인스타 앱에서 영상 공유 → Life Curation 선택 → 결과 카드 확인, Supabase 대시보드 → Edge Functions → analyze → Logs에서 로그 확인.

## 6. (베타) 지인 10명에게 배포
Expo 계정(무료)을 만들고 `npm i -g eas-cli && eas login`.

- **Android (무료):** `cd app && eas build --profile preview --platform android` → 나온 APK 링크를 공유하면 바로 설치. Play 스토어 내부 테스트를 쓰려면 Google Play 개발자 등록 $25(1회).
- **iOS ($99/년):** Apple Developer Program 가입 후 `eas build --profile production --platform ios` → `eas submit` → TestFlight로 초대.
- EAS 무료 플랜은 클라우드 빌드 횟수가 제한된다 (Android·iOS 각 15회). 내 Mac에서 직접 빌드하면 횟수를 쓰지 않는다.
- 클라우드 빌드에는 `app/.env`가 올라가지 않으므로 공개 값 두 개를 EAS에 등록한다:
  ```bash
  eas env:create --name EXPO_PUBLIC_SUPABASE_URL --value https://<ref>.supabase.co --environment preview --environment production --visibility plaintext
  eas env:create --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <publishable 키> --environment preview --environment production --visibility plaintext
  ```

## 6-1. 저장 + My Page: DB 마이그레이션과 카카오 로그인 (디벨롭 4단계)
> 이 단계는 클라우드 세션에서 Supabase·카카오 문서를 열어 볼 수 없어 **알려진 절차로 정리했다.** 메뉴 이름이 다르면 가장 가까운 항목을 찾고, 다른 점을 알려 주면 이 문서를 고친다.

### (1) DB 마이그레이션 적용 (배포 순서: secrets → db push → 함수 배포)
```bash
# 저장소 루트, supabase link 가 된 상태에서
supabase secrets set ANALYZE_IP_SALT=$(openssl rand -hex 32)   # 아직 안 했다면 (호출 제한용, 처음 한 번만)
supabase db push        # 캐시·호출 제한(20261201090000) + 저장(20261201100000: posts·places, save_analysis, thumbnails 버킷)
supabase functions deploy analyze --no-verify-jwt
```
대시보드 → Table Editor에 `posts`, `places`가 보이고, Storage에 `thumbnails`(Public) 버킷이 보이면 성공.

### (2) Kakao Developers 앱 (무료)
1. https://developers.kakao.com 로그인 → 내 애플리케이션 → 애플리케이션 추가 (앱 이름: Life Curation)
2. 앱 키 → **REST API 키** 복사 → Supabase의 *Client ID*
3. 카카오 로그인 → **활성화 ON**, Redirect URI 에 `https://<PROJECT_REF>.supabase.co/auth/v1/callback` 등록
4. 카카오 로그인 → 보안 → **Client Secret** 생성, 활성화 상태 "사용함" → Supabase의 *Client Secret*
5. 카카오 로그인 → 동의항목: 닉네임·프로필 사진 설정.
   - Supabase는 카카오 인가 요청에 이메일(`account_email`)을 항상 포함하고, 앱이 넘긴 scopes는 그 뒤에 추가될 뿐이다. 이메일 동의항목이 없으면 KOE205로 로그인이 실패한다.
   - 이메일 동의항목은 **비즈 앱**에서만 설정할 수 있으므로 앱 설정 → 비즈니스에서 개인 개발자 비즈 앱으로 전환(본인 인증)하고, 카카오계정(이메일)을 **선택 동의**로 설정한다.
6. 플랫폼: 웹 사이트 도메인에 `https://<PROJECT_REF>.supabase.co` 등록 (요구되면)

### (3) Supabase Auth 설정
1. 대시보드 → Authentication → Sign In / Providers → **Kakao** → Enable
   - Client ID = REST API 키, Client Secret = (2)-4의 값
   - "Allow users without an email"(이메일 없는 사용자 허용)을 활성화한다. 사용자가 이메일 선택 동의를 거부해도 로그인할 수 있다
2. Authentication → URL Configuration → **Redirect URLs**에 `lifecuration://auth-callback` 추가
   - 이게 없으면 로그인 후 앱으로 돌아오지 않고 Site URL로 간다.

### (4) 앱 재빌드 (함수는 (1)에서 배포)
```bash
cd app && npm install      # 새 네이티브 모듈 추가. patch-package가 Swift 패치를 자동 적용 (끝에 "Applying patches..." 확인)
npx expo run:ios --device <UDID> --configuration Release
```

### 실기기 확인
- My Page(내 장소) → 카카오로 로그인 → 카카오 로그인 화면 → 앱으로 돌아와 로그인 상태가 되는지
- 로그인 상태로 영상 공유 → 결과 화면에 "저장했어요" → My Page에 게시물·장소·썸네일이 보이는지
- 같은 영상을 다시 공유 → "이미 저장한 게시물이에요" (바로 나와야 함, 외부 호출 없음)
- My Page에서 게시물 삭제 → 목록에서 사라지고, 대시보드 Storage `thumbnails`에서도 파일이 지워지는지
- 로그아웃 후 공유 → 분석은 되고 "카카오로 로그인하면 자동으로 저장돼요"

## 6-2. 관리자 화면 (최고 관리자 지정)
앱 "내 장소" 화면의 **관리자** 링크와 `/admin` 화면은 `user_profiles.role = 'super_admin'`인 회원에게만 보인다. 데이터는 `admin_*` 함수가 매번 역할을 검사해서 내준다.

1. 마이그레이션을 적용한다. 함수 배포보다 먼저 한다.
   ```bash
   supabase db push --linked        # 20261202090000_admin.sql
   ```
2. 관리자로 쓸 계정으로 앱에서 카카오 로그인을 한 번 한다.
3. 대시보드 → SQL Editor에서 그 계정을 최고 관리자로 지정한다.
   ```sql
   -- 이메일 또는 카카오 닉네임으로 계정 찾기
   select id, email, raw_user_meta_data ->> 'name' as name, created_at from auth.users order by created_at desc;
   update public.user_profiles set role = 'super_admin' where user_id = '<위에서 찾은 id>';
   ```
4. 앱에서 "내 장소" 화면을 다시 연다. 로그아웃 옆에 **관리자**가 보이면 된다.

- 해제: `update public.user_profiles set role = 'user' where user_id = '<id>';`
- VIP: 최고 관리자는 앱 관리자 화면 "회원" 탭에서 회원을 눌러 VIP를 지정하거나 해제한다(`admin_set_user_role`, 마이그레이션 `20261202100000_admin_vip_role.sql`). VIP는 가격 정책이 도입되면 최고 등급 플랜을 결제 없이 쓴다. 지금은 `my_plan()`이 VIP·최고 관리자에게 `premium`을 돌려주는 것까지만 한다. 앱에서는 일반 ↔ VIP만 바꿀 수 있고 본인과 최고 관리자의 역할은 바꿀 수 없다.
- 사용 현황·비용은 `analyze_events` 기록으로 계산한다. 기록은 이 마이그레이션과 함수를 배포한 뒤부터 쌓인다. URL·캡션·IP는 저장하지 않고 180일 뒤 지운다.
- 비용 단가(환율 ₩1,400, Haiku 5.5 입력 $0.10·출력 $0.50 / 100만 토큰, HikerAPI 무료 100회)는 `app/src/lib/adminCost.ts`의 `COST_RATES`에 있다. HikerAPI 호출당 단가를 정하면 `hikerapiUsdPerCall`에 넣고 앱을 다시 빌드한다. 정하기 전에는 비용이 "₩—"로 나온다.
- 지표·한도·실패 탭(마이그레이션 `20261202180000_admin_insights.sql`, 함수 `admin`): `supabase db push --linked` → `analyze`·`places`·`admin` 함수 배포(병합 시 CI 자동) → 앱 새 빌드 순서로 반영한다. 새 secret은 없다(`admin`은 analyze와 같은 `HIKERAPI_KEY`를 사용한다). 한도는 관리자 화면 "한도" 탭에서 바꾸고, 바꾼 값은 1분 안에 함수에 적용된다. 지표 정의와 판단 근거는 `docs/product/admin.md`에 있다.

## 6-3. 투표 웹 페이지 (문장 추천과 투표)

설계와 호스팅 비교는 `docs/product/prompt-poll.md` 7~8절에 있다. 가입과 로그인은 직접 한다.

1. [Cloudflare](https://dash.cloudflare.com/sign-up)에 무료로 가입하고 Workers 메뉴에서 `workers.dev` 서브도메인을 `lifecuration`으로 정한다.
2. 투표 페이지를 올린다.

```bash
cd web/poll && npx wrangler login
```

```bash
cd web/poll && npx wrangler deploy
```

3. 배포 명령이 출력한 주소가 아래와 같은지 확인하고 서버에 설정한다. 주소 끝에 `/p`를 붙이지 않는다.

```bash
supabase secrets set POLL_WEB_BASE_URL=https://life-curation-poll.lifecuration.workers.dev
```

4. 마이그레이션(`20261202200000_prompt_polls.sql`, 이어서 `20261202210000_bookmark_drawer.sql`)을 올리고 `supabase functions deploy polls --no-verify-jwt`로 배포한다.

5. 준비 상태를 확인한다. `{"ok":true,"ready":true}`가 나와야 한다. `ready`가 `false`면 secret이나 마이그레이션이 빠진 상태이며 30초 뒤 다시 확인한다.

```bash
curl -s -X POST https://txxxapjwlakspgzydgtl.supabase.co/functions/v1/polls -H 'content-type: application/json' -d '{"action":"status"}'
```

6. 링크를 보내기 전에 투표자의 IP가 제대로 구분되는지 확인한다. 함수는 `cf-connecting-ip`를 읽고 없으면 `x-forwarded-for` 마지막 항목을 읽는다. Supabase 앞단이 어떤 값을 넘기는지는 배포한 뒤에만 알 수 있다. 이 값이 사용자마다 다르지 않고 프록시 주소로 묶이면 투표 하나에 8명까지만 투표할 수 있고 9번째 사람부터 `LIMIT_EXCEEDED`를 받는다. 조회(IP당 시간 240회)와 투표·신고(60회) 한도도 모든 사람이 함께 사용하게 된다.

   1. 앱에서 확인용 투표를 하나 만들고 같은 링크를 와이파이를 쓰는 컴퓨터와 와이파이를 끈 휴대전화(통신사 망)에서 열어 한 번씩 투표한다.
   2. SQL Editor에서 확인한다. `voters`와 `ips`가 모두 2면 정상이다. `ips`가 1이면 프록시 주소로 묶인 것이므로 링크를 보내지 말고 다음 단계로 간다.

   ```sql
   select count(*) as voters, count(distinct v.ip_key) as ips
   from public.poll_voters v
   where v.poll_id = (select id from public.polls order by created_at desc limit 1);
   ```

   3. 호출하는 쪽이 헤더를 위조할 수 있는지 확인한다. 아래 명령의 `<토큰>`에 링크의 32자를 넣어 두 번 실행한다(두 번째는 `voterId` 끝자리와 `cf-connecting-ip` 값을 바꾼다). 그 뒤 위 SQL에서 `voters`가 2 늘고 `ips`가 1 이하로 늘면 정상이다. `ips`가 2 늘면 함수가 위조한 IP를 받은 것이라 IP 한도를 피할 수 있다.

   ```bash
   curl -s -X POST https://txxxapjwlakspgzydgtl.supabase.co/functions/v1/polls -H 'content-type: application/json' -H 'cf-connecting-ip: 203.0.113.1' -H 'x-forwarded-for: 203.0.113.1' -d '{"action":"vote","token":"<토큰>","voterId":"00000000-0000-4000-8000-000000000001","positions":[0]}'
   ```

   4. 하나라도 정상이 아니면 `polls/handler.ts`의 `publicIp`가 읽는 헤더를 고치고 함수를 다시 배포한 뒤 1번부터 다시 확인한다. 확인용 투표는 앱에서 지운다.

7. 친구 초대 페이지(`/f`)와 미리보기 그림도 같은 명령으로 올라간다. `web/poll`을 먼저 배포하고 아래 명령이 `친구의 초대`와 `image/png`를 출력하는지 확인한 뒤 앱을 빌드한다. 순서가 바뀌면 초대 링크가 투표 페이지의 "투표를 찾을 수 없어요"로 열린다.

```bash
curl -s https://life-curation-poll.lifecuration.workers.dev/f | grep -o '친구의 초대' | head -1; curl -sI https://life-curation-poll.lifecuration.workers.dev/og.png | grep -i content-type
```

8. 초대 페이지에 초대한 사람의 장소를 보이려면 `20261203140000`을 적용하고 아래 함수를 배포한다. `web/poll`은 빌드 9 앱 다음에 배포한다(6-6절). 시크릿은 투표 함수의 `POLL_WEB_BASE_URL`과 `ANALYZE_IP_SALT`를 함께 사용한다. 7절의 Secrets를 등록하면 CI가 함께 배포한다. 함수가 없으면 페이지는 장소 없이 지금의 초대장을 보인다. 설치 주소가 정해지면 `web/poll/public/config.js`의 `APP_INSTALL_URL`에 적는다.

```bash
supabase functions deploy friend-invite --no-verify-jwt
curl -s -X POST https://txxxapjwlakspgzydgtl.supabase.co/functions/v1/friend-invite -H 'content-type: application/json' -d '{"code":"0000000000000000"}'
```

`NOT_FOUND`가 나오면 정상이다. 멈출 때는 `supabase functions delete friend-invite`를 실행한다.

## 6-4. 저녁 겹침 알림 (빌드 8, 사용자가 직접)
아래를 마치기 전에는 알림을 보내지 않는다. 저장할 때의 안내와 친구 목록은 마이그레이션(`20261202220000`, `20261202230000`, `20261203000000`)과 빌드 8만으로 동작한다. 시크릿 값은 대화나 저장소에 적지 않는다.

1. **APNs 키**: `cd app && eas credentials -p ios` → production → Push Notifications에서 키를 만들거나 올린다. Apple 개발자 팀에 APNs 키가 이미 있으면 그 키를 고른다. 앱 식별자의 Push Notifications capability는 빌드 8의 EAS 빌드에서 함께 켜진다. 이 빌드는 `--non-interactive` 없이 실행한다.
   ```bash
   cd app && eas build -p ios --profile production
   ```
   Apple 계정으로 로그인하고 프로비저닝 프로필을 다시 만들겠다고 물으면 동의한다(로그인은 직접 한다). 앞 빌드의 프로필에는 `aps-environment`가 없어 비대화형으로 올리면 서명에서 실패할 수 있다. 다음 빌드부터는 전처럼 `--non-interactive`로 올린다.
2. **Expo 액세스 토큰**: expo.dev → 조직 → Robot users에서 이 프로젝트용 토큰을 만들고 Project settings → Push notifications에서 Enhanced Push Security를 켠다. 켜면 토큰을 아는 다른 사람이 알림을 보낼 수 없다.
3. **함수 시크릿**: `bash scripts/setup-friend-alerts.sh`를 실행해 2번 토큰을 붙여 넣으면 함수 시크릿과 4번의 vault 값(`friend_alert_secret`)을 함께 등록한다(2026-12-03 등록). 직접 하려면 전용 시크릿을 만들어 등록한다. `service_role` 키를 cron에 넣지 않는다(pg_net 대기열에 헤더가 잠시 남는다).
   ```bash
   openssl rand -hex 32          # 출력한 값을 4번에서도 사용한다
   supabase secrets set FRIEND_ALERT_SECRET=<값> EXPO_ACCESS_TOKEN=<2번 토큰>
   supabase functions deploy friend-alerts --no-verify-jwt
   ```
   이 함수는 CI 자동 배포에 넣지 않았다.
4. **예약 실행**: 대시보드 → Integrations에서 Cron(`pg_cron`)과 `pg_net`을 켜고 SQL Editor에서 실행한다. cron은 UTC 기준이라 10~11시가 한국 시간 19~20시다. 보낼 시각과 중복은 서버가 확인하므로 20분마다 불러도 하루 한 통이다. 2026-12-03에 등록했고 운영의 작업은 시크릿이 vault에 있을 때만 요청하도록 `from`과 `where`를 추가했다.
   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co', 'friend_alert_url');
   select vault.create_secret('<3번 값>', 'friend_alert_secret');
   select cron.schedule('friend-alerts', '*/20 10-11 * * *', $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'friend_alert_url') || '/functions/v1/friend-alerts',
       headers := jsonb_build_object('Content-Type', 'application/json',
         'x-friend-alert-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'friend_alert_secret')),
       body := '{}'::jsonb,
       timeout_milliseconds := 120000)
   $$);
   ```
5. **확인**: 19시 이후 `select status_code, error_msg from net._http_response order by created desc limit 5;`가 200이고 함수 로그에 `[friend-alerts] prepared=… sent=…`가 있는지 본다. 404면 시크릿이 다르거나 등록되지 않았다.
6. **멈추기**: `select cron.unschedule('friend-alerts');` 또는 `supabase secrets unset FRIEND_ALERT_SECRET`.

APNs 키나 시크릿을 등록하기 전에도 앱과 서버는 동작한다. 다만 저녁 알림 스위치는 cron이 함수를 한 번 실행한 뒤에 켤 수 있다. 첫 실행은 등록한 기기가 없어도 기록되므로 cron을 등록하고 다음 실행(매일 19:00~20:40, 20분 간격)을 기다리거나 함수를 한 번 직접 호출한다. 마지막 실행에서 48시간이 지나면 스위치가 꺼진 것으로 보이고, 작업이 다시 돌면 다시 등록하지 않아도 켜진다.

실행할 때마다 Expo에 회원 정보 없이 요청해 서버의 인증(액세스 토큰)을 확인한다. 401이나 403이 세 번 이어지면 거절로 기록해 48시간 동안 스위치를 켤 수 없고, 다음 실행에서 Expo가 받아들이면 바로 풀린다. 토큰을 고친 뒤 바로 켜려면 함수를 한 번 직접 호출하거나 SQL Editor에서 `update public.friend_alert_health set rejected_at = null where only_row;`을 실행한다.

APNs 키가 없거나 잘못되면 스위치는 켜지지만 알림이 도착하지 않는다. 함수 로그의 `denied`가 자격 증명 오류로 거절된 기기 수다. 회원이 다른 프로젝트의 토큰을 등록해도 늘어나므로 알림을 받지 못한 기기가 있을 때 APNs 키를 확인할 때 참고한다.

자격은 `npx expo config --type introspect`와 `npx expo prebuild -p ios` 결과로 확인했다(2026-12-03). 메인 앱 entitlements에 `aps-environment`(`development`)와 App Group이 함께 들어가고 공유 확장에는 App Group만 있다. 값은 EAS의 App Store 서명에서 `production`으로 바뀌어야 하므로 빌드 8을 받은 뒤 TestFlight 기기에서 5번으로 확인한다.

빌드 8부터 `aps-environment` 자격이 들어가 무료 Apple 계정(Personal Team)으로는 실기기 로컬 빌드에 서명할 수 없다. 유료 팀으로 서명한다. 로컬에서 만든 개발 빌드의 푸시는 APNs 개발 환경을 사용한다.

## 6-5. 친구 연결과 저녁 알림 되돌리기 (사용자가 직접)

**친구 연결, 초대, 차단, 숨기기, 겹친 곳, 알림 등록이 모두 지워지며 복구할 수 없다.** 회원의 저장한 곳은 친구의 초대에서 저장한 것까지 남는다. 화면에서 감추기만 하려면 `docs/product/friends-overlap.md` 9절 6번처럼 앱 권한만 회수하고, 저녁 알림만 멈추려면 6-4의 6번을 실행한다.

1. 이후 마이그레이션이 친구 테이블이나 함수를 사용하는지 확인한다. 사용하면 그 마이그레이션부터 되돌린다. `20261203160000`을 적용했으면 6-6절의 "되돌리기" 1번을 먼저 실행한다.
2. 지우기 전에 데이터를 백업한다. 파일에는 친구 관계와 기기 토큰이 있으므로 저장소에 넣지 않는다.
   ```bash
   supabase db dump --linked --data-only --schema public -f <저장소 밖의 경로>
   ```
3. `supabase functions delete friend-invite`로 초대 페이지 조회를 지운다(배포하지 않았으면 건너뛴다). 저녁 작업을 멈춘다. `select cron.unschedule('friend-alerts');`를 실행하고 `supabase functions delete friend-alerts`로 함수를 지운다. 예약을 등록한 적이 없으면 건너뛴다. 다시 켜지 않을 생각이면 시크릿(`FRIEND_ALERT_SECRET`, `EXPO_ACCESS_TOKEN`)과 vault의 `friend_alert_url`, `friend_alert_secret`도 지운다.
4. SQL Editor에서 `set lc.rollback = 'friends';`를 첫 줄에 적고 `scripts/rollback/friends_down.sql`의 내용을 이어 붙여 한 번에 실행한다. 확인 값이 없거나 다른 객체가 의존하면 아무것도 지우지 않고 실패한다. 다른 요청이 5초 넘게 테이블을 잠그고 있어도 실패하므로 잠시 뒤 다시 실행한다.
5. 마이그레이션 기록을 되돌린다.
   ```bash
   supabase migration repair --linked --status reverted 20261202220000 20261202230000 20261203000000 20261203120000 20261203140000
   supabase migration list --linked
   ```
   4번이 성공한 뒤에 실행한다. 기록을 되돌린 동안 `supabase db push`를 실행하면 다섯 마이그레이션이 다시 적용되므로, 다시 적용하지 않으려면 다섯 파일을 저장소에서 지운다.
6. 설치된 앱의 친구 화면에는 "서버 업데이트가 끝나면 쓸 수 있어요"가 보이고 저장은 그대로 동작한다.

다시 적용할 때는 `supabase db push --linked`를 실행하고 6-4를 처음부터 진행한다. 분석 증거는 만료되지 않은 캐시(30일)에서만 다시 만들므로 그보다 오래된 저장은 비교하지 않는다.

2026-12-03에 로컬 postgres:16에서 적용, 되돌리기, 재적용을 확인했다. 되돌린 뒤의 함수, 테이블, 권한, 트리거, 정책, 제약은 적용하기 전과 같았다.

## 6-6. 빌드 9 반영과 되돌리기 (사용자가 직접)

1. `supabase db push --linked`로 아래 열한 개를 차례로 적용한다. 파일 번호 순서와 같다. `docs/privacy.md`를 함께 게시한다.

   | 순서 | 파일 | 앞서 필요한 것 |
   | --- | --- | --- |
   | 1 | `20261203010000_poll_course.sql` | 투표, 서랍 |
   | 2 | `20261203020000_plan_date.sql` | 1번 |
   | 3 | `20261203030000_received_plans.sql` | 2번 |
   | 4 | `20261203120000_friend_direct_invite.sql` | 친구 연결 |
   | 5 | `20261203140000_friend_invite_places.sql` | 4번 |
   | 6 | `20261203150000_feedback.sql` | 관리자 역할 |
   | 7 | `20261203160000_plan_shares.sql` | 3번, 5번 |
   | 8 | `20261204010000_vote_shares.sql` | 7번 |
   | 9 | `20261204020000_plan_lifecycle.sql` | 8번 |
   | 10 | `20261204030000_visit_undo_drawer.sql` | 서랍 |
   | 11 | `20261204040000_saved_mark_connect.sql` | 9번 |

2. 마이그레이션에 이어 바로 함수를 배포한다. 예전 `polls`는 투표를 보낸 알림에도 약속 알림 문구를 사용하고, 시간, 바로 약속, 취소를 받지 않는다. 마이그레이션만 적용했거나 함수만 예전 것으로 되돌린 동안 취소된 약속의 링크를 열면 예전 `polls`가 지역과 날짜 없이 제목을 만들어 " 어디로 갈까요?"로 보인다. 장소, 지역, 날짜는 보이지 않고 투표와 담기도 할 수 없으며 새 `polls`를 배포하면 "취소된 약속이에요"로 보인다. `friend-alerts`는 CI에 없으므로 직접 배포한다. `places`는 약속 장소 주변 코스와 업종 판정, `analyze`는 좌표와 마감일 판정, `admin`은 요청 본문 상한, `friend-alerts`는 `polls`와 함께 사용하는 발송 코드 때문에 다시 배포한다.

   ```bash
   supabase functions deploy polls --no-verify-jwt
   supabase functions deploy places --no-verify-jwt
   supabase functions deploy analyze --no-verify-jwt
   supabase functions deploy admin --no-verify-jwt
   supabase functions deploy friend-invite --no-verify-jwt
   supabase functions deploy friend-alerts --no-verify-jwt
   ```

3. 빌드 9를 올리고 받은 약속 화면(`/poll/received`)과 초대 수락 화면이 열리는지 확인한다. 빌드 8은 1번과 2번 뒤에도 전과 같이 동작한다.
4. `web/poll`을 배포한다(6-3절 2번). 정한 약속 페이지의 "앱에서 열기"는 받은 약속 화면이 있는 앱에서만 동작하므로 앱 다음에 게시한다. 게시하기 전의 페이지는 취소한 약속을 후보 없이 끝난 투표로, 바로 약속을 투표 결과가 있는 약속으로 보여 준다.

### 되돌리기

0-0. 가 봤어요를 되돌릴 때의 서랍 예정일: 다른 되돌리기와 순서를 맞추지 않아도 된다. SQL Editor에서 `set lc.rollback = 'visit_undo_drawer';`를 첫 줄에 적고 `scripts/rollback/visit_undo_drawer_down.sql`을 이어 붙여 한 번에 실행한다. 이미 정한 예정일은 남고, 그 뒤에 되돌리는 곳은 되돌린 날부터 38일을 센다.

   ```bash
   supabase migration repair --linked --status reverted 20261204030000
   ```

0-0-1. 담았어요 표시와 연결 요청: 0-1번보다 먼저 되돌린다. 순서를 바꾸면 `plan_lifecycle_down.sql`이 멈춘다. SQL Editor에서 `set lc.rollback = 'saved_mark_connect';`를 첫 줄에 적고 `scripts/rollback/saved_mark_connect_down.sql`을 이어 붙여 한 번에 실행한다. 동의 기록과 연결 요청이 지워지고 담은 코스와 이은 연결은 남는다. `polls`와 앱은 그대로 두어도 된다.

   ```bash
   supabase migration repair --linked --status reverted 20261204040000
   ```

0-1. 바로 약속, 약속 시간, 약속 취소: 0-0-1번 다음에 되돌린다. 순서를 바꾸면 `vote_shares_down.sql`이 멈춘다. SQL Editor에서 `set lc.rollback = 'plan_lifecycle';`을 첫 줄에 적고 `scripts/rollback/plan_lifecycle_down.sql`을 이어 붙여 한 번에 실행한다. 시간과 취소 표시가 지워진다. 취소한 약속은 정하지 않고 마감한 투표로, 바로 약속은 후보가 하나인 투표로 남는다. 되돌린 뒤 마이그레이션을 다시 적용해도 그 전에 만든 바로 약속은 `direct = false`로 남아 투표로 만든 약속처럼 보이고(앱과 링크에 투표 결과가 보인다), 정한 곳을 비울 수 있으며, 장소를 지우거나 고쳐 끝나도 취소 표시가 남지 않는다. 취소했던 약속은 다시 적용해도 취소로 돌아가지 않는다. 이어서 마이그레이션 기록을 되돌린다.

   ```bash
   supabase migration repair --linked --status reverted 20261204020000
   ```

0-2. 투표를 친구에게 보내기: 1번보다 먼저 되돌린다. 순서를 바꾸면 `plan_shares_down.sql`이 멈추고 아무것도 바꾸지 않는다. SQL Editor에서 `set lc.rollback = 'vote_shares';`를 첫 줄에 적고 `scripts/rollback/vote_shares_down.sql`을 이어 붙여 한 번에 실행한다. 이어서 마이그레이션 기록을 되돌린다.

   ```bash
   supabase migration repair --linked --status reverted 20261204010000
   ```

1. 친구에게 약속 보내기: SQL Editor에서 `set lc.rollback = 'plan_shares';`를 첫 줄에 적고 `scripts/rollback/plan_shares_down.sql`을 이어 붙여 한 번에 실행한다. 보낸 기록이 모두 지워지며 투표와 담은 코스는 남는다. 이어서 마이그레이션 기록을 되돌린다.

   ```bash
   supabase migration repair --linked --status reverted 20261203160000
   ```

2. 초대 장소와 바로 연결: 새 초대만 멈출 때는 `docs/product/friends-overlap.md` 9절 6번을 실행한다. 친구 기능 전체를 되돌릴 때는 1번을 먼저 마치고 6-5절을 실행한다. 순서를 바꾸면 `friends_down.sql`이 의존 오류로 멈추고 아무것도 바꾸지 않는다.
3. 초대 페이지 조회: `supabase functions delete friend-invite`를 실행하면 페이지는 장소 없는 초대장을 보인다.
4. 의견 보내기: `revoke execute on function public.send_feedback(uuid, text, text, text, text, text, text) from authenticated;`를 실행하면 앱에서 보낼 수 없다.
5. 코스 붙이기, 약속 날짜, 담기(`20261203010000`~`20261203030000`)와 의견 테이블을 되돌리는 스크립트는 없다. 투표와 코스 테이블을 바꾸는 마이그레이션이므로 되돌려야 하면 데이터를 백업한 뒤 새 마이그레이션으로 고친다.

## 6-7. 주차장 요금 표 (차로 다니는 코스, 사용자가 직접)
차로 다니는 코스에서 장소 근처 주차장을 보여 줄 때 공영주차장 요금을 함께 보이려면 공공데이터를 들여온다. 아래를 마치기 전에도 `places`의 `parking` 액션은 카카오 주차장 위치만으로 동작한다(요금은 "요금 정보 없음"). 키와 시크릿 값은 대화나 저장소에 적지 않는다.

1. **공공데이터 키**: [공공데이터포털](https://www.data.go.kr)에 가입하고 "전국주차장정보표준데이터"(`https://www.data.go.kr/data/15012896/standard.do`)의 오픈 API를 활용 신청한다(개발계정은 보통 자동 승인). 마이페이지 → 개발계정에서 일반 인증키 중 **Decoding** 값을 복사한다. 승인 직후에는 키가 동작하기까지 1~2시간 걸릴 수 있다.
2. **마이그레이션**: `supabase db push --linked`로 `20261204050000_parking_lots.sql`을 적용한다. 회원 정보가 없는 새 테이블 하나라 앞선 마이그레이션 외에 필요한 것은 없다.
3. **함수 시크릿**: 들여오기 함수만 부를 수 있게 전용 시크릿을 만든다. `service_role` 키는 쓰지 않는다.
   ```bash
   openssl rand -hex 32          # 출력한 값을 5번에서도 사용한다
   supabase secrets set DATA_GO_KR_KEY=<1번 Decoding 키> PARKING_SYNC_SECRET=<값>
   ```
4. **함수 배포**: `places`(주차장 조회와 차 기준 동선)와 새 함수 `parking-sync`를 배포한다. `parking-sync`는 CI 자동 배포에 넣지 않았다.
   ```bash
   supabase functions deploy places --no-verify-jwt
   supabase functions deploy parking-sync --no-verify-jwt
   ```
5. **들여오기 실행**: 함수는 한 번에 최대 20쪽(쪽마다 500행)을 받아 저장하고 다음 쪽 번호(`next_page`)를 돌려준다. `next_page`가 `null`이 될 때까지 이어서 부른다. 첫 응답의 `started_at`을 다음 호출에 넘기면 마지막 호출에서 이번에 받지 않은 예전 행(없어진 주차장)을 지운다. 이번에 받은 행이 전체의 90%보다 적으면 지우지 않는다.
   ```bash
   URL=https://<project-ref>.supabase.co/functions/v1/parking-sync
   read -rs SECRET               # 3번 값을 붙여 넣는다
   page=1; started=""
   while [ "$page" != "null" ]; do
     body=$(jq -nc --argjson p "$page" --arg s "$started" '{page: $p} + (if $s == "" then {} else {started_at: $s} end)')
     res=$(curl -sS -X POST "$URL" -H "content-type: application/json" -H "x-parking-sync-secret: $SECRET" -d "$body")
     echo "$res"
     started=$(echo "$res" | jq -r '.started_at // empty'); page=$(echo "$res" | jq -r '.next_page')
     [ -n "$started" ] || break
   done
   ```
   응답이 `{"ok":false,...}`이면 멈춘다. 마지막 쪽 전에 빈 쪽이 오면 공공데이터의 일시 오류로 보고 502로 멈춘다(예전 행은 지우지 않는다). 잠시 뒤 멈춘 쪽 번호와 같은 `started_at`으로 다시 부른다. 함수 로그의 `[parking-sync] error=…`에서 원인을 본다. `resultCode=30`이나 JSON이 아니라는 오류는 키가 아직 동작하지 않거나 Encoding 값을 넣은 경우가 많다. 404면 시크릿이 다르거나 등록되지 않았다.
6. **확인**: SQL Editor에서 `select count(*), count(*) filter (where kind = 'public') as public_lots, count(*) filter (where basic_won is not null) as priced from public.parking_lots;`를 실행한다. 앱에서 차로 다니는 코스를 열어 주차장 줄에 요금이 보이는지 본다.
7. **매달 다시 들여오기 (가안)**: 공공데이터는 반기마다 갱신된다. 지금은 5번을 한 달에 한 번 직접 실행한다. pg_cron으로 돌리려면 6-4절 4번처럼 vault에 `parking_sync_url`과 `parking_sync_secret`을 넣고, 5번의 첫 응답에서 본 `total_count`를 1만(20쪽 × 500행)으로 나눈 수만큼 쪽 범위를 나눠 시간을 다르게 등록한다. 예를 들어 1쪽과 21쪽에서 시작하는 두 작업이다. 이렇게 부르면 `started_at`이 없어 예전 행은 지우지 않으므로 반기마다 5번을 한 번 실행한다. 한계: 작업은 한 번만 부르고 `next_page`를 따라가지 않으므로, 한 호출이 시간 상한(90초)으로 20쪽 전에 끊기면 그 작업의 남은 쪽을 놓칠 수 있다.
   ```sql
   select cron.schedule('parking-sync-1', '0 18 1 * *', $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'parking_sync_url') || '/functions/v1/parking-sync',
       headers := jsonb_build_object('Content-Type', 'application/json',
         'x-parking-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'parking_sync_secret')),
       body := '{"page": 1}'::jsonb,
       timeout_milliseconds := 120000)
   $$);
   -- 'parking-sync-21' 은 '10 18 1 * *' 와 '{"page": 21}' 로 같은 방법으로 등록한다
   ```
8. **멈추기와 되돌리기**: `supabase secrets unset PARKING_SYNC_SECRET`이면 들여오기 함수가 꺼진다. 요금 표시를 멈추려면 `truncate public.parking_lots;`를 실행한다. 표가 비면 `parking`은 위치만 준다. 테이블까지 지우려면 `drop table public.parking_lots;` 뒤 `supabase migration repair --linked --status reverted 20261204050000`을 실행한다.

## 6-8. 네이버 지도 리스트 가져오기 (사용자가 직접)
네이버 지도의 공유 리스트 링크로 장소를 한 번에 가져온다. 새 시크릿은 없다. 친구 겹침 확인 기록에 쓰는 `SUPABASE_SERVICE_ROLE_KEY`는 Supabase가 함수에 자동으로 넣는다.

1. **마이그레이션**: `supabase db push --linked`로 `20261206010000_naver_list_import.sql`을 적용한다. 앞선 마이그레이션(`20261204050000`까지)이 먼저 있어야 한다.
2. **함수 배포**: 마이그레이션을 적용한 뒤에 `places`를 배포한다. 순서를 바꾸면 가져오기가 503으로 실패한다.
   ```bash
   supabase functions deploy places --no-verify-jwt
   ```
3. **확인**: 전체 공개로 바꾼 네이버 지도 리스트의 공유 링크를 앱에 붙여 넣는다. 미리보기 수가 맞는지, 가져온 장소가 내 장소에 한 게시물로 묶여 보이는지 본다. 함수 로그 `[places] naver …`에는 수만 남는다.
4. **끊김 대응 (2026-12-07)**: `supabase db push --linked`로 `20261207010000_naver_list_guard.sql`을 적용한 뒤 `places`를 다시 배포한다. 순서를 바꿔도 가져오기는 동작한다. 다만 마이그레이션 전에는 자동 차단 표시 행을 저장하지 못해 자동 차단이 걸리지 않는다(로그 `[naver-guard] block=error`). 관리자 "한도" 탭의 "네이버 리스트 가져오기 (1 켜짐, 0 꺼짐)"에 0을 넣으면 1분 안에 기능이 꺼진다. 매일 점검은 6-9에서 등록한다.

## 6-9. 네이버 리스트 매일 점검 (사용자가 직접)
하루 한 번 테스트용 공개 리스트를 읽어 네이버가 형식을 바꾸거나 막았는지 확인한다. 실패하면 가져오기를 6시간 자동으로 막고, 성공하면 자동 차단을 푼다. 저장은 하지 않는다. 등록하지 않아도 가져오기는 동작하고, 연달아 실패할 때의 자동 차단도 동작한다. 시크릿 값은 대화나 저장소에 적지 않는다.

1. **점검용 리스트**: 네이버 지도에서 장소가 몇 곳 든 리스트를 하나 만들어 전체 공개로 바꾼다. 개인 리스트가 아닌 점검 전용으로 만든다. 공유 링크를 브라우저로 열어 주소창의 `/folder/` 뒤 32자리를 복사한다. 이 리스트를 비공개로 바꾸거나 비우면 점검이 실패해 가져오기가 막힌다.
2. **함수 시크릿과 배포**: 6-8의 마이그레이션을 먼저 적용한다.
   ```bash
   openssl rand -hex 32          # 출력한 값을 3번에서도 사용한다
   supabase secrets set NAVER_LIST_PROBE_SECRET=<값> NAVER_LIST_PROBE_ID=<1번 32자리>
   supabase functions deploy naver-list-probe --no-verify-jwt
   ```
   이 함수는 CI 자동 배포에 넣지 않았다. 좌표 보충에는 이미 등록한 `KAKAO_REST_API_KEY`를 쓴다.
3. **예약 실행**: SQL Editor에서 실행한다. `pg_cron`과 `pg_net`은 6-4에서 켰다. cron은 UTC 기준이라 `0 0 * * *`가 한국 시간 오전 9시다. `service_role` 키를 cron에 넣지 않는다.
   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co', 'naver_list_probe_url');
   select vault.create_secret('<2번 값>', 'naver_list_probe_secret');
   select cron.schedule('naver-list-probe', '0 0 * * *', $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'naver_list_probe_url') || '/functions/v1/naver-list-probe',
       headers := jsonb_build_object('Content-Type', 'application/json',
         'x-naver-list-probe-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'naver_list_probe_secret')),
       body := '{}'::jsonb,
       timeout_milliseconds := 30000)
     from vault.decrypted_secrets where name = 'naver_list_probe_secret'
   $$);
   ```
4. **확인**: 등록한 뒤 한 번 직접 불러 본다. `{"ok":true,"result":"ok",…}`가 오면 된다. `{"result":"config"}`면 `NAVER_LIST_PROBE_ID`가 없거나 32자리가 아니다. 404면 시크릿이 다르거나 등록되지 않았다.
   ```bash
   curl -sS -X POST https://<project-ref>.supabase.co/functions/v1/naver-list-probe -H "x-naver-list-probe-secret: <2번 값>"
   ```
   다음 날부터는 `select status_code from net._http_response order by created desc limit 5;`와 함수 로그 `[naver-probe] result=…`로 본다. `result=failed`면 `code`가 원인이다. `FORMAT_CHANGED`는 형식 변경, `NAVER_FAILED`는 네이버 장애나 요청 제한(429), `LIST_UNAVAILABLE`은 점검 리스트가 비공개로 바뀌었거나 지워진 경우, `EMPTY`는 점검 리스트가 빈 경우다. 네이버가 우리 서버를 본문 없는 403으로 막아도 `LIST_UNAVAILABLE`로 나온다. 점검 리스트가 공개인데 이 코드가 나오면 서버 차단을 의심한다.
5. **자동 차단을 바로 풀기**: 원인을 고친 뒤에는 함수를 한 번 직접 부른다(4번). 성공하면 풀린다. 관리자 스위치(한도 탭)는 점검과 상관없이 사람이 바꾼 값을 따른다.
   - 지금 차단 중인지는 SQL Editor에서 `select expires_at, payload->>'caption' as reason from public.analyze_cache where key = 'block:naver_list';`로 본다. `expires_at`이 지금보다 뒤면 차단 중이고, `reason`은 `failures`(회원 실패 누적)·`probe`(매일 점검 실패)·`cleared`(풀림)다. 관리자 화면에 차단 상태를 보여 주는 것은 후속 작업이다.
   - 회원 실패 누적은 10분 안에 서로 다른 회원 3명이 네이버 장애(시간 초과·429·5xx 등)나 형식 변경을 겪을 때 걸린다. 한 회원이 같은 10분 안에 여러 번 실패해도 한 번만 센다.
6. **멈추기**: `select cron.unschedule('naver-list-probe');` 또는 `supabase secrets unset NAVER_LIST_PROBE_SECRET`.

## 7. (선택) `redesign/expo-supabase`에 병합되면 자동 배포
GitHub 저장소 → Settings → Secrets and variables → Actions 에 추가:
- `SUPABASE_ACCESS_TOKEN`: Supabase 대시보드 → Account → Access Tokens에서 발급
- `SUPABASE_PROJECT_REF`: 1단계 프로젝트의 ref

추가하면 `.github/workflows/ci.yml`이 **`redesign/expo-supabase`** push(병합) 때 테스트 통과 후 `analyze`·`places`·`admin`·`polls`·`friend-invite`를 자동 배포한다. 없으면 배포를 건너뛰고 실행 화면에 "함수를 배포하지 않았습니다" 경고와 수동 배포 명령을 남긴다(잡은 성공으로 끝난다). 2026-12-03 기준 등록하지 않아 수동으로 배포한다.
- `main`은 재설계 이전 구버전이라 배포하지 않는다.
- DB 마이그레이션이 들어간 변경은 **병합 전에** 마이그레이션을 먼저 적용한다(`supabase db push`). 함수가 먼저 배포돼도 분석은 되지만, 테이블이 생길 때까지 캐시·호출 제한·저장이 조용히 꺼진다(로그 `cache=error`·`quota=error`·`save_error=`).
- 수동 배포: GitHub → Actions → ci → Run workflow → 브랜치 `redesign/expo-supabase` 선택.
- 테스트, DB 테스트(`tests/db/run.sh`, `tests/friends/run.sh test`), 앱 타입 체크는 `main`·`redesign/expo-supabase` push와 모든 PR에서 돈다.

## 월 비용 예상 (지인 10명, 하루 5번 공유 기준)
| 항목 | 비용 |
|---|---|
| Supabase Free | $0 |
| Claude Haiku 5.5 (월 약 1,500회) | 약 $0.5 |
| YouTube Data API | $0 (무료 할당량 내) |
| Expo 무료 플랜 | $0 |
| **합계 (변동비)** | **월 $1 미만** |
| 고정비 | Apple $99/년 (iOS 배포 시), Google $25 1회 (Play 배포 시) |

정식 출시 때 Supabase Pro($25/월~)로 올리면 일시정지가 없어지고 백업이 생긴다.

## 베타 전에 꼭 할 것
`analyze`는 인증 없는 공개 주소라, 앱에서 주소와 키를 꺼내면 누구나 호출해 Claude·YouTube·HikerAPI 사용량을 소모시킬 수 있다.
- **적용됨 (로그인 없이):** 같은 게시물 결과 캐시(30일) + 호출 제한(회원당 시간 20·하루 50, 비로그인 IP당 시간 5·하루 10, 비로그인 전체 하루 30, 서비스 전체 하루 150). 마이그레이션 적용 후 동작한다 (4단계).
  전체 한도 150회/일 = 최악의 경우 월 약 4,500회 외부 분석. Claude Haiku 5.5($0.10/$0.50 per MTok, 호출당 약 $0.0006)로는 월 $3 안팎이고,
  나머지 예산은 HikerAPI(Instagram 몫, 요금제에 따라 다름)에 남긴다. 지인 베타 사용량이 늘면 관리자 화면 "한도" 탭에서 올린다(최대 500회/일, 근거는 `docs/product/admin.md` 3절). 한도 탭 값이 환경변수 `ANALYZE_LIMIT_*`보다 우선하고, 한도 탭이 기본값 상태일 때만 환경변수가 적용된다. 환경변수 값은 한도 탭에 보이지 않으므로 설정하지 않는다.
- 알려진 한계(전체 한도가 실패 요청도 셈, 공유 링크 캐시 중복, 동시 요청 미병합 등)는 `supabase/functions/analyze/README.md` "알려진 한계".
- **남은 일:** IP 헤더는 위조될 수 있고 여러 IP를 쓰는 공격은 전체 한도로만 막힌다 (그때는 정상 사용자도 그날 막힘). 카카오 로그인이 생겼으니 로그인 사용자 단위 한도(`rateLimitSubject`만 바꾸면 됨)나 로그인 필수로 바꾸는 것을 베타 전에 정한다.
- App Store에 낼 때는 카카오 로그인이 있으면 **Sign in with Apple**도 넣어야 하고(가이드라인 4.8, 유료 개발자 계정 필요), 계정을 만들 수 있으면 **앱 안 계정 삭제** 기능도 필요하다 (5.1.1(v)).
