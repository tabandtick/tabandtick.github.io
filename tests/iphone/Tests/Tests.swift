import XCTest

// Real fingers on the real page, in an iPhone simulator: see run.mjs, which serves the page,
// says where things are on it, and checks what came of each step.
final class Taps: XCTestCase {
  let env = ProcessInfo.processInfo.environment
  let app = XCUIApplication()

  func ask(_ path: String) -> String {
    let done = expectation(description: path)
    var answer = ""
    URLSession.shared.dataTask(with: URL(string: "http://127.0.0.1:\(env["PORT"]!)/test/\(path)")!) { data, _, _ in
      answer = String(data: data ?? Data(), encoding: .utf8) ?? ""
      done.fulfill()
    }.resume()
    wait(for: [done], timeout: 20)
    return answer
  }

  // The middle of a list's tab
  func tab(_ list: String) -> CGPoint {
    let xy = ask("tab?\(list)").split(separator: " ").compactMap { Double($0) }
    return xy.count == 2 ? CGPoint(x: xy[0], y: xy[1]) : .zero
  }

  func at(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
    app.webViews.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
  }

  func step(_ name: String) {
    sleep(2)
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(env["OUT"]!)/\(name).png"))
    _ = ask("step?\(name)")
  }

  func testTabs() {
    app.launchEnvironment["PORT"] = env["PORT"]!
    app.launch()
    for _ in 0..<60 where tab("L1") == .zero { sleep(1) }
    step("start")

    var from = tab("L1"), to = tab("L3")
    at(from.x, from.y).press(forDuration: 0.9, thenDragTo: at(to.x + 10, to.y), withVelocity: .slow, thenHoldForDuration: 0.5)
    step("dragged-to-the-end")

    from = tab("L3"); to = tab("L2")
    at(from.x, from.y).press(forDuration: 0.9, thenDragTo: at(to.x - 10, to.y), withVelocity: .slow, thenHoldForDuration: 0.5)
    step("dragged-to-the-start")

    from = tab("L2")
    at(from.x, from.y).press(forDuration: 1.2)
    step("held-only")

    from = tab("L4")
    at(from.x, from.y).press(forDuration: 0.02, thenDragTo: at(60, from.y), withVelocity: .fast, thenHoldForDuration: 0)
    step("swiped-along")

    for _ in 0..<2 { at(60, from.y).press(forDuration: 0.02, thenDragTo: at(360, from.y), withVelocity: .fast, thenHoldForDuration: 0); sleep(1) }
    from = tab("L3")
    at(from.x, from.y).tap()
    step("tapped")

    at(from.x, from.y).press(forDuration: 0.9, thenDragTo: at(app.webViews.firstMatch.frame.width - 8, from.y), withVelocity: .slow, thenHoldForDuration: 4)
    step("held-at-the-edge")
  }
}
