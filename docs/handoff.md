# 세션 인수인계 (오케스트레이터 → 다음 세션)

> 클라우드 오케스트레이터 세션 `session_01Marb8bMyzuW9uyFyi9ahNT`(2026-12-01)의 작업 맥락.
> 다음 세션은 **CLAUDE.md → 이 파일** 순서로 읽고 이어서 진행한다. 끝난 항목은 지우거나 "완료"로 바꾼다.

## 2026-12-02 로컬 오케스트레이터 세션 (최신)
- 방향: `docs/product/direction.md` ("시들기 전에, 같이 가요"). 밤사이 자율 디벨롭 결과는 커밋 `3ae9bba`.
- 운영 반영 완료: 마이그레이션 `20261202110000_place_editing`, `20261202120000_place_visits`, 함수 `analyze`·`places` 배포, `KAKAO_REST_API_KEY`·카카오맵 사용 설정.
- 들어간 기능: 하단 탭(홈·내 장소·설정), 화면 모드, 장소 직접 추가·수정·삭제, 카카오 검색·좌표 보강, 주변 추천(`nearby`), 가 봤어요 + 한 줄 기록, 내 장소 묶음·방문 필터, 복사 링크 감지·단축어 딥링크(확인 카드), 저장 순간 연출, 첫 실행 온보딩, 날아가는 삭제 애니메이션.
- TestFlight: Apple Developer Program 개인 가입(팀 U3B77VTX3M), App Store Connect 앱 ID `6841542832`, EAS 프로젝트 `@seonghun127s-team/life-curation`. 빌드 2 업로드 완료, 빌드 3(`3ae9bba`) 빌드·자동 제출 진행. 외부 그룹 "베타 테스터" 생성, 테스트 정보·처리방침(`docs/privacy.md`) 입력 완료. **베타 심사 제출 버튼은 사용자가 누른다**(자동 모드에서 외부 제출이 막힘).
- TestFlight 빌드는 커밋 상태를 `~/flex/worktrees/life-curation-testflight`에 꺼내 `eas build -p ios --profile production --auto-submit --non-interactive`로 한다. EAS 무료 제출 대기열이 1시간 넘게 걸릴 수 있다.
- 공유 백그라운드 저장(iOS): 로그인 + 알림 허용이면 공유 확장이 앱을 열지 않고 `analyze`를 호출하고 로컬 알림으로 결과를 알린다. 세션은 App Group 공유 키체인(`expo-secure-store`), 확장 코드는 `app/plugins/share-extension/`(config plugin). 설계·한계·실기기 시나리오는 `docs/product/background-share.md`. 실기기 미검증.
- 코스 자동 추천·후기(브랜치 `claude/course-review-0c2bb9`): 설계 `docs/product/course-and-review.md`. 1차(규칙 기반 코스 생성 `places` course 액션, `courses`·`course_stops`·`reviews` + RPC, 코스 탭·만들기·상세, 장소별 후기) 구현 완료, 운영 반영 완료. 사용자 결정 5건은 2026-12-02 모두 A로 확정(다른 사람 코스 무료 3개 미리보기·프리미엄 전체, Always 위치 권한은 코스 활성화 때만, 코스 공개는 선택·익명, Haiku 취향 문장 사용자당 하루 10회 + 전체 상한, 후기는 별점만 공개). 2차(지오펜싱 방문 알림·취향 문장), 3차(공개 코스·요금제 잠금) 진행.
- 빌드 8 통합(브랜치 `claude/build8-integrate`): `claude/prompt-poll-207fa9`(문장 추천과 투표) → `claude/bookmark-drawer-f5138a`(책갈피 서랍) → `claude/swipe-keyboard`(옆으로 밀어 탭 이동과 키보드) 순서로 병합해 `redesign/expo-supabase`(`5b2f595`)에 push했다. 운영 DB는 `20261202185000`까지와 `20261202200000`·`20261202210000`을 적용했고 `polls` 함수, `POLL_WEB_BASE_URL`, 투표 페이지를 반영했다. GitHub Secrets가 없어 CI 함수 배포를 건너뛰므로 수동으로 배포한다. 실기기, 카카오톡 공유, 투표 접속 IP는 확인 전이다. 컨셉은 "시들기 전에, 같이 가요."(`docs/product/direction.md` 0절). 마이그레이션은 `20261202200000_prompt_polls.sql` → `20261202210000_bookmark_drawer.sql` 순서로 적용. `20261202190000_course_community.sql`은 보류(`claude/course-community` 브랜치 보관).
- 문장 추천과 투표: 설계·운영 반영 순서는 `docs/product/prompt-poll.md` 참고. 투표 페이지 주소 `https://life-curation-poll.lifecuration.workers.dev`. 운영 반영 절차는 `docs/setup.md` 6-3 참고.
- 책갈피 서랍: 설계 `docs/product/bookmark-drawer.md`. 함수 배포 없음. 실기기 미검증.
- 옆으로 밀어 탭 이동과 키보드: 설계 `docs/product/motion.md` 2-6·2-7절. 서버 변경과 새 네이티브 의존성 없음. 추천 화면(`/poll/new`)과 홈 문장 카드도 `KeyboardFormScroll` 사용. 실기기 미검증.
- 친구 연결·둘 다 찜한 곳(브랜치 `claude/build8-friends`, 빌드 8에 포함): 설계와 위협 모델 `docs/product/friends-overlap.md`, DB 검사 `tests/friends/run.sh`. 2026-12-03 운영 반영(`20261202220000`·`20261202230000` 적용, `friend-alerts` 배포). 저장할 때의 겹침 안내와 저녁 알림(마이그레이션 `20261202230000`, 함수 `friend-alerts`, `enableRemoteNotifications: true`)을 추가했다. 홈("어디로 갈지 같이 정하기" 카드 아래)과 설정에서 들어간다. 저녁 19시(목요일 20시), 하루 3곳·주 5곳 상한은 확정했다(2026-12-03 사용자 위임, 오케스트레이터 결정). APNs 키·시크릿·cron 등록은 사용자가 `docs/setup.md` 6-4 순서로 한다. 실기기와 실제 푸시는 미검증이다.
- 남은 사용자 결정: 앱 안 지도, 유료 기능 구분, 공개 링크 전 전체 하루 분석 한도(150) 상향, 첫 빌드의 실기기 확인.

