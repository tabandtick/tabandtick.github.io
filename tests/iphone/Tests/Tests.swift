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

  // Tells run.mjs what was seen outside the page, such as the phone's own list for a <select>
  func saw(_ what: String, _ value: String) {
    _ = ask("saw?\(what)=\(value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")")
  }

  // Where the phone's clock is: its status bar, which SpringBoard draws, for run.mjs to print.
  // Only looking, so nothing here can fail the test.
  func tellWhereTheClockIs() {
    XCTExpectFailure("only looking", options: .nonStrict()) {
      let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
      var found: [String] = []
      for bar in board.statusBars.allElementsBoundByIndex.prefix(2) where bar.exists { found.append("status bar \(bar.frame)") }
      let times = board.descendants(matching: .any).matching(NSPredicate(format: "label MATCHES %@", "^[0-9]{1,2}:[0-9]{2}.*"))
      for time in times.allElementsBoundByIndex.prefix(2) where time.exists { found.append("“\(time.label)” \(time.frame)") }
      saw("statusBar", found.isEmpty ? "none found" : found.joined(separator: "; "))
    }
  }

  // Everything on the screen called Viewer: the page shows none until the picker is open
  func viewers() -> [XCUIElement] { named("Viewer") }

  // Everything on the screen with this name that a finger can reach
  func named(_ label: String) -> [XCUIElement] {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.filter { $0.exists && $0.isHittable }
  }

  func testTabs() {
    _ = ask("reset")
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
    tellWhereTheClockIs()

    // Onto the next tab's right half: one further along would be by the end of the tabs, with
    // Today's before them, where held they scroll (as held-at-the-edge does)
    var from = tab("L1"), to = tab("L2")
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
    spot("pageMore").tap() // its menu, and then closed again
    step("task-menu")
    spot("pageMore").tap()
    sleep(1)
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

    // Under the list's last task, a swipe still goes to another list
    let under = spot("under")
    under.press(forDuration: 0.02, thenDragTo: under.withOffset(CGVector(dx: 220, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
    step("swiped-under")
  }

  // The task menu, search and the share dialog on a phone (PR #140), on My Tasks with 14
  // tasks (run.mjs, ?fixes). After testTabs, as they go by name.
  func testTheMenuSearchAndShare() {
    _ = ask("reset")
    app.launchEnvironment["PORT"] = env["PORT"]!
    app.launchEnvironment["PAGE"] = "?fixes"
    app.launch()
    for _ in 0..<60 where tab("L1") == .zero { sleep(1) }
    for _ in 0..<60 where ask("touched") != "yes" { // on the name at the top, where a touch does nothing
      spot("heading").tap()
      sleep(1)
    }
    step("fixes-start")

    // A task's menu, opened low on the screen, in the middle, and high up: each time all of it
    // is on the screen, below the clock, and what's in it can be tapped
    spot("low").tap()
    step("menu-low")
    spot("menuTop").tap()
    step("menu-low-moved")
    spot("mid").tap()
    step("menu-mid")
    let box = spot("menuBox")
    box.press(forDuration: 0.05, thenDragTo: box.withOffset(CGVector(dx: 0, dy: -250)), withVelocity: .default, thenHoldForDuration: 0.3)
    step("menu-mid-scrolled")
    spot("menuDown").tap()
    step("menu-mid-moved")
    spot("high").tap()
    step("menu-high")
    spot("menuDown").tap()
    step("menu-high-moved")

    // Search: left with words in it, the box stays open with them and a cross, which clears it
    spot("search").tap()
    sleep(1)
    app.typeText("tw")
    step("search-typed")
    let mine = tab("L1")
    at(mine.x, mine.y).tap() // its tab: somewhere else to tap
    step("search-left")
    spot("clear").tap()
    step("search-cleared")

    // The share dialog, for Shopping: the email box on a line of its own, and Editor or Viewer under it
    let shopping = tab("L2")
    at(shopping.x, shopping.y).tap()
    sleep(2)
    spot("listMore").tap()
    sleep(1)
    spot("shareItem").tap()
    sleep(2)
    spot("email").tap()
    sleep(1)
    app.typeText("sam.morgan@example.com")
    step("share-typed")
    saw("viewersBefore", String(viewers().count))
    spot("role").tap()
    sleep(2)
    step("share-picker")
    let wheel = app.pickerWheels.firstMatch
    if wheel.exists {
      saw("picker", "wheel")
      wheel.adjust(toPickerWheelValue: "Viewer")
      if app.buttons["Done"].exists { app.buttons["Done"].tap() }
    } else if let viewer = viewers().last {
      saw("picker", "menu")
      viewer.tap()
    } else {
      saw("picker", "none")
    }
    step("share-chose")
  }

  // Today on a phone: its tab, a task tapped there, and Do today in the menu on the task's
  // page. With ?today, a task in each of three lists has a date (run.mjs). After the others,
  // as they go by name.
  func testToday() {
    _ = ask("reset")
    app.launchEnvironment["PORT"] = env["PORT"]!
    app.launchEnvironment["PAGE"] = "?today"
    app.launch()
    for _ in 0..<60 where tab("L1") == .zero { sleep(1) }
    for _ in 0..<60 where ask("touched") != "yes" { // on the name at the top, where a touch does nothing
      spot("heading").tap()
      sleep(1)
    }
    step("today-start")
    spot("todayTab").tap()
    step("today-tab")
    spot("todayTask").tap()
    step("today-task")
    spot("pageMore").tap()
    sleep(1)
    spot("doToday").tap()
    step("today-done")
    spot("arrow").tap()
    step("today-back")
    let mine = tab("L1")
    at(mine.x, mine.y).tap()
    step("today-left")
  }

  // A list you can only view, and making someone else the owner of a list you share, with
  // their photo in the share dialog (run.mjs, ?sharing). After testTheMenuSearchAndShare, by name.
  func testViewOnlyAndMakeOwner() {
    _ = ask("reset")
    app.launchEnvironment["PORT"] = env["PORT"]!
    app.launchEnvironment["PAGE"] = "?sharing"
    app.launch()
    for _ in 0..<60 where tab("L1") == .zero { sleep(1) }
    for _ in 0..<60 where ask("touched") != "yes" { // below the tasks, where there's nothing
      app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)).tap()
      sleep(1)
    }
    step("sharing-start")

    // Work, which is Jo's: you can read it, and swipe on, but change nothing
    open("L3")
    step("viewer-open")
    spot("circle").tap()
    step("viewer-circle")
    if ask("spot?arrow") != "" { spot("arrow").tap(); sleep(1) } // if the tap opened its page
    spot("task").tap()
    step("viewer-page")
    spot("title").tap()
    step("viewer-title")
    spot("arrow").tap()
    step("viewer-closed")
    spot("listMore").tap()
    step("viewer-menu")
    spot("listMore").tap() // closed again
    sleep(1)
    let row = spot("task")
    row.press(forDuration: 0.02, thenDragTo: row.withOffset(CGVector(dx: 220, dy: 0)), withVelocity: .fast, thenHoldForDuration: 0)
    step("viewer-swiped")

    // Shopping, which you share: who's in it, with photos, and Make owner, asked first
    open("L2")
    sleep(2)
    spot("listMore").tap()
    sleep(1)
    spot("shareItem").tap()
    sleep(3) // and Jo's photo loaded
    step("share-open")
    spot("samPick").tap() // Sam hasn't opened it yet: no Make owner
    sleep(2)
    step("owner-sam-picker")
    let wheel = app.pickerWheels.firstMatch
    if wheel.exists {
      saw("ownerPicker", "wheel")
      if app.buttons["Done"].exists { app.buttons["Done"].tap() }
    } else {
      saw("ownerPicker", "menu")
      saw("samOffers", String(named("Make owner").count))
      spot("shareTitle").tap() // somewhere else: the list goes, with nothing chosen
    }
    sleep(1)
    spot("joPick").tap()
    sleep(2)
    step("owner-picker")
    if !wheel.exists { saw("joOffers", String(named("Make owner").count)) }
    choose("Make owner")
    sleep(2)
    step("owner-asked")
    spot("dialogCancel").tap()
    sleep(2) // long enough for a menu to open again by itself, as Jo's did
    step("owner-cancelled")
    saw("menuAfterCancel", menuOpen() ? "open" : "closed")
    if menuOpen() { // so as to go on: put it away, with nothing chosen
      if wheel.exists { if app.buttons["Done"].exists { app.buttons["Done"].tap() } } else { spot("shareTitle").tap() }
      sleep(1)
    }
    spot("joPick").tap()
    sleep(2)
    choose("Make owner")
    sleep(2)
    spot("dialogOk").tap()
    step("owner-made")
    saw("menuAfterMade", menuOpen() ? "open" : "closed")
  }

  // Whether the phone's own list for someone in the share dialog is open
  func menuOpen() -> Bool { app.pickerWheels.firstMatch.exists || !named("Remove access").isEmpty }

  // Taps a list's tab, with a quick swipe along the tabs first if it's out of sight (with
  // Assigned to me there too, the tabs are wider than the screen)
  func open(_ list: String) {
    let width = app.webViews.firstMatch.frame.width
    for _ in 0..<3 {
      let t = still(list)
      if t.x > 20 && t.x < width - 20 { break }
      let from: CGFloat = t.x >= width - 20 ? width - 60 : 60
      at(from, t.y).press(forDuration: 0.02, thenDragTo: at(from < width / 2 ? from + 200 : from - 200, t.y), withVelocity: .fast, thenHoldForDuration: 0)
    }
    let t = still(list)
    at(t.x, t.y).tap()
  }

  // Picks this in the phone's own list for a <select> that's open: a wheel or a menu
  func choose(_ label: String) {
    let wheel = app.pickerWheels.firstMatch
    if wheel.exists {
      wheel.adjust(toPickerWheelValue: label)
      if app.buttons["Done"].exists { app.buttons["Done"].tap() }
    } else if let item = named(label).last {
      item.tap()
    }
  }
}
