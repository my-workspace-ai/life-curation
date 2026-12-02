// Life Curation 공유 확장. expo-sharing 템플릿(ShareIntoViewController.swift)을 prebuild 때 이 파일로 바꾼다
// (plugins/share-extension/withBackgroundShare.js). 순수 로직은 ShareCore.swift, 결정 근거는 docs/product/background-share.md.
//
// 흐름
// - 로그인 세션(공유 키체인) + 알림 허용 + 지원 링크 → 앱을 열지 않고 "저장할게요" 카드를 잠깐 띄우고 닫는다.
//   분석·저장(analyze)은 ProcessInfo.performExpiringActivity 안에서 이어 하고, 끝나면 로컬 알림으로 결과를 알린다.
// - 조건이 하나라도 빠지면 expo-sharing 원래 방식대로 payload 를 App Group 에 넣고 앱을 연다 (분석 화면).
// - 새로 저장했으면 앱이 공유 키체인에 미리 써 둔 잊은 곳 후보(app/src/lib/shareReminderSync.ts)를 알림 본문에 한 줄 붙이고,
//   그 영상 썸네일을 첨부 이미지로, "잊은 곳 보기" 버튼을 단다. 쓴 후보는 키체인 항목에 적어 앱이 노출 기록으로 옮긴다.
import UIKit
import UniformTypeIdentifiers
import UserNotifications
import Security

// MARK: - 설정 (Info.plist, 플러그인이 넣는다)

private enum ShareInfo {
  static func string(_ key: String) -> String? { Bundle.main.object(forInfoDictionaryKey: key) as? String }
  static var appGroupId: String? { string("AppGroupId") }
  static var hostScheme: String? { string("MainTargetUrlScheme") }
  static var keychainService: String? { string("LCKeychainService") }
  static var configKey: String? { string("LCConfigKey") }
  static var reminderKey: String? { string("LCReminderKey") }
}

// MARK: - 공유 키체인 (expo-secure-store 와 같은 항목 모양)

private struct SharedKeychain {
  /// expo-secure-store 는 requireAuthentication=false 항목의 서비스 이름 뒤에 ":no-auth" 를 붙인다
  let service: String
  let accessGroup: String

  init?(service: String?, accessGroup: String?) {
    guard let service, let accessGroup else { return nil }
    self.service = service + ":no-auth"
    self.accessGroup = accessGroup
  }

  private func query(_ key: String) -> [String: Any] {
    let account = Data(key.utf8)
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrGeneric as String: account,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: accessGroup,
    ]
  }

  func read(_ key: String) -> String? {
    var q = query(key)
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    q[kSecReturnData as String] = kCFBooleanTrue
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  /// 이미 있는 항목만 바꾼다 (앱이 만든 항목의 접근 설정을 그대로 둔다)
  @discardableResult
  func update(_ key: String, _ value: String) -> Bool {
    SecItemUpdate(query(key) as CFDictionary, [kSecValueData as String: Data(value.utf8)] as CFDictionary) == errSecSuccess
  }
}

private struct ShareConfig: Decodable {
  let supabaseUrl: String
  let anonKey: String
  let sessionKey: String
}

// MARK: - 분석 호출

private final class BackgroundAnalyzer {
  private let config: ShareConfig
  private let keychain: SharedKeychain
  private let session: URLSession
  private var task: URLSessionDataTask?
  private let lock = NSLock()
  private var cancelled = false

  init(config: ShareConfig, keychain: SharedKeychain) {
    self.config = config
    self.keychain = keychain
    let conf = URLSessionConfiguration.ephemeral
    conf.timeoutIntervalForRequest = 45 // 서버 마감 40초 + 여유 (analyzeClient.ts TIMEOUT_MS)
    conf.timeoutIntervalForResource = 50
    conf.waitsForConnectivity = false
    session = URLSession(configuration: conf)
  }

  func cancel() {
    lock.lock(); cancelled = true; let t = task; lock.unlock()
    t?.cancel()
  }

