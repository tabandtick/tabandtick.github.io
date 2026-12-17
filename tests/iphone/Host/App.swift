import SwiftUI
import WebKit
struct Web: UIViewRepresentable {
  func makeUIView(context: Context) -> WKWebView {
    let v = WKWebView(); if #available(iOS 16.4, *) { v.isInspectable = true }
    v.load(URLRequest(url: URL(string: "http://127.0.0.1:" + (ProcessInfo.processInfo.environment["PORT"] ?? "0") + "/")!)); return v
  }
  func updateUIView(_ v: WKWebView, context: Context) {}
}
@main struct HostApp: App { var body: some Scene { WindowGroup { Web() } } }
