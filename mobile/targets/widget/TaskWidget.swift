// The home-screen widget, on iPhone and iPad: one of your lists, chosen in the widget's
// settings, with a circle to tick each task off, as Google Tasks' own widget has. Tapping
// the list opens it in the app, and + starts a new task there (tabandtick://open).
//
// It asks Tab & Tick's server (supabase/functions/widget) with the app's own key, which
// the app keeps in the keychain of the App Group it shares with this widget (App.tsx).
// The server reads the list from Google Tasks and keeps none of it. What it last showed
// is kept here, in the App Group, for when the server can't be reached.
import AppIntents
import CryptoKit
import Foundation
import Security
import SwiftUI
import WidgetKit

// MARK: - Tab & Tick's server

struct ListInfo: Codable, Hashable { let id: String; let title: String }
struct WidgetTask: Codable, Hashable { let id: String; let title: String; let due: String?; var deadline: String? = nil; let sub: Bool }
struct Shown: Codable { let list: ListInfo; let tasks: [WidgetTask]; let more: Int }

enum Problem: String { case login, gone, offline }

struct ServerError: Error { let problem: Problem }

enum Server {
  static let url = URL(string: "https://kmaekpihwhuzsbumlafb.supabase.co/functions/v1/widget")!
  static let group = "group.com.tabandtick.app"

  // The app's key, as expo-secure-store keeps it: service "tabandtick-siri" (":no-auth"
  // added), the name "key" as data, in the App Group's keychain
  static func key() -> String? {
    let name = Data("key".utf8)
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "tabandtick-siri:no-auth",
      kSecAttrGeneric as String: name,
      kSecAttrAccount as String: name,
      kSecAttrAccessGroup as String: group,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private static func ask(_ request: URLRequest) async throws -> Data {
    guard let key = key() else { throw ServerError(problem: .login) }
    var request = request
    request.timeoutInterval = 15
    request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
    let data: Data, response: URLResponse
    do {
      (data, response) = try await URLSession.shared.data(for: request)
    } catch {
      throw ServerError(problem: .offline)
    }
    switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
    case 200: return data
    case 401, 403: throw ServerError(problem: .login) // no key, or Google's sign-in has gone
    case 404: throw ServerError(problem: .gone)
    default: throw ServerError(problem: .offline)
    }
  }

  private static func get(_ items: [URLQueryItem]) async throws -> Data {
    var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
    parts.queryItems = items
    return try await ask(URLRequest(url: parts.url!))
  }

  static func lists() async throws -> [ListInfo] {
    struct Answer: Codable { let lists: [ListInfo] }
    let lists = try JSONDecoder().decode(Answer.self, from: try await get([URLQueryItem(name: "lists", value: "")])).lists
    Kept.lists = lists
    return lists
  }

  // The list chosen, or with none, the one chosen for Siri, or your first
  static func list(_ id: String?) async throws -> Shown {
    try JSONDecoder().decode(Shown.self, from: try await get([URLQueryItem(name: "list", value: id ?? "")]))
  }

  static func tick(list: String, task: String) async throws {
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: ["list": list, "task": task, "done": true])
    _ = try await ask(request)
  }
}

// What was last shown, by list, and tasks just ticked, which a reload so soon after might
// still show. Only for the app's key it was kept with: another may be someone else's.
enum Kept {
  private static var store: UserDefaults? {
    guard let store = UserDefaults(suiteName: Server.group) else { return nil }
    let owner = Server.key().map { SHA256.hash(data: Data($0.utf8)).map { String(format: "%02x", $0) }.joined() } ?? ""
    if store.string(forKey: "widget-owner") != owner {
      for name in store.dictionaryRepresentation().keys where name.hasPrefix("widget-") { store.removeObject(forKey: name) }
      store.set(owner, forKey: "widget-owner")
    }
    return store
  }

  static func shown(_ id: String?) -> Shown? {
    guard let data = store?.data(forKey: "widget-shown:" + (id ?? "")) else { return nil }
    return try? JSONDecoder().decode(Shown.self, from: data)
  }

  static func keep(_ shown: Shown, as id: String?) {
    store?.set(try? JSONEncoder().encode(shown), forKey: "widget-shown:" + (id ?? ""))
  }

  static var lists: [ListInfo] {
    get { (store?.data(forKey: "widget-lists")).flatMap { try? JSONDecoder().decode([ListInfo].self, from: $0) } ?? [] }
    set { store?.set(try? JSONEncoder().encode(newValue), forKey: "widget-lists") }
  }

  static func ticked() -> Set<String> {
    let all = store?.dictionary(forKey: "widget-ticked") as? [String: Double] ?? [:]
    let now = Date().timeIntervalSince1970
    return Set(all.filter { now - $0.value < 120 }.keys)
  }

  static func tick(_ task: String, _ on: Bool) {
    var all = store?.dictionary(forKey: "widget-ticked") as? [String: Double] ?? [:]
    let now = Date().timeIntervalSince1970
    all = all.filter { now - $0.value < 120 }
    all[task] = on ? now : nil
    store?.set(all, forKey: "widget-ticked")
  }
}