  private var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return cancelled }

  func run(url: URL) async -> ShareCore.Outcome {
    guard let json = keychain.read(config.sessionKey), var current = ShareCore.parseSession(json) else { return .signedOut }

    if ShareCore.needsRefresh(current, now: Date()) {
      switch await refresh(current) {
      case .some(let s): current = s
      case .none: return isCancelled ? .expired : .signedOut
      }
    }

    var result = await analyzeWithRetry(url: url, token: current.accessToken)
    if case .analyzed(.failure(code: "AUTH_INVALID")) = result {
      // 토큰이 서버에서 거부됨 → 한 번 갱신하고 다시 (analyzeWithAuth.ts 와 같은 순서, 비로그인 재시도는 하지 않는다)
      guard let s = await refresh(current) else { return isCancelled ? .expired : .signedOut }
      result = await analyzeWithRetry(url: url, token: s.accessToken)
      if case .analyzed(.failure(code: "AUTH_INVALID")) = result { return .signedOut }
    }
    return result
  }

  /// 연결 오류만 한 번 더 시도 (networkRetry.ts 와 같은 생각)
  private func analyzeWithRetry(url: URL, token: String) async -> ShareCore.Outcome {
    let first = await analyze(url: url, token: token)
    guard first == .network, !isCancelled else { return first }
    try? await Task.sleep(nanoseconds: 1_200_000_000)
    return isCancelled ? .expired : await analyze(url: url, token: token)
  }

  private func analyze(url: URL, token: String) async -> ShareCore.Outcome {
    guard let endpoint = URL(string: config.supabaseUrl + "/functions/v1/analyze") else { return .analyzed(.failure(code: "CONFIG_MISSING")) }
    var req = URLRequest(url: endpoint)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue(config.anonKey, forHTTPHeaderField: "apikey")
    req.httpBody = try? JSONSerialization.data(withJSONObject: ["url": url.absoluteString])
    switch await send(req) {
    case let .success((status, data)): return .analyzed(ShareCore.parseAnalyze(status: status, data: data))
    case .failure: return isCancelled ? .expired : .network
    }
  }

  /// 완료 알림에 붙일 잊은 곳 후보를 꺼내고 쓴 것으로 적는다 (새로 저장했을 때만). 앱이 다음에 읽어 노출 기록으로 옮긴다
  func takeReminder(for outcome: ShareCore.Outcome) -> ShareCore.ReminderCandidate? {
    guard let context = ShareCore.reminderContext(for: outcome),
          let key = ShareInfo.reminderKey,
          let json = keychain.read(key),
          let store = ShareCore.parseReminderStore(json) else { return nil }
    let userId = keychain.read(config.sessionKey).flatMap(ShareCore.sessionUserId)
    let now = Date()
    guard let pick = ShareCore.pickReminder(store, userId: userId, savedPostId: context.postId,
                                            savedNames: context.placeNames, now: now) else { return nil }
    if let next = ShareCore.consumeReminder(json, placeId: pick.placeId, now: now) { keychain.update(key, next) }
    return pick
  }

  /// 리프레시 토큰으로 새 세션을 받아 키체인에 쓴다. 앱(supabase-js)은 다음 getSession() 때 이 값을 읽는다
  private func refresh(_ s: ShareCore.Session) async -> ShareCore.Session? {
    guard let endpoint = URL(string: config.supabaseUrl + "/auth/v1/token?grant_type=refresh_token") else { return nil }
    var req = URLRequest(url: endpoint)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue(config.anonKey, forHTTPHeaderField: "apikey")
    req.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": s.refreshToken])
    guard case let .success((status, data)) = await send(req), status == 200,
          let next = ShareCore.refreshedSession(from: data, now: Date()) else { return nil }
    keychain.update(config.sessionKey, next.json)
    return next.session
  }

  private func send(_ req: URLRequest) async -> Result<(Int, Data), Error> {
    await withCheckedContinuation { cont in
      let t = session.dataTask(with: req) { data, response, error in
        if let error { cont.resume(returning: .failure(error)); return }
        cont.resume(returning: .success(((response as? HTTPURLResponse)?.statusCode ?? 0, data ?? Data())))
      }
      lock.lock(); task = t; let stop = cancelled; lock.unlock()
      if stop { t.cancel() }
      t.resume()
    }
  }
}

/// 백그라운드 작업을 한 번만 시작했는지 (performExpiringActivity 블록은 다른 스레드에서 두 번 불릴 수 있다)
private final class WorkState {
  private let lock = NSLock()
  private var started = false
  /// 처음 부르면 true
  func begin() -> Bool {
    lock.lock(); defer { lock.unlock() }
    if started { return false }
    started = true
    return true
  }
}

// MARK: - 화면