## 이 세션에서 한 일 (요약)
- 오케스트레이터로 하위 세션 3개를 지휘하고 QA(qa-maker) 후 `redesign/expo-supabase`에 병합했다.
  - 디벨롭: ① 여러 장소 ② 지도 링크 ③ 썸네일·결과 화면 ④ 카카오 로그인 + 자동 저장 + My Page
  - 빌드 안정화: patch-package(expo-modules-jsi Swift 6 패치), CI 작업 브랜치 테스트·앱 타입 체크, `app/.npmrc` legacy-peer-deps
  - analyze 보호: 결과 캐시 30일, IP 호출 제한(429), IP HMAC 해시
- 4단계 + 캐시 병합 후 QA 두 번. 반영: 저장 키 = 캐시 키(`post_key`), `save_analysis` security definer RPC만, 요청 마감 40초, AUTH_INVALID는 GoTrue 토큰 오류 코드일 때만, 로그아웃 local scope.
- 최신 커밋: `adee7f1` (테스트 349 pass, todo 1). CI 통과.
- 하위 세션은 모두 끝남(디벨롭 세션도 마무리 통보, 나머지 둘은 보관).

## 사용자와 합의된 작업 방식
- **기술 결정은 오케스트레이터(현재 세션)가 내리고 보고만 한다.** 가격·약관·비즈니스·결제·계정·키만 사용자에게 묻는다.
- 사용자는 명령을 하나씩 직접 치는 것을 원하지 않는다. **터미널은 Claude가 직접 쓰고**, 물리 조작(케이블·잠금 해제·신뢰·개발자 모드·서명 팀·실기기 조작)만 짧게 요청한다.
- 한국어로 응답. 커밋은 기존 한국어 conventional commits 형식.
- 하위 세션을 만들 때는 "사용자에게 직접 묻지 말고 오케스트레이터에게 send_message" 규칙을 프롬프트에 넣는다.

## 운영 반영 진행 상황 (사용자 직접 작업)
| # | 항목 | 상태 |
|---|---|---|
| 1 | 채팅에 노출됐던 Supabase access token 폐기 + `supabase login` | 완료 |
| 2 | `supabase migration list --linked` (두 마이그레이션 미적용 확인) | 완료 |
| 3 | `ANALYZE_IP_SALT` secret → `supabase db push --linked` → `functions deploy analyze --no-verify-jwt` | 완료 |
| 4 | 카카오 개발자 앱 (REST API 키, Redirect URI, Client Secret, 동의항목 닉네임·프로필만) | 완료 |
| 5 | Supabase Auth Kakao 공급자 + Redirect URL `lifecuration://auth-callback` | 완료 |
| 6 | 앱 재빌드 (Mac) | 완료 (2026-12-01, Release 빌드·실기기 설치) |
| 7 | 실기기 확인 | **진행 중** |
| 8 | (선택) GitHub Secrets `SUPABASE_ACCESS_TOKEN`·`SUPABASE_PROJECT_REF` → 병합 시 자동 배포 | 대기 |

