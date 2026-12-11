import XCTest

final class LookTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "com.tabandtick.app")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  override func setUp() { continueAfterFailure = false }

  func shot(_ name: String) {
    let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    a.name = name; a.lifetime = .keepAlways; add(a)
  }
  func says(_ text: String, _ seconds: TimeInterval = 60) {
    let found = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: seconds)
    shot(text.replacingOccurrences(of: "/", with: "_"))
    if !found { print("TREE " + app.debugDescription) }
    XCTAssertTrue(found, text)
  }
  func follow(_ link: String) {
    XCUIDevice.shared.system.open(URL(string: link)!)
    let open = springboard.buttons["Open"]
    if open.waitForExistence(timeout: 5) { open.tap() }
  }

  func test1ClosedThenLink() { app.terminate(); sleep(2); follow("tabandtick://open?list=cold&add=1"); says("open cold true") }

  func test2BehindThenLink() {
    app.launch(); says("page ready")
    XCUIDevice.shared.press(.home); sleep(3)
    follow("tabandtick://open?list=warm"); says("open warm false")
  }

  func test3SignIn() {
    app.launch(); says("page ready")
    app.webViews.buttons["Sign in"].tap()
    let go = springboard.buttons["Continue"]
    let asked = go.waitForExistence(timeout: 30); shot("sign-in prompt")
    if asked { go.tap() }
    says("answer 1 tabandtick://signed-in?code=ok")
  }

  func test4SignInCancelled() {
    app.launch(); says("page ready")
    app.webViews.buttons["Sign in"].tap()
    let no = springboard.buttons["Cancel"]
    XCTAssertTrue(no.waitForExistence(timeout: 30)); no.tap()
    says("answer 1 null")
  }

  func share(closed: Bool) {
    if closed { app.terminate() } else { app.launch(); says("page ready") }
    let host = XCUIApplication(); host.launch()
    host.buttons["Share it"].firstMatch.tap(); sleep(6); shot("share sheet")
    let ours = host.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Tab & Tick")).firstMatch
    if !ours.waitForExistence(timeout: 10) { print("TREE " + host.debugDescription); XCTFail("not in the share sheet") }
    ours.tap(); sleep(5); shot("after share")
    says("share https://example.com/shared")
  }
  func test5ShareWithAppClosed() { share(closed: true) }
  func test6ShareWithAppBehind() { share(closed: false) }
}
