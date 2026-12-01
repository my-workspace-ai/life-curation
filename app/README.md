# Life Curation 앱 (POC)

POC 범위: **영상 앱에서 공유 → 이 앱이 열림 → URL 추출 → `analyze` 호출 → 결과 표시.**
My Page·로그인·저장은 없음. API 계약은 `../docs/api-contract.md`.

- Expo SDK 58 · Expo Router (`src/app`) · TypeScript
- 공유 수신: `expo-sharing` (텍스트·URL만 활성화, iOS Share Extension + Android intent filter)

## 구조
```
app/
├── app.json                 # expo-sharing 플러그인 설정 (공유 활성화 규칙)
├── src/app/
│   ├── _layout.tsx
│   ├── +native-intent.ts    # 공유 딥링크(expo-sharing) → /handle-share
│   ├── index.tsx            # 홈: 안내 + 테스트용 URL 입력
│   └── handle-share.tsx     # 공유 수신 → 분석 → 결과/오류
├── src/lib/
│   ├── extractUrl.ts        # 공유 텍스트에서 첫 http(s) URL 추출 (순수 함수)
│   └── analyzeClient.ts     # POST /functions/v1/analyze, 타임아웃 45초, 오류 설명·재시도 가능 여부
└── src/theme/
    ├── tokens.ts            # 색(라이트·다크 두 벌, 시그니처 Coral)·간격·radius·폰트 토큰
    └── useTheme.ts          # 시스템 다크모드에 맞는 색 / useThemedStyles(makeStyles)
```

## 0. 백엔드를 먼저 배포하세요

앱은 `analyze` 함수만 호출합니다. 함수가 없으면 앱에서는 404/401 오류만 보입니다.
배포 방법은 `../supabase/functions/analyze/README.md` (요약: `supabase link` → `supabase secrets set ...` → `supabase functions deploy analyze --no-verify-jwt`).

### Supabase URL·키 찾기 (대시보드)
- **Project URL** (`https://<project-ref>.supabase.co`): 프로젝트 상단 **Connect** 버튼, 또는 **Project Settings → Data API**
- **키**: **Project Settings → API Keys** 에서 **Publishable key**(`sb_publishable_...`) 또는 Legacy 탭의 **anon public** 키
- ⚠️ `service_role` / `sb_secret_...` 키는 절대 앱에 넣지 마세요 (`EXPO_PUBLIC_` 값은 앱 번들에 그대로 포함됨)

(대시보드 메뉴 이름은 Supabase 업데이트로 조금 바뀔 수 있습니다.)

## Mac에서 실행 순서

사전 준비: Node 22.13+ (또는 24.3+), Xcode(iOS), Android Studio(Android).

```sh
cd app
npm install
npx expo install --fix        # SDK 58에 맞게 의존성 버전 보정 (한 번만)
cp .env.example .env          # 아래 두 값 채우기
npx expo prebuild             # ios/ android/ 네이티브 프로젝트 생성 (Share Extension 포함)
npx expo run:ios              # 또는
npx expo run:android
```

`.env`
```
EXPO_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon key>
```
`.env`를 바꾸면 Metro를 재시작하세요 (`npx expo start --dev-client --clear`).

### 로컬 백엔드(`supabase start`)로 테스트할 때
`supabase status`가 보여주는 API URL은 `http://127.0.0.1:54321`이지만, **127.0.0.1은 "그 기기 자신"** 이라 기기마다 주소가 다릅니다.

| 실행 환경 | `EXPO_PUBLIC_SUPABASE_URL` |
|-----------|---------------------------|
| iOS 시뮬레이터 | `http://127.0.0.1:54321` (Mac과 네트워크 공유라 그대로 됨) |
| Android 에뮬레이터 | `http://10.0.2.2:54321` (에뮬레이터에서 본 Mac) |
| 실기기 (iPhone·Android) | `http://<Mac의 LAN IP>:54321` — 폰과 Mac이 같은 Wi-Fi, IP는 `ipconfig getifaddr en0` |

- 키는 `supabase status`의 publishable(또는 anon) 키
- 함수는 `supabase functions serve analyze --env-file supabase/.env.local --no-verify-jwt`로 띄워 둘 것
- macOS 방화벽이 들어오는 연결을 물으면 허용
- http(비 TLS)는 개발 빌드에서만 허용됩니다. 배포 빌드는 https 주소(배포한 Supabase)를 쓰세요

> **Expo Go로는 안 됩니다.** 공유 수신은 Share Extension·intent filter 같은 네이티브 설정이 필요해서 개발 빌드(`expo run:*`)로만 동작합니다.

