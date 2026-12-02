// 앱 진입점. 백그라운드 태스크는 화면보다 먼저, 모듈 최상위에서 정의해야 한다
// (iOS 가 지오펜스 이벤트로 앱을 백그라운드에서 깨우면 화면 없이 이 파일부터 실행된다).
import './src/lib/courseWatch';
import 'expo-router/entry';