## 6번에서 겪은 문제와 해결 (다음 재빌드 때 참고)
- iPhone이 `unavailable`이던 원인은 USB에 연결되지 않은 상태였다. 케이블로 직접 연결하니 `available (paired)`가 됐다. `--device`에는 `devicectl`의 Identifier가 아니라 `xcrun xctrace list devices`의 UDID(`00008130-...`)를 사용한다.
- 로컬 Mac 셸에 `LANG`이 비어 있으면 `prebuild`의 `pod install`이 `Encoding::CompatibilityError`로 실패한다 → 명령 앞에 `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`을 지정한다.
- `prebuild --clean`은 `DEVELOPMENT_TEAM`을 지운다. 두 타깃 모두 Personal Team으로 다시 지정한다(`ios/`는 git 비추적).
- Swift 6 오류가 `JavaScriptObject.swift`의 `withEncodedValue`에서도 나서 패치에 추가했다 (`app/patches/README.md`).
- 카카오 로그인 KOE205(`account_email`): Supabase가 인가 요청에 이메일을 항상 포함한다. 카카오 앱을 개인 개발자 비즈 앱으로 전환하고 이메일을 선택 동의, 닉네임을 필수 동의로 바꿨다 (2026-12-01).
- 로그인 뒤 My Page의 "permission denied for table posts": 이 프로젝트는 새 테이블에 API 역할 기본 권한을 주지 않는다. `20261201110000_posts_places_grants.sql`로 authenticated에 조회·삭제 권한을 주고 운영 DB에 적용했다. 새 테이블을 만들 때는 마이그레이션에 GRANT를 함께 적는다.
- 클라우드 세션은 개인 계정에서 만들어져, 회사 계정으로 로그인한 로컬 CLI의 `claude --teleport`로는 찾을 수 없었다. 맥락은 이 문서로 넘긴다.

## 6번 이후 절차
```bash
git checkout redesign/expo-supabase && git pull
cat app/.env   # EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY 존재 확인 (값 출력·공유 금지)
cd app && rm -rf node_modules && npm install        # "expo-modules-jsi@58.0.24 ✔" 확인
npx expo prebuild --platform ios --clean            # 새 네이티브 모듈(expo-web-browser, async-storage) + scheme 반영
npx expo run:ios --device "<기기 이름>" --configuration Release
```
- `--clean`이라 서명 팀이 초기화될 수 있다 → 메인 앱·Share Extension 두 타깃 모두 Personal Team.
- Swift Sendable 오류가 다른 파일에서 나면 같은 방식으로 고치고 `npx patch-package expo-modules-jsi`로 패치 재생성.

## 7번 실기기 확인 목록
1. My Page → 카카오 로그인 → 앱으로 복귀·로그인 상태 (KOE205 등 카카오 오류 주의: 이메일 동의항목 미사용 + "이메일 없는 사용자 허용")
2. 로그인 상태 공유 → "저장했어요" → My Page에 게시물·장소·썸네일
3. 같은 영상 재공유(또는 `/shorts/ID`↔`youtu.be/ID`) → "이미 저장한 게시물이에요"
4. My Page 삭제 → 목록·Storage `thumbnails`에서 제거
5. 로그아웃 상태 공유 → 분석 + 로그인 안내
6. 앱 재시작 후 로그인 유지
- 실패 시 `supabase functions logs analyze`(또는 대시보드 Logs) 확인. 같이 볼 것: `ip_source=`(none이면 전원 한 묶음 → 한도 문제), `quota=ok|error`, `cache=hit|miss|error`, `save_error=<단계>`, `user=<uuid>|anon`.
- 만료 토큰에 GoTrue가 실제로 `bad_jwt` 등 코드를 주는지 확인(안 주면 AUTH_INVALID 대신 비로그인 처리됨).

## 남은 기술 과제 (오케스트레이터 판단으로 진행 가능)
- Instagram `/share/`·`vm.tiktok` 캐시 키가 `/reel/CODE` 키와 따로 저장됨 (todo 테스트 1건)
- 전체 한도가 Claude까지 안 간 캐시 미스도 셈 / 동시 같은 요청 미병합 / 로그에 한도 주체 해시 접두사 없음
- 위조 토큰 요청의 `/auth/v1/user` 호출 제한 없음, 계정 삭제 시 Storage 파일 잔존

## 사용자에게 물어야 할 결정 (비즈니스)
- 사용자당 저장 게시물 수 상한 (베타 전)
- `analyze` 비로그인 호출을 막을 시점 / 로그인 사용자 단위 한도 전환
- App Store 출시 시 Sign in with Apple·앱 내 계정 삭제
- HikerAPI 계속 사용 여부 (약관 회색지대, 무료 100회 이후 비용)

## ADR 반영 대기 요약 (사용자가 결정 로그에 옮김)
- 2026-12-01 기술 결정은 오케스트레이터 세션에 위임
- 저장·My Page: 카카오 로그인, 분석 성공 시 자동 저장, posts+places, 썸네일 Storage 복사, 백엔드는 사용자 토큰(RLS)
- 저장 중복 키 = 캐시 키(플랫폼+게시물 ID), 저장은 security definer RPC만
- 캐시 30일(성공만), 호출 한도 IP 10/h·30/d·전체 150/d(캐시 미스만), DB 장애 시 fail-open, IP는 HMAC 해시
- 요청 마감 40초(썸네일보다 RPC 우선), AUTH_INVALID는 GoTrue 토큰 오류 코드일 때만, 로그아웃 local
- analyze 자동 배포 브랜치 = `redesign/expo-supabase`(main 제외, 수동 실행 가능)
- `app/.npmrc` legacy-peer-deps=true (SDK 업그레이드 때 재검토), patch-package로 expo-modules-jsi 패치
- Instagram 위치 태그는 태그 이름이 장소명을 포함할 때만 적용