> 다크모드: 시스템 설정을 따릅니다(`userInterfaceStyle: automatic`). Android에서 이 설정은 `expo-system-ui`가 있어야 동작해서 의존성에 넣어 두었습니다. iOS 시뮬레이터는 ⌘⇧A, Android는 빠른 설정의 다크 테마로 전환해 확인하세요.

### iOS 실기기
```sh
npx expo run:ios --device     # 연결된 iPhone 선택
```
- 처음엔 서명 팀이 없어 실패할 수 있습니다 → `ios/*.xcworkspace`를 Xcode로 열고, **앱 타깃과 Share Extension 타깃 둘 다** Signing & Capabilities → **Team** 선택 후 다시 실행
- Share Extension은 App Group(`group.ai.myworkspace.lifecuration`)을 써서 **무료(Personal Team) 계정으로는 서명이 막힐 가능성이 높습니다** → Apple Developer Program 계정 필요
- iPhone에서 설정 → 개인정보 보호 및 보안 → **개발자 모드** 켜기 (iOS 16+), 처음 실행 시 설정 → 일반 → VPN 및 기기 관리에서 개발자 신뢰

> `app.json`의 `expo-sharing` 설정을 바꾸면 `npx expo prebuild --clean` 후 다시 빌드해야 반영됩니다.

## 공유 테스트

1. 앱을 한 번 실행해 설치한 뒤
2. YouTube / TikTok / Instagram 앱에서 영상 → **공유** → 목록에서 **Life Curation** 선택
   - iOS: 공유 시트 앱 줄에 없으면 맨 끝 **더 보기**에서 켜기
   - Android: 공유 목록에 Life Curation 아이콘
   - 시뮬레이터에 영상 앱이 없으면 Safari/Chrome에서 영상 페이지를 열고 공유해도 됩니다 (URL 공유)
3. 앱이 열리고 `분석 결과` 화면에 장소 카드 또는 오류가 표시됨
   - 결과 화면이 떠 있는 상태에서 다른 영상을 공유해도 새 링크로 다시 분석합니다 (같은 링크는 다시 호출하지 않음)
   - 오류는 빨간 `!` 아이콘과 "오류" 표시로 구분되고, 지원하지 않는 링크·설정 오류(401/403)처럼 다시 해도 소용없는 경우엔 "다시 시도" 버튼이 없습니다
   - "앱 설정(Supabase 키)을 확인하세요"가 뜨면: `.env`의 URL·키가 같은 프로젝트 것인지, 함수를 `--no-verify-jwt`로 배포했는지 확인
4. 로그 확인: Metro 터미널에 `[handle-share] url=...`, `[analyze] result=...` 가 찍힘 (서버 쪽은 Supabase 함수 로그)

공유 없이 확인하려면 홈의 **테스트: 링크 직접 붙여넣기**에 링크(또는 공유 문구 전체)를 넣고 **분석하기**.

단위 테스트(URL 추출):
```sh
npm test    # node --experimental-strip-types --test
```

## 주의
- **iOS 실기기**: Share Extension이 App Group(`group.ai.myworkspace.lifecuration`)을 쓰므로 무료 Apple 계정으로는 서명이 막힐 수 있어요 → Apple Developer Program 계정이 필요할 수 있습니다. 시뮬레이터는 계정 없이 가능.
- `expo-sharing`의 공유 *수신* 기능은 Expo 문서상 **실험적(experimental)** 기능이고, iOS에서는 Share Extension이 메인 앱을 여는 방식이라 Apple 공식 지원 방식은 아닙니다.

## 대안: `expo-share-intent`
`expo-sharing` 공유 수신이 동작하지 않으면 커뮤니티 라이브러리 `expo-share-intent`로 바꿀 수 있습니다.
1. `npx expo install expo-share-intent` 후 `npm uninstall expo-sharing`
2. `app.json` 플러그인을 `["expo-share-intent", { "iosActivationRules": { "NSExtensionActivationSupportsText": true, "NSExtensionActivationSupportsWebURLWithMaxCount": 1 }, "androidIntentFilters": ["text/*"] }]` 로 교체
3. `_layout.tsx`를 `ShareIntentProvider`로 감싸고, `handle-share.tsx`에서 `useShareIntentContext()`의 `shareIntent.webUrl ?? shareIntent.text`를 `extractFirstUrl`에 넘기기
4. `+native-intent.ts`의 hostname 판별을 해당 라이브러리 README 예시대로 변경

(정확한 옵션명은 설치 시점의 `expo-share-intent` README를 확인하세요. `extractUrl.ts`·`analyzeClient.ts`는 그대로 재사용됩니다.)
