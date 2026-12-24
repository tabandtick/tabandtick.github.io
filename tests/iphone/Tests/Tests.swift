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

  func point(_ answer: String) -> CGPoint {
    let xy = answer.split(separator: " ").compactMap { Double($0) }
    return xy.count == 2 ? CGPoint(x: xy[0], y: xy[1]) : .zero
  }

  // The middle of a list's tab, or of something else on the page (spots, in run.mjs)
  func tab(_ list: String) -> CGPoint { point(ask("tab?\(list)")) }
  func spot(_ name: String) -> XCUICoordinate {
    let p = point(ask("spot?\(name)"))
    return at(p.x, p.y)
  }

  // The same once the tabs have stopped moving
  func still(_ list: String) -> CGPoint {
    var was = tab(list)
    for _ in 0..<20 {
      usleep(300_000)
      let now = tab(list)
      if now == was { break }
      was = now
    }
    return was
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
    // A slow simulator can take a while to draw the page, and no touch gets through until then.
    // Touches below the tasks, where there's nothing
    for _ in 0..<60 where ask("touched") != "yes" {
      app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)).tap()
      sleep(1)
    }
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

    for _ in 0..<3 where still("L3").x < 30 { at(60, from.y).press(forDuration: 0.02, thenDragTo: at(360, from.y), withVelocity: .fast, thenHoldForDuration: 0) }
    from = still("L3")
    at(from.x, from.y).tap()
    step("tapped")

    at(from.x, from.y).press(forDuration: 0.9, thenDragTo: at(app.webViews.firstMatch.frame.width - 8, from.y), withVelocity: .slow, thenHoldForDuration: 4)
    step("held-at-the-edge")

    // A task, on a page of its own
    spot("task").tap()
    step("task-opened")
    spot("tomorrow").tap()
    step("task-date")
    spot("add").tap()
    sleep(1)
    app.typeText("Milk\nEggs\n")
    step("task-subtasks")
    spot("arrow").tap()
    step("task-closed")
    spot("task").tap()
    sleep(1)
    spot("title").tap()
    sleep(1)
    app.typeText("!")
    step("task-title")
    spot("arrow").tap()
    sleep(1)
    spot("task").press(forDuration: 0.9)
    step("task-held")
    spot("done").tap()
    sleep(1)

    // New ones, in the panel over the keyboard
    spot("plus").tap()
    sleep(2)
    app.typeText("Tea\nJam")
    step("new-task")
    spot("save").tap()
    step("new-saved")

    // DIAGNOSTIC (temporary): more tries, and one with a pause after Enter
    for i in 2...3 {
      spot("plus").tap()
      sleep(2)
      app.typeText("Tea\nJam")
      step("new-task-\(i)")
      spot("save").tap()
      step("new-saved-\(i)")
    }
    spot("plus").tap()
    sleep(2)
    app.typeText("Tea\n")
    app.typeText("Jam")
    step("new-task-4")
    spot("save").tap()
    step("new-saved-4")
  }
}
