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
    v.load(URLRequest(url: URL(string: "http://127.0.0.1:" + (env["PORT"] ?? "0") + "/" + (env["PAGE"] ?? ""))!))
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { tell(v, env["PORT"] ?? "0") }
    return v
  }
  func updateUIView(_ v: WKWebView, context: Context) {}
}
// What the app sees of the phone, for run.mjs to print: its screen, the room iOS keeps for
// its clock, camera and home bar (which the page gets as env(safe-area-inset-*)), and its status bar
func tell(_ v: WKWebView, _ port: String) {
  guard let scene = v.window?.windowScene else { return }
  let screen = scene.screen, i = v.safeAreaInsets, bar = scene.statusBarManager?.statusBarFrame ?? .zero
  let n = { (x: CGFloat) in String(format: "%g", Double(x)) }
  let text = "a screen of \(n(screen.bounds.width)) × \(n(screen.bounds.height))pt at \(n(screen.scale))x; the room iOS keeps: top \(n(i.top)), right \(n(i.right)), bottom \(n(i.bottom)), left \(n(i.left)); "
    + "its status bar at x \(n(bar.minX)), y \(n(bar.minY)), \(n(bar.width)) × \(n(bar.height))pt, \(scene.statusBarManager?.isStatusBarHidden == true ? "hidden" : "shown")"
  var ask = URLRequest(url: URL(string: "http://127.0.0.1:" + port + "/test/native")!)
  ask.httpMethod = "POST"
  ask.httpBody = text.data(using: .utf8)
  URLSession.shared.dataTask(with: ask).resume()
}
@main struct HostApp: App { var body: some Scene { WindowGroup { Web().ignoresSafeArea() } } }