class ShareIntoViewController: UIViewController {
  private var started = false
  private let card = UIView()
  private let titleLabel = UILabel()
  private let bodyLabel = UILabel()

  override init(nibName nibNameOrNil: String?, bundle nibBundleOrNil: Bundle?) {
    super.init(nibName: nibNameOrNil, bundle: nibBundleOrNil)
    modalPresentationStyle = .overFullScreen
  }

  required init?(coder: NSCoder) {
    super.init(coder: coder)
    modalPresentationStyle = .overFullScreen
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    guard !started else { return }
    started = true
    Task { await handleShare() }
  }

  // MARK: 판단

  private func handleShare() async {
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    let payloads = await Self.readPayloads(items)
    guard !payloads.isEmpty else { close(); return }

    let sharedURL = payloads.lazy.compactMap { p -> URL? in
      p.type == .url ? URL(string: p.value) : ShareCore.firstURL(in: p.value)
    }.first

    guard let sharedURL, ShareCore.isSupported(sharedURL),
          let keychain = SharedKeychain(service: ShareInfo.keychainService, accessGroup: ShareInfo.appGroupId),
          let configKey = ShareInfo.configKey,
          let configJSON = keychain.read(configKey),
          let config = try? JSONDecoder().decode(ShareConfig.self, from: Data(configJSON.utf8)),
          keychain.read(config.sessionKey).flatMap(ShareCore.parseSession) != nil,
          await Self.notificationsAllowed()
    else {
      openApp(with: payloads)
      return
    }

    let key = ShareCore.dedupeKey(sharedURL)
    if Self.markInflight(key) == false {
      show(title: "이미 저장하고 있어요", body: "끝나면 알림으로 알려 드릴게요.")
      dismissSoon()
      return
    }

    show(title: "저장할게요", body: Self.savingBody())
    startBackgroundWork(url: sharedURL, key: key, analyzer: BackgroundAnalyzer(config: config, keychain: keychain))
    dismissSoon()
  }

  private static func notificationsAllowed() async -> Bool {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    switch settings.authorizationStatus {
    case .authorized, .provisional, .ephemeral: return true
    default: return false
    }
  }

  // MARK: 백그라운드 작업

  /// 확장이 닫힌 뒤에도 끝까지 하도록 시스템에 시간을 요청한다. 시간이 끝나면(expired) 요청을 멈추고 "늦어지고 있어요" 알림을 남긴다.
  /// 서버는 요청을 받은 뒤 저장까지 하므로, 응답을 못 받아도 저장은 됐을 수 있다 → 알림을 누르면 다시 확인(이미 저장분이면 외부 호출 없이 응답)
  private func startBackgroundWork(url: URL, key: String, analyzer: BackgroundAnalyzer) {
    let state = WorkState()
    ProcessInfo.processInfo.performExpiringActivity(withReason: "lifecuration.share.analyze") { expired in
      if expired {
        // 시간을 받지 못하고 바로 끝난 경우(시작 전)에도 결과를 확인할 길은 남긴다
        if state.begin() { Task.detached { await Self.post(ShareCore.notice(for: .expired, sharedURL: url)); Self.clearInflight(key) } }
        analyzer.cancel()
        return
      }
      guard state.begin() else { return }
      let done = DispatchSemaphore(value: 0)
      Task.detached {
        let outcome = await analyzer.run(url: url)
        Self.clearInflight(key)
        var notice = ShareCore.notice(for: outcome, sharedURL: url)
        if let reminder = analyzer.takeReminder(for: outcome) { notice = ShareCore.withReminder(notice, reminder) }
        await Self.post(notice)
        done.signal()
      }
      done.wait()
    }
  }

  nonisolated private static func post(_ notice: ShareCore.Notice) async {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.sound = .default
    content.threadIdentifier = "share"
    var info: [String: String] = ["url": notice.link]
    if let reminderLink = notice.reminderLink { info["reminderUrl"] = reminderLink }
    content.userInfo = info
    if let category = notice.categoryId {
      await registerReminderCategory()
      content.categoryIdentifier = category
    }
    // 길게 누르면 잊은 곳 영상 장면이 크게 보인다. 못 받으면 글자만 보낸다
    if let imageURL = notice.imageURL, let attachment = await downloadAttachment(imageURL) {
      content.attachments = [attachment]
    }
    let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
    try? await UNUserNotificationCenter.current().add(request)
  }