// MARK: - Choosing the list, and ticking

struct TaskListEntity: AppEntity {
  static var typeDisplayRepresentation: TypeDisplayRepresentation = "List"
  static var defaultQuery = TaskListQuery()
  let id: String
  let title: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct TaskListQuery: EntityQuery {
  func entities(for identifiers: [String]) async throws -> [TaskListEntity] {
    let lists = (try? await Server.lists()) ?? Kept.lists
    return identifiers.map { id in TaskListEntity(id: id, title: lists.first { $0.id == id }?.title ?? "List") }
  }

  func suggestedEntities() async throws -> [TaskListEntity] {
    let lists = (try? await Server.lists()) ?? Kept.lists
    return lists.map { TaskListEntity(id: $0.id, title: $0.title) }
  }
}

struct ChooseList: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "Choose a list"
  static var description = IntentDescription("The list this widget shows.")

  @Parameter(title: "List")
  var list: TaskListEntity?
}

struct TickTask: AppIntent {
  static var title: LocalizedStringResource = "Tick off a task"
  static var isDiscoverable = false

  @Parameter(title: "List") var list: String
  @Parameter(title: "Task") var task: String

  init() {}
  init(list: String, task: String) {
    self.list = list
    self.task = task
  }

  func perform() async throws -> some IntentResult {
    Kept.tick(task, true)
    do {
      try await Server.tick(list: list, task: task)
    } catch {
      Kept.tick(task, false) // it shows again
    }
    return .result()
  }
}

// MARK: - The timeline

struct Entry: TimelineEntry {
  let date: Date
  let shown: Shown?
  let problem: Problem?
}

struct Provider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> Entry {
    Entry(date: Date(), shown: Shown(list: ListInfo(id: "", title: "My Tasks"), tasks: [
      WidgetTask(id: "1", title: "Buy milk", due: nil, sub: false),
      WidgetTask(id: "2", title: "Book flights", due: nil, sub: false),
      WidgetTask(id: "3", title: "Renew passport", due: nil, sub: false),
    ], more: 0), problem: nil)
  }

  func snapshot(for configuration: ChooseList, in context: Context) async -> Entry {
    if context.isPreview, Server.key() == nil { return placeholder(in: context) }
    return await load(configuration)
  }

  func timeline(for configuration: ChooseList, in context: Context) async -> Timeline<Entry> {
    let entry = await load(configuration)
    return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60)))
  }

  private func load(_ configuration: ChooseList) async -> Entry {
    let id = configuration.list?.id
    do {
      let shown = try await Server.list(id)
      Kept.keep(shown, as: id)
      return Entry(date: Date(), shown: without(Kept.ticked(), shown), problem: nil)
    } catch let error as ServerError where error.problem == .offline {
      if let kept = Kept.shown(id) { return Entry(date: Date(), shown: without(Kept.ticked(), kept), problem: nil) }
      return Entry(date: Date(), shown: nil, problem: .offline)
    } catch let error as ServerError {
      return Entry(date: Date(), shown: nil, problem: error.problem)
    } catch {
      return Entry(date: Date(), shown: nil, problem: .offline)
    }
  }

  private func without(_ ticked: Set<String>, _ shown: Shown) -> Shown {
    Shown(list: shown.list, tasks: shown.tasks.filter { !ticked.contains($0.id) }, more: shown.more)
  }
}

// MARK: - How it looks: Google Tasks' widget, in Tab & Tick's purple

private func dynamic(_ light: UInt32, _ dark: UInt32) -> Color {
  func color(_ hex: UInt32) -> UIColor {
    UIColor(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
  }
  return Color(UIColor { $0.userInterfaceStyle == .dark ? color(dark) : color(light) })
}

enum Palette {
  static let background = dynamic(0xffffff, 0x1e1f20)
  static let text = dynamic(0x1f1f1f, 0xe3e3e3)
  static let muted = dynamic(0x444746, 0xc4c7c5)
  static let accent = dynamic(0x6d4bd8, 0xbea8fa)
  static let onAccent = dynamic(0xffffff, 0x131314)
  static let red = dynamic(0xb3261e, 0xf2b8b5)
}

func openURL(_ list: String?, add: Bool = false) -> URL {
  var parts = URLComponents(string: "tabandtick://open")!
  var items: [URLQueryItem] = []
  if let list, !list.isEmpty { items.append(URLQueryItem(name: "list", value: list)) }
  if add { items.append(URLQueryItem(name: "add", value: "1")) }
  parts.queryItems = items.isEmpty ? nil : items
  return parts.url!
}

// "Today", "Tomorrow", "Yesterday", or "Fri 5 Dec", as Tab & Tick says it; and whether it's
// past. short: "5 Dec", and the year only if it's a year away or more
func dueLabel(_ due: String, now: Date = Date(), short: Bool = false) -> (String, Bool) {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = .current
  let parts = due.split(separator: "-").compactMap { Int($0) }
  guard parts.count == 3, let day = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return (due, false) }
  let today = calendar.startOfDay(for: now)
  let days = calendar.dateComponents([.day], from: today, to: day).day ?? 0
  let past = days < 0
  switch days {
  case -1: return ("Yesterday", true)
  case 0: return ("Today", false)
  case 1: return ("Tomorrow", false)
  default:
    let format = DateFormatter()
    format.locale = Locale.current
    let sameYear = short ? abs(days) < 365 : calendar.component(.year, from: day) == calendar.component(.year, from: today)
    format.setLocalizedDateFormatFromTemplate((short ? "dMMM" : "EEEdMMM") + (sameYear ? "" : "yyyy"))
    return (format.string(from: day), past)
  }
}

