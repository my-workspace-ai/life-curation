// 공유 확장의 순수 로직 (UIKit·네트워크 없음). Foundation 만 써서 Mac 에서 `swiftc` 로 따로 검증한다
// (plugins/share-extension/test.sh). prebuild 때 플러그인이 ShareIntoViewController.swift 앞에 이어 붙인다.
import Foundation

enum ShareCore {
  // MARK: - 링크

  /// app/src/lib/clipboardLink.ts supportedPlatformOf 와 같은 호스트.
  /// 네이버 지도(naver.me·map.naver.com) 리스트 링크는 analyze 대상이 아니라 넣지 않는다. 지원하지 않는 링크라 앱을 열고,
  /// 앱의 분석 화면이 리스트 가져오기 화면(/import/naver)으로 바꿔 연다 (app/src/lib/naverList.ts isNaverMapLink)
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

  /// 세션 JSON 의 user.id (리마인드 후보가 같은 사용자 것인지 확인용)
  static func sessionUserId(_ json: String) -> String? {
    guard let data = json.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    let dict = (obj["currentSession"] as? [String: Any]) ?? obj
    guard let id = (dict["user"] as? [String: Any])?["id"] as? String, !id.isEmpty else { return nil }
    return id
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
    /// 리마인드를 붙였을 때 "잊은 곳 보기" 버튼이 열 링크 (userInfo.reminderUrl)
    var reminderLink: String? = nil
    /// 알림 버튼 묶음 (리마인드를 붙였을 때 reminderCategory)
    var categoryId: String? = nil
    /// 알림 첨부 이미지로 내려받을 썸네일 (https)
    var imageURL: URL? = nil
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

  // MARK: - 잊은 곳 리마인드 (app/src/lib/shareReminder.ts 가 공유 키체인에 써 둔 후보)

  /// 알림 버튼 묶음·버튼 id. app/plugins/share-extension/constants.json reminderCategory·reminderAction 과 같다 (테스트가 확인)
  static let reminderCategory = "lc-share-reminder"
  static let reminderAction = "open-reminder"
  static let reminderStoreVersion = 1

  struct ReminderCandidate: Equatable {
    var placeId: String
    var postId: String
    var placeName: String
    /// 알림 본문에 덧붙일 한 줄 ("참, 3주 전에 저장한 ○○은 아직 안 가셨네요")
    var line: String
    var thumbnailURL: URL?
    var sourceURL: URL?
    /// epoch 초
    var notBefore: Double
    var expiresAt: Double
  }

  struct ReminderStore: Equatable {
    var userId: String
    var candidates: [ReminderCandidate]
    /// 장소 id → 알림에 쓴 시각 (epoch 초)
    var consumed: [String: Double]
  }

  private static func httpsURL(_ v: Any?) -> URL? {
    guard let s = v as? String, let url = URL(string: s), url.scheme?.lowercased() == "https", url.host != nil else { return nil }
    return url
  }

  private static func nonEmpty(_ v: Any?) -> String? {
    guard let s = v as? String, !s.isEmpty else { return nil }
    return s
  }

  static func parseReminderStore(_ json: String) -> ReminderStore? {
    guard let data = json.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          (obj["v"] as? NSNumber)?.intValue == reminderStoreVersion,
          let userId = nonEmpty(obj["userId"]) else { return nil }
    let candidates = ((obj["candidates"] as? [[String: Any]]) ?? []).compactMap { c -> ReminderCandidate? in
      guard let placeId = nonEmpty(c["placeId"]), let postId = nonEmpty(c["postId"]),
            let placeName = nonEmpty(c["placeName"]), let line = nonEmpty(c["line"]),
            let notBefore = (c["notBefore"] as? NSNumber)?.doubleValue,
            let expiresAt = (c["expiresAt"] as? NSNumber)?.doubleValue else { return nil }
      return ReminderCandidate(placeId: placeId, postId: postId, placeName: placeName, line: line,
                               thumbnailURL: httpsURL(c["thumbnailUrl"]), sourceURL: httpsURL(c["sourceUrl"]),
                               notBefore: notBefore, expiresAt: expiresAt)
    }
    var consumed: [String: Double] = [:]
    for (k, v) in (obj["consumed"] as? [String: Any]) ?? [:] {
      if let t = (v as? NSNumber)?.doubleValue, !k.isEmpty { consumed[k] = t }
    }
    return ReminderStore(userId: userId, candidates: candidates, consumed: consumed)
  }

  /// 장소 이름 비교용: 소문자 + 글자·숫자만 (app/src/lib/collections.ts normalizePlaceName 과 같은 생각)
  static func normalizedName(_ name: String) -> String {
    String(name.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(Character.init))
  }

  /// 새로 저장했을 때만 리마인드를 붙인다 (이미 저장한 게시물·저장 실패·오류에는 붙이지 않는다). 붙일 수 있으면 (게시물 id, 장소 이름)
  static func reminderContext(for outcome: Outcome) -> (postId: String, placeNames: [String])? {
    if case let .analyzed(.success(names, postId?, false)) = outcome { return (postId, names) }
    return nil
  }

  /// 알림에 붙일 후보. 다른 사용자 것·이미 쓴 것·유효 시각 밖·방금 저장한 게시물·같은 이름 장소는 건너뛴다
  static func pickReminder(_ store: ReminderStore, userId: String?, savedPostId: String, savedNames: [String], now: Date) -> ReminderCandidate? {
    guard let userId, store.userId == userId else { return nil }
    let t = now.timeIntervalSince1970
    let saved = Set(savedNames.map(normalizedName).filter { !$0.isEmpty })
    return store.candidates.first { c in
      store.consumed[c.placeId] == nil && c.notBefore <= t && t < c.expiresAt
        && c.postId != savedPostId && !saved.contains(normalizedName(c.placeName))
    }
  }

  /// 후보를 썼다고 적은 JSON (다른 필드는 그대로 둔다). 앱이 다음에 읽어 노출 기록으로 옮긴다
  static func consumeReminder(_ json: String, placeId: String, now: Date) -> String? {
    guard let data = json.data(using: .utf8),
          var obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    var consumed = (obj["consumed"] as? [String: Any]) ?? [:]
    consumed[placeId] = Int(now.timeIntervalSince1970)
    obj["consumed"] = consumed
    guard let out = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
    return String(data: out, encoding: .utf8)
  }

  /// 완료 알림 본문 아래에 리마인드 한 줄을 붙이고, 버튼 묶음·첨부 이미지를 단다
  static func withReminder(_ notice: Notice, _ reminder: ReminderCandidate) -> Notice {
    var out = notice
    out.body = notice.body + "\n" + reminder.line
    out.reminderLink = postLink(reminder.postId)
    out.categoryId = reminderCategory
    out.imageURL = reminder.thumbnailURL
    return out
  }

  /// 알림 첨부 이미지 상한 (iOS 이미지 첨부 한도 10MB 보다 작게)
  static let attachmentMaxBytes = 5_000_000

  /// 내려받은 이미지의 확장자 (첨부 형식은 확장자로 정해진다). JPEG·PNG·GIF 만, 아니면 nil
  static func attachmentExtension(for data: Data) -> String? {
    guard data.count <= attachmentMaxBytes else { return nil }
    let head = [UInt8](data.prefix(8))
    if head.starts(with: [0xFF, 0xD8, 0xFF]) { return "jpg" }
    if head.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "png" }
    if head.starts(with: Array("GIF8".utf8)) { return "gif" }
    return nil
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