  /// "잊은 곳 보기" 버튼 묶음. 앱이 따로 등록하지 않아도 되도록 확장이 처음 쓸 때 기존 묶음에 더한다
  nonisolated private static func registerReminderCategory() async {
    let center = UNUserNotificationCenter.current()
    let existing = await center.notificationCategories()
    guard !existing.contains(where: { $0.identifier == ShareCore.reminderCategory }) else { return }
    let open = UNNotificationAction(identifier: ShareCore.reminderAction, title: "잊은 곳 보기", options: [.foreground])
    let category = UNNotificationCategory(identifier: ShareCore.reminderCategory, actions: [open], intentIdentifiers: [], options: [])
    center.setNotificationCategories(existing.union([category]))
  }

  /// 썸네일을 임시 파일로 받아 알림 첨부로 만든다 (JPEG·PNG·GIF, 5MB 이하, 5초 안). 실패하면 nil
  nonisolated private static func downloadAttachment(_ url: URL) async -> UNNotificationAttachment? {
    let conf = URLSessionConfiguration.ephemeral
    conf.timeoutIntervalForRequest = 5
    conf.timeoutIntervalForResource = 6
    let session = URLSession(configuration: conf)
    defer { session.finishTasksAndInvalidate() }
    guard let (data, response) = try? await session.data(from: url),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let ext = ShareCore.attachmentExtension(for: data) else { return nil }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("lc-reminder-\(UUID().uuidString).\(ext)")
    do {
      try data.write(to: file)
      // 시스템이 파일을 알림 저장소로 옮긴다
      return try UNNotificationAttachment(identifier: "reminder-thumbnail", url: file, options: nil)
    } catch {
      return nil
    }
  }

  // MARK: 같은 링크 연달아 공유

  nonisolated private static var defaults: UserDefaults? { ShareInfo.appGroupId.flatMap { UserDefaults(suiteName: $0) } }
  nonisolated private static let inflightKey = "lc.share.inflight"
  nonisolated private static let countKey = "lc.share.background-count"

  /// 진행 중이 아니면 표시하고 true. 이미 진행 중이면 false
  private static func markInflight(_ key: String) -> Bool {
    guard let d = defaults else { return true }
    let now = Date()
    var table = ShareCore.pruned((d.dictionary(forKey: inflightKey) as? [String: Double]) ?? [:], now: now)
    if ShareCore.isInflight(key, in: table, now: now) { return false }
    table[key] = now.timeIntervalSince1970
    d.set(table, forKey: inflightKey)
    return true
  }

  nonisolated private static func clearInflight(_ key: String) {
    guard let d = defaults else { return }
    var table = (d.dictionary(forKey: inflightKey) as? [String: Double]) ?? [:]
    table.removeValue(forKey: key)
    d.set(table, forKey: inflightKey)
  }

  /// 처음 두 번은 공유 목록 앞쪽에 두는 방법을 함께 알려 준다
  private static func savingBody() -> String {
    let count = (defaults?.integer(forKey: countKey) ?? 0) + 1
    defaults?.set(count, forKey: countKey)
    let base = "보던 영상을 계속 보세요. 끝나면 알림으로 알려 드릴게요."
    return count <= 2 ? base + "\n공유 목록 끝 '더 보기 > 편집'에서 즐겨찾기에 넣으면 맨 앞에 보여요." : base
  }

  // MARK: 카드

