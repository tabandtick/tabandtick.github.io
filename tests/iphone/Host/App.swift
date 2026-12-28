import SwiftUI
import WebKit
// As the app's (mobile/App.tsx): the page has the whole screen, and the keyboard goes over it
struct Web: UIViewRepresentable {
  func makeUIView(context: Context) -> WKWebView {
    let v = WKWebView()
    v.scrollView.contentInsetAdjustmentBehavior = .never
    v.scrollView.bounces = false
    if #available(iOS 16.4, *) { v.isInspectable = true }
    let env = ProcessInfo.processInfo.environment // PAGE: what's after the address, if anything (see run.mjs)
    v.load(URLRequest(url: URL(string: "http://127.0.0.1:" + (env["PORT"] ?? "0") + "/" + (env["PAGE"] ?? ""))!)); return v
  }
  func updateUIView(_ v: WKWebView, context: Context) {}
}
@main struct HostApp: App { var body: some Scene { WindowGroup { Web().ignoresSafeArea() } } }
