import SwiftUI
@main struct HostApp: App {
  var body: some Scene { WindowGroup { ShareLink("Share it", item: URL(string: "https://example.com/shared")!).font(.largeTitle) } }
}