  private func show(title: String, body: String) {
    let surface = Self.color("Surface", fallback: .secondarySystemBackground)
    card.backgroundColor = surface
    card.layer.cornerRadius = 16
    card.layer.shadowColor = UIColor.black.cgColor
    card.layer.shadowOpacity = 0.18
    card.layer.shadowRadius = 16
    card.layer.shadowOffset = CGSize(width: 0, height: 4)
    card.translatesAutoresizingMaskIntoConstraints = false
    card.isAccessibilityElement = true
    card.accessibilityLabel = "\(title). \(body)"

    let icon = UIImageView(image: UIImage(systemName: "bookmark.fill"))
    icon.tintColor = Self.color("Accent", fallback: .systemOrange)
    icon.contentMode = .scaleAspectFit
    icon.translatesAutoresizingMaskIntoConstraints = false

    titleLabel.text = title
    titleLabel.font = .preferredFont(forTextStyle: .headline)
    titleLabel.adjustsFontForContentSizeCategory = true
    titleLabel.textColor = Self.color("TextPrimary", fallback: .label)
    titleLabel.numberOfLines = 0
    bodyLabel.text = body
    bodyLabel.font = .preferredFont(forTextStyle: .subheadline)
    bodyLabel.adjustsFontForContentSizeCategory = true
    bodyLabel.textColor = Self.color("TextSecondary", fallback: .secondaryLabel)
    bodyLabel.numberOfLines = 0

    let texts = UIStackView(arrangedSubviews: [titleLabel, bodyLabel])
    texts.axis = .vertical
    texts.spacing = 4
    let row = UIStackView(arrangedSubviews: [icon, texts])
    row.axis = .horizontal
    row.alignment = .top
    row.spacing = 12
    row.translatesAutoresizingMaskIntoConstraints = false

    card.addSubview(row)
    view.addSubview(card)
    NSLayoutConstraint.activate([
      icon.widthAnchor.constraint(equalToConstant: 22),
      icon.heightAnchor.constraint(equalToConstant: 22),
      row.topAnchor.constraint(equalTo: card.topAnchor, constant: 16),
      row.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -16),
      row.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
      row.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
      card.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
      card.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
      card.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
    ])

    if !UIAccessibility.isReduceMotionEnabled {
      card.transform = CGAffineTransform(translationX: 0, y: 40)
      card.alpha = 0
      UIView.animate(withDuration: 0.25) {
        self.card.transform = .identity
        self.card.alpha = 1
      }
    }
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    UIAccessibility.post(notification: .announcement, argument: card.accessibilityLabel)
  }

  /// 디자인 토큰 색 (Info.plist LCColor<Name>Light/Dark, 플러그인이 tokens 와 같은 값을 넣는다)
  private static func color(_ name: String, fallback: UIColor) -> UIColor {
    guard let light = ShareInfo.string("LCColor\(name)Light").flatMap(UIColor.init(hex:)),
          let dark = ShareInfo.string("LCColor\(name)Dark").flatMap(UIColor.init(hex:)) else { return fallback }
    return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
  }

  private func dismissSoon() {
    // 카드를 읽을 시간 (VoiceOver 면 조금 더)
    let delay: Double = UIAccessibility.isVoiceOverRunning ? 3.0 : 1.6
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.close() }
  }

  private func close() {
    extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
  }

  // MARK: 앱 열기 (expo-sharing 원래 방식)

  private func openApp(with payloads: [SharePayload]) {
    if let appGroupId = ShareInfo.appGroupId, let d = UserDefaults(suiteName: appGroupId),
       let encoded = try? JSONEncoder().encode(payloads) {
      d.set(encoded, forKey: SHARE_INTO_DEFAULTS_KEY)
    }
    guard let scheme = ShareInfo.hostScheme, let url = URL(string: "\(scheme)://expo-sharing") else { close(); return }
    // expo-sharing 템플릿과 같은 방법: 응답자 체인에서 UIApplication 을 찾아 연다
    var responder: UIResponder? = self
    while let r = responder {
      if let app = r as? UIApplication {
        app.open(url, options: [:], completionHandler: nil)
        break
      }
      responder = r.next
    }
    close()
  }

  // MARK: payload 읽기 (텍스트·웹 링크만. app.json activationRule 과 같다)

  private static func readPayloads(_ items: [NSExtensionItem]) async -> [SharePayload] {
    var out: [SharePayload] = []
    for item in items {
      for provider in item.attachments ?? [] {
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
           let url = await load(provider, UTType.url.identifier) as? URL {
          out.append(SharePayload(type: .url, value: url.absoluteString, mimeType: "text/html", metadata: nil))
        } else if provider.hasItemConformingToTypeIdentifier(UTType.text.identifier),
                  let text = await load(provider, UTType.text.identifier) as? String {
          out.append(SharePayload(type: .text, value: text, mimeType: "text/plain", metadata: nil))
        }
      }
    }
    return out
  }

  private static func load(_ provider: NSItemProvider, _ type: String) async -> NSSecureCoding? {
    await withCheckedContinuation { cont in
      provider.loadItem(forTypeIdentifier: type, options: nil) { item, _ in cont.resume(returning: item) }
    }
  }
}

private extension UIColor {
  convenience init?(hex: String) {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    self.init(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
  }
}
