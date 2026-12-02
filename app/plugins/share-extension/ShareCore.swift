// 공유 확장의 순수 로직 (UIKit·네트워크 없음). Foundation 만 써서 Mac 에서 `swiftc` 로 따로 검증한다
// (plugins/share-extension/test.sh). prebuild 때 플러그인이 ShareIntoViewController.swift 앞에 이어 붙인다.
import Foundation

enum ShareCore {
  // MARK: - 링크

  /// app/src/lib/clipboardLink.ts supportedPlatformOf 와 같은 호스트
  static let supportedHosts = ["youtube.com", "youtu.be", "instagram.com", "tiktok.com"]

  /// 공유 텍스트에서 첫 http(s) 링크
  static func firstURL(in text: String) -> URL? {
    guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
    let range = NSRange(text.startIndex..<text.endIndex, in: text)
    for match in detector.matches(in: text, options: [], range: range) {
      if let url = match.url, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
        return url
      }
    }
    return nil
  }

  static func isSupported(_ url: URL) -> Bool {
    guard let host = url.host?.lowercased() else { return false }
    return supportedHosts.contains { host == $0 || host.hasSuffix("." + $0) }
  }

  /// 같은 게시물을 연달아 공유했는지 볼 때 쓰는 키: 호스트(www·m 제외) + 경로. YouTube watch 는 v 값까지
  static func dedupeKey(_ url: URL) -> String {
    var host = (url.host ?? "").lowercased()
    for prefix in ["www.", "m."] where host.hasPrefix(prefix) {
      host = String(host.dropFirst(prefix.count))
    }
    var path = url.path
    while path.count > 1 && path.hasSuffix("/") { path.removeLast() }
    var key = host + path
    if path == "/watch",
       let v = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "v" })?.value {
      key += "?v=" + v
    }
    return key
  }

  // MARK: - 세션 (supabase-js 가 키체인에 저장한 JSON)

  struct Session: Equatable {
    var accessToken: String
    var refreshToken: String
    /// 초 단위 epoch. 없으면 nil
    var expiresAt: Double?
  }

  static func parseSession(_ json: String) -> Session? {
    guard let data = json.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    // supabase-js 예전 형식 { currentSession: {...} } 도 받는다
    let dict = (obj["currentSession"] as? [String: Any]) ?? obj
    guard let access = dict["access_token"] as? String, !access.isEmpty,
          let refresh = dict["refresh_token"] as? String, !refresh.isEmpty else { return nil }
    return Session(accessToken: access, refreshToken: refresh, expiresAt: (dict["expires_at"] as? NSNumber)?.doubleValue)
  }

  /// 만료 60초 전이면 먼저 갱신한다 (supabase-js EXPIRY_MARGIN 과 비슷하게)
  static func needsRefresh(_ session: Session, now: Date) -> Bool {
    guard let expiresAt = session.expiresAt else { return false }
    return expiresAt - now.timeIntervalSince1970 < 60
  }

  /// `/auth/v1/token?grant_type=refresh_token` 응답 → 키체인에 다시 쓸 세션 JSON.
  /// supabase-js 와 같이 expires_at 이 없으면 expires_in 으로 채운다
  static func refreshedSession(from data: Data, now: Date) -> (json: String, session: Session)? {
    guard var dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
    if dict["expires_at"] == nil, let expiresIn = (dict["expires_in"] as? NSNumber)?.doubleValue {
      dict["expires_at"] = Int(now.timeIntervalSince1970 + expiresIn)
    }
    guard let out = try? JSONSerialization.data(withJSONObject: dict),
          let json = String(data: out, encoding: .utf8),
          let session = parseSession(json) else { return nil }
    return (json, session)
  }

  // MARK: - analyze 응답 (docs/api-contract.md)

  enum AnalyzeResult: Equatable {
    /// ok: true. postId 가 nil 이면 저장하지 못함 (saved: null)
    case success(placeNames: [String], postId: String?, existing: Bool)
    case failure(code: String)
  }

  static func parseAnalyze(status: Int, data: Data) -> AnalyzeResult {
    guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
      return .failure(code: status == 401 ? "UNAUTHORIZED" : "INVALID_RESPONSE")
    }
    if obj["ok"] as? Bool == true {
      let places = (obj["places"] as? [[String: Any]]) ?? []
      let names = places.compactMap { ($0["place_name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
      let saved = obj["saved"] as? [String: Any]
      return .success(placeNames: names, postId: saved?["postId"] as? String, existing: saved?["existing"] as? Bool ?? false)
    }
    let code = (obj["error"] as? [String: Any])?["code"] as? String
    return .failure(code: code ?? (status == 401 ? "UNAUTHORIZED" : "INVALID_RESPONSE"))
  }

  // MARK: - 알림 문구

  struct Notice: Equatable {
    var title: String
    var body: String
    /// 알림을 누르면 열 앱 링크 (app/src/lib/backgroundShare.ts notificationRouteOf)
    var link: String
  }

  static func postLink(_ postId: String) -> String { "lifecuration://post/\(postId)" }

  static func retryLink(_ url: URL) -> String {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    let encoded = url.absoluteString.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    return "lifecuration://analyze?url=\(encoded)"
  }

  /// "성수 ○○카페 외 2곳" (이름이 길면 줄인다)
  static func placesSummary(_ names: [String]) -> String {
    guard let first = names.first else { return "" }
    let short = first.count > 24 ? String(first.prefix(23)) + "…" : first
    return names.count > 1 ? "\(short) 외 \(names.count - 1)곳" : short
  }

  enum Outcome: Equatable {
    case analyzed(AnalyzeResult)
    /// 토큰 갱신까지 실패 (로그인이 풀림)
    case signedOut
    /// 연결 실패 (재시도까지)
    case network
    /// 확장 실행 시간이 끝나 기다리지 못함
    case expired
  }

  static func notice(for outcome: Outcome, sharedURL: URL) -> Notice {
    let retry = retryLink(sharedURL)
    switch outcome {
    case let .analyzed(.success(names, postId?, existing)):
      if existing {
        return Notice(title: "이미 저장한 게시물이에요",
                      body: names.isEmpty ? "눌러서 저장한 게시물을 볼 수 있어요." : "\(placesSummary(names)) · 눌러서 보기",
                      link: postLink(postId))
      }
      if names.isEmpty {
        return Notice(title: "게시물을 저장했어요",
                      body: "캡션에서 장소를 찾지 못했어요. 눌러서 직접 추가할 수 있어요.",
                      link: postLink(postId))
      }
      return Notice(title: "장소 \(names.count)곳을 저장했어요", body: placesSummary(names), link: postLink(postId))
    case let .analyzed(.success(names, nil, _)):
      let found = names.isEmpty ? "분석은 끝났지만" : "장소 \(names.count)곳을 찾았지만"
      return Notice(title: "저장하지 못했어요", body: "\(found) 저장하지 못했어요. 눌러서 다시 시도해요.", link: retry)
    case let .analyzed(.failure(code)):
      return failureNotice(code: code, retry: retry)
    case .signedOut:
      return Notice(title: "로그인이 풀렸어요",
                    body: "눌러서 앱을 열면 다시 로그인하고 저장할 수 있어요.",
                    link: retry)
    case .network:
      return Notice(title: "저장하지 못했어요", body: "인터넷 연결을 확인하고 눌러서 다시 시도해요.", link: retry)
    case .expired:
      return Notice(title: "저장이 늦어지고 있어요", body: "눌러서 앱에서 확인해요. 이미 저장됐으면 바로 보여 드려요.", link: retry)
    }
  }

  /// app/src/lib/analyzeClient.ts ERROR_TITLE·ERROR_HINT 를 알림 길이로 줄였다
  private static func failureNotice(code: String, retry: String) -> Notice {
    switch code {
    case "UNSUPPORTED_URL":
      return Notice(title: "지원하지 않는 링크예요", body: "YouTube 쇼츠, Instagram 릴스, TikTok 영상 링크만 저장할 수 있어요.", link: retry)
    case "CAPTION_FETCH_FAILED":
      return Notice(title: "영상 캡션을 가져오지 못했어요", body: "비공개이거나 삭제된 영상일 수 있어요. 눌러서 다시 시도해요.", link: retry)
    case "RATE_LIMITED":
      return Notice(title: "오늘은 더 분석할 수 없어요", body: "분석 한도를 다 썼어요. 잠시 뒤 눌러서 다시 시도해요.", link: retry)
    case "AUTH_INVALID":
      return Notice(title: "로그인이 풀렸어요", body: "눌러서 앱을 열면 다시 로그인하고 저장할 수 있어요.", link: retry)
    default:
      return Notice(title: "저장하지 못했어요", body: "잠시 뒤 눌러서 다시 시도해요.", link: retry)
    }
  }

  // MARK: - 진행 중 공유 (같은 링크를 연달아 공유)

  /// 진행 중으로 볼 시간. analyze 요청 마감(40초)보다 길게
  static let inflightWindow: TimeInterval = 90

  static func isInflight(_ key: String, in table: [String: Double], now: Date) -> Bool {
    guard let started = table[key] else { return false }
    return now.timeIntervalSince1970 - started < inflightWindow
  }

  /// 오래된 항목을 지운 표
  static func pruned(_ table: [String: Double], now: Date) -> [String: Double] {
    table.filter { now.timeIntervalSince1970 - $0.value < inflightWindow }
  }
}
