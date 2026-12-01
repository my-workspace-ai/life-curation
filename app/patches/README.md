# patches — node_modules 로컬 패치 (patch-package)

`npm install` / `npm ci` 뒤 `postinstall`(= `patch-package`)이 이 폴더의 패치를 자동 적용한다.
패치 파일 이름의 버전이 설치된 패키지 버전과 다르면 patch-package가 경고하고 적용을 건너뛴다 → 의존성을 올리면 패치를 다시 만들거나 지운다.

## expo-modules-jsi+58.0.24.patch

| 항목 | 내용 |
|---|---|
| 증상 | iOS 빌드에서 `expo-modules-jsi`의 `JavaScriptObject.swift`가 Swift 6 동시성 검사(Sendable) 오류로 컴파일되지 않음 |
| 환경 | macOS 15(Sequoia) + Xcode 26.3 (Swift 6.2.4). macOS 15에서 설치 가능한 최신 Xcode라 올릴 수 없음 |
| 원인 1 | `public struct JavaScriptObject: JavaScriptType, Sendable, ~Copyable`가 Sendable이 아닌 C++ 타입 `facebook.jsi.Object`(`pointee`)를 저장 프로퍼티로 가짐 |
| 변경 1 | `Sendable` → `@unchecked Sendable` (한 줄). 같은 패키지의 `JavaScriptExecutor` 등도 이미 `@unchecked Sendable`을 쓴다 |
| 원인 2 | `withEncodedValue`에서 포인터 `slot`을 `JavaScriptActor.assumeIsolated` 클로저가 캡처해 "sending 'slot' risks causing data races" 오류가 남 (Release 빌드에서 확인, 2026-12-01) |
| 변경 2 | 클로저 밖에서 주소를 `UInt(bitPattern:)`으로 넘기고 안에서 포인터로 되살린다. 원본 주석대로 클로저는 같은 스레드에서 동기 실행된다 |
| 영향 | Android 빌드·JS 코드에는 영향 없음 (Swift 소스만 바뀜). 런타임 동작 변화 없음. 컴파일러 검사만 피한다 |

### 다시 만드는 법
```bash
cd app
# node_modules/expo-modules-jsi/... 파일을 고친 뒤
# iOS 빌드가 남긴 캐시(.DerivedData 등)가 패치에 섞이지 않게 제외한다
npx patch-package expo-modules-jsi --exclude '^package\.json$|apple/(\.DerivedData|Products|\.generated)/'
```

### 제거 조건 (하나라도 맞으면 패치와 이 항목을 지운다)
1. macOS·Xcode를 올려(더 새 Swift 컴파일러) 패치를 빼고도 iOS 빌드가 된다. 확인법: `patches/`에서 파일을 잠시 빼고 `rm -rf node_modules && npm install` → `npx expo run:ios --device <UDID> --configuration Release`.
2. `expo-modules-jsi`를 올렸는데 원본이 이미 고쳐져 있다 (patch-package가 "already applied" 또는 적용 실패를 알린다).
3. EAS 클라우드 빌드만 쓰기로 한다 (EAS 이미지는 최신 Xcode라 패치가 필요 없을 가능성이 높다 — 확인 후 제거).

제거: `rm patches/expo-modules-jsi+*.patch` → 패치가 하나도 남지 않으면 `package.json`의 `postinstall`과 `patch-package` devDependency도 지운다.
