// "Hey Siri, add a task in Tab & Tick": Siri asks "What's the task?", and Tab & Tick's
// server adds it to your Google Tasks (supabase/functions/voice), reading a list named
// at the end ("Milk to Shopping") and a date ("Dentist tomorrow"). Siri says what it did.
// It uses the key the app was given when you logged in (see giveAppSiriKey in tasks.js),
// kept in the keychain by expo-secure-store (service "tabandtick-siri", key "key"), in the
// App Group's access group, which the widget also reads (widget/server.ts, targets/widget).
// Not naming an access group here finds it in any the app has.
// plugins/withSiri.js puts this file in the app's own target, where iOS finds it.
import AppIntents
import Foundation
import Security

struct AddTaskIntent: AppIntent {
  static var title: LocalizedStringResource = "Add a task"
  static var description = IntentDescription("Adds a task to your Google Tasks, through Tab & Tick.")
  static var openAppWhenRun = false
  // Not from a locked phone: anyone could pick it up
  static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Task", requestValueDialog: "What’s the task?")
  var task: String

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let key = SiriKey.read() else {
      return .result(dialog: "Open Tab & Tick and log in, then try again.")
    }
    var request = URLRequest(url: URL(string: "https://kmaekpihwhuzsbumlafb.supabase.co/functions/v1/voice")!)
    request.httpMethod = "POST"
    request.timeoutInterval = 20
    request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let day = DateFormatter()
    day.locale = Locale(identifier: "en_US_POSIX")
    day.dateFormat = "yyyy-MM-dd"
    request.httpBody = try JSONSerialization.data(withJSONObject: ["text": task, "today": day.string(from: Date())])
    do {
      let (data, response) = try await URLSession.shared.data(for: request)
      if (response as? HTTPURLResponse)?.statusCode == 401 { // the app makes a new key when it's opened
        return .result(dialog: "Open Tab & Tick, then try again.")
      }
      let said = String(data: data, encoding: .utf8) ?? ""
      return .result(dialog: "\(said.isEmpty ? "Tab & Tick didn’t answer. Try again in a moment." : said)")
    } catch {
      return .result(dialog: "Tab & Tick can’t be reached. Try again in a moment.")
    }
  }
}

struct TabAndTickShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AddTaskIntent(),
      phrases: [
        "Add a task in \(.applicationName)",
        "Add a task to \(.applicationName)",
        "Add to \(.applicationName)",
        "New task in \(.applicationName)",
      ],
      shortTitle: "Add a task",
      systemImageName: "checkmark.circle"
    )
  }
}

// The key, as expo-secure-store keeps it (its service gets ":no-auth" added, and the key
// name is stored as data)
enum SiriKey {
  static func read() -> String? {
    let name = Data("key".utf8)
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "tabandtick-siri:no-auth",
      kSecAttrGeneric as String: name,
      kSecAttrAccount as String: name,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }
}