struct TaskWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: Entry

  private var small: Bool { family == .systemSmall }
  private let rowHeight: CGFloat = 26

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      header
      if let problem = entry.problem {
        say(problem)
      } else if let shown = entry.shown {
        if shown.tasks.isEmpty {
          Text("Nothing to do").font(.subheadline).foregroundStyle(Palette.muted)
          Spacer(minLength: 0)
        } else {
          rows(shown)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .containerBackground(for: .widget) { Palette.background }
    .widgetURL(openURL(entry.shown?.list.id))
  }

  private var header: some View {
    HStack(spacing: 8) {
      Text(entry.shown?.list.title ?? "Tab & Tick")
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(Palette.text)
        .lineLimit(1)
      Spacer(minLength: 0)
      if !small, entry.problem == nil, let list = entry.shown?.list.id {
        Link(destination: openURL(list, add: true)) {
          Image(systemName: "plus")
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(Palette.onAccent)
            .frame(width: 28, height: 28)
            .background(Circle().fill(Palette.accent))
            .widgetAccentable()
        }
        .accessibilityLabel("Add a task")
      }
    }
    .frame(height: 28)
  }

  private func say(_ problem: Problem) -> some View {
    VStack(alignment: .leading) {
      Text(problem == .login ? "Open Tab & Tick and log in to see your list here."
        : problem == .gone ? "This list was deleted. Hold the widget, then Edit Widget, to choose another."
        : "Can’t reach Tab & Tick just now. It’ll try again soon.")
        .font(.footnote)
        .foregroundStyle(Palette.muted)
      Spacer(minLength: 0)
    }
  }

  private func rows(_ shown: Shown) -> some View {
    GeometryReader { space in
      // As many rows as fit, keeping the last for "3 more" if they don't all
      let fit = max(1, Int((space.size.height + 2) / rowHeight))
      let all = shown.tasks.count + shown.more
      let showing = min(shown.tasks.count, all > fit ? fit - 1 : fit)
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(shown.tasks.prefix(showing).enumerated()), id: \.element.id) { _, task in
          row(task, list: shown.list.id)
        }
        if all > showing {
          Text("\(all - showing) more")
            .font(.caption)
            .foregroundStyle(Palette.muted)
            .padding(.leading, 30)
            .frame(height: rowHeight)
        }
      }
    }
  }

  private func row(_ task: WidgetTask, list: String) -> some View {
    HStack(spacing: 8) {
      Button(intent: TickTask(list: list, task: task.id)) {
        Image(systemName: "circle")
          .font(.system(size: 18, weight: .regular))
          .foregroundStyle(Palette.muted)
          .frame(width: 22, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Tick off \(task.title)")
      Text(task.title)
        .font(.system(size: 14))
        .foregroundStyle(Palette.text)
        .lineLimit(1)
      Spacer(minLength: 0)
      if !small {
        // If they're the same day, there's just the deadline; two are said shortly, for the title's sake
        let due = task.due == task.deadline ? nil : task.due
        if let due { day(due, short: task.deadline != nil) }
        if let deadline = task.deadline { day(deadline, short: due != nil, deadline: true) }
      }
    }
    .padding(.leading, task.sub ? 22 : 0)
    .frame(height: rowHeight)
    .invalidatableContent()
  }

  // A task's date, or with a flag as in the app, its deadline: red once it's past
  private func day(_ day: String, short: Bool, deadline: Bool = false) -> some View {
    let (label, past) = dueLabel(day, short: short)
    return HStack(spacing: 2) {
      if deadline { Image(systemName: "flag").font(.system(size: 9, weight: past ? .semibold : .regular)) }
      Text(label).lineLimit(1)
    }
    .font(.system(size: 11, weight: past ? .semibold : .regular))
    .foregroundStyle(past ? Palette.red : Palette.muted)
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(deadline ? "Deadline: \(label)" : label)
  }
}

// MARK: - The widget

struct TaskListWidget: Widget {
  let kind = "TaskList"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: kind, intent: ChooseList.self, provider: Provider()) { entry in
      TaskWidgetView(entry: entry)
    }
    .configurationDisplayName("List")
    .description("One of your lists. Tick tasks off here, or tap to open it.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge])
  }
}

@main
struct TabAndTickWidgets: WidgetBundle {
  var body: some Widget {
    TaskListWidget()
  }
}
