// ShareCore.swift 검증 (main.swift 라야 최상위 코드를 실행한다) (XCTest 없이 실행 파일로). 실행: ./test.sh
import Foundation

var failures = 0
func check(_ cond: @autoclosure () -> Bool, _ name: String, file: String = #file, line: Int = #line) {
  if cond() { print("ok - \(name)") } else { failures += 1; print("not ok - \(name) (\(line))") }
}

let now = Date(timeIntervalSince1970: 1_800_000_000)

// 링크
check(ShareCore.firstURL(in: "이거 봐 https://youtube.com/shorts/abc?si=1 좋아")?.absoluteString == "https://youtube.com/shorts/abc?si=1", "텍스트에서 첫 링크")
check(ShareCore.firstURL(in: "링크 없음") == nil, "링크 없으면 nil")
check(ShareCore.isSupported(URL(string: "https://www.instagram.com/reel/C1/")!), "인스타 지원")
check(ShareCore.isSupported(URL(string: "https://vm.tiktok.com/x")!), "틱톡 단축 지원")
check(!ShareCore.isSupported(URL(string: "https://notyoutube.com/x")!), "비슷한 호스트 거부")
check(!ShareCore.isSupported(URL(string: "https://example.com")!), "다른 사이트 거부")
check(ShareCore.dedupeKey(URL(string: "https://www.instagram.com/reel/C1/?igsh=x")!) == "instagram.com/reel/C1", "중복 키: 쿼리·www·끝 슬래시 제외")
check(ShareCore.dedupeKey(URL(string: "https://m.youtube.com/watch?v=abc&t=3")!) == "youtube.com/watch?v=abc", "중복 키: watch 는 v 포함")

// 세션
let sessionJSON = #"{"access_token":"a1","refresh_token":"r1","expires_at":1800000030,"user":{"id":"u"}}"#
check(ShareCore.parseSession(sessionJSON) == ShareCore.Session(accessToken: "a1", refreshToken: "r1", expiresAt: 1_800_000_030), "세션 파싱")
check(ShareCore.parseSession(#"{"currentSession":{"access_token":"a","refresh_token":"r"}}"#)?.accessToken == "a", "예전 형식 세션")
check(ShareCore.parseSession(#"{"access_token":"a"}"#) == nil, "리프레시 토큰 없으면 nil")
check(ShareCore.parseSession("not json") == nil, "깨진 JSON nil")
check(ShareCore.needsRefresh(ShareCore.parseSession(sessionJSON)!, now: now), "만료 60초 안이면 갱신")
check(!ShareCore.needsRefresh(ShareCore.Session(accessToken: "a", refreshToken: "r", expiresAt: 1_800_003_600), now: now), "넉넉하면 갱신 안 함")
let refreshed = ShareCore.refreshedSession(from: #"{"access_token":"a2","refresh_token":"r2","expires_in":3600,"user":{"id":"u"}}"#.data(using: .utf8)!, now: now)
check(refreshed?.session == ShareCore.Session(accessToken: "a2", refreshToken: "r2", expiresAt: 1_800_003_600), "갱신 응답 → expires_at 채움")
check(refreshed?.json.contains("\"user\"") == true, "갱신 세션에 user 유지")

// analyze 응답
let ok = #"{"ok":true,"places":[{"place_name":"성수 오브젝트"},{"place_name":"  "},{"place_name":"대림창고"}],"saved":{"postId":"p1","existing":false}}"#
check(ShareCore.parseAnalyze(status: 200, data: ok.data(using: .utf8)!) == .success(placeNames: ["성수 오브젝트", "대림창고"], postId: "p1", existing: false), "성공 파싱 (빈 이름 제외)")
check(ShareCore.parseAnalyze(status: 200, data: #"{"ok":true,"places":[],"saved":null}"#.data(using: .utf8)!) == .success(placeNames: [], postId: nil, existing: false), "저장 안 됨")
check(ShareCore.parseAnalyze(status: 401, data: #"{"ok":false,"error":{"code":"AUTH_INVALID","message":"x"}}"#.data(using: .utf8)!) == .failure(code: "AUTH_INVALID"), "오류 코드")
check(ShareCore.parseAnalyze(status: 502, data: "<html>".data(using: .utf8)!) == .failure(code: "INVALID_RESPONSE"), "JSON 아님")

// 알림 문구
let shared = URL(string: "https://www.instagram.com/reel/C1/?igsh=x")!
let saved3 = ShareCore.notice(for: .analyzed(.success(placeNames: ["성수 오브젝트", "대림창고", "카페"], postId: "p1", existing: false)), sharedURL: shared)
check(saved3 == ShareCore.Notice(title: "장소 3곳을 저장했어요", body: "성수 오브젝트 외 2곳", link: "lifecuration://post/p1"), "새로 저장")
check(ShareCore.notice(for: .analyzed(.success(placeNames: ["한 곳"], postId: "p1", existing: false)), sharedURL: shared).body == "한 곳", "한 곳이면 이름만")
check(ShareCore.notice(for: .analyzed(.success(placeNames: [], postId: "p1", existing: false)), sharedURL: shared).title == "게시물을 저장했어요", "장소 0곳")
check(ShareCore.notice(for: .analyzed(.success(placeNames: ["a"], postId: "p1", existing: true)), sharedURL: shared).title == "이미 저장한 게시물이에요", "이미 저장")
let retry = ShareCore.notice(for: .network, sharedURL: shared)
check(retry.link == "lifecuration://analyze?url=https%3A%2F%2Fwww.instagram.com%2Freel%2FC1%2F%3Figsh%3Dx", "다시 시도 링크는 전체 인코딩")
check(ShareCore.notice(for: .analyzed(.success(placeNames: ["a"], postId: nil, existing: false)), sharedURL: shared).link.hasPrefix("lifecuration://analyze?url="), "저장 실패 → 다시 시도")
check(ShareCore.notice(for: .analyzed(.failure(code: "RATE_LIMITED")), sharedURL: shared).title == "오늘은 더 분석할 수 없어요", "한도")
check(ShareCore.notice(for: .signedOut, sharedURL: shared).title == "로그인이 풀렸어요", "로그인 풀림")
check(ShareCore.placesSummary([String(repeating: "가", count: 30), "b"]).hasSuffix("… 외 1곳"), "긴 이름 줄임")

// 진행 중
check(ShareCore.isInflight("k", in: ["k": 1_799_999_990.0], now: now), "10초 전 시작 → 진행 중")
check(!ShareCore.isInflight("k", in: ["k": 1_799_999_900.0], now: now), "100초 전 → 끝난 것으로")
check(ShareCore.pruned(["a": 1_799_999_900.0, "b": 1_800_000_000.0], now: now) == ["b": 1_800_000_000.0], "오래된 항목 정리")

if failures > 0 { print("\(failures) failed"); exit(1) }
print("all passed")
