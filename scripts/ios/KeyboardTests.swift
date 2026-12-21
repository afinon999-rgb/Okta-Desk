// TEMPORARY DIAGNOSTIC BRANCH. Run with the existing ios-keyboard workflow,
// iPhone only. No app gesture is retried and no standalone property is mocked.
import XCTest
import UIKit

final class KeyboardTests: XCTestCase {
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let service = "http://127.0.0.1:4866/__qa_home/latest"
    private var epoch: Double { Date().timeIntervalSince1970 * 1000 }

    override func setUpWithError() throws {
        continueAfterFailure = false
        guard UIDevice.current.userInterfaceIdiom == .phone else {
            throw XCTSkip("OKTA_HOME_BLOCKED: diagnostic requires the iPhone workflow input")
        }
    }

    private func reports() -> [[String: Any]] {
        var rows = [[String: Any]]()
        let semaphore = DispatchSemaphore(value: 0)
        var request = URLRequest(url: URL(string: service)!)
        request.timeoutInterval = 3
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { data, _, _ in
            defer { semaphore.signal() }
            if let data = data, let value = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
                rows = value
            }
        }.resume()
        _ = semaphore.wait(timeout: .now() + 4)
        return rows
    }

    private func report(id: String) -> [String: Any]? {
        reports().first { $0["documentId"] as? String == id }
    }

    private func waitReport(timeout: Double = 25, _ predicate: ([String: Any]) -> Bool) -> [String: Any]? {
        let until = Date().addingTimeInterval(timeout)
        repeat {
            if let found = reports().first(where: predicate) { return found }
            Thread.sleep(forTimeInterval: 0.2)
        } while Date() < until
        return nil
    }

    private func capture(_ name: String, app: XCUIApplication? = nil) {
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
        if let app = app {
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = name + "-accessibility"
            tree.lifetime = .keepAlways
            add(tree)
        }
    }

    private func blocked(_ reason: String) throws -> Never {
        print("OKTA_HOME_BLOCKED \(reason)")
        capture("standalone-unavailable", app: safari)
        throw XCTSkip("Standalone infrastructure unavailable: " + reason)
    }

    private func openRoot(port: String) throws -> [String: Any] {
        let previous = Set(reports().compactMap { $0["documentId"] as? String })
        safari.terminate()
        safari.launch()
        // Only native first-run setup, before opening the target document.
        if !safari.webViews.firstMatch.exists {
            for label in ["Continue", "Start Browsing", "Not Now", "Продолжить", "Не сейчас"] {
                let button = safari.buttons[label].firstMatch
                if button.exists && button.isHittable { button.tap() }
            }
        }
        let host = XCUIApplication()
        host.launchArguments = ["--home-port=" + port]
        host.launch()
        let open = host.buttons["open-test-page"]
        XCTAssertTrue(open.waitForExistence(timeout: 45))
        open.tap() // Native host input; this is not a touch in the web document.
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 30))
        guard let row = waitReport({ row in
            guard let id = row["documentId"] as? String else { return false }
            return !previous.contains(id) && row["port"] as? String == port &&
                row["ready"] as? Bool == true && row["visible"] as? Bool == true &&
                row["standalone"] as? Bool == false
        }) else {
            capture("safari-root-not-ready", app: safari)
            XCTFail("Fresh Safari document did not report readiness; no web input attempted")
            throw NSError(domain: "OktaDiagnostic", code: 1)
        }
        XCTAssertEqual(row["search"] as? String, "")
        XCTAssertTrue((row["route"] as? String ?? "").isEmpty || row["route"] as? String == "#overview")
        return row
    }

    private func target(_ kind: String, app: XCUIApplication) -> XCUIElement {
        let web = app.webViews.firstMatch
        if kind == "chat" {
            // The unread badge is part of the native accessible button label.
            return web.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "Чат")).firstMatch
        }
        return web.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Профиль · ")).firstMatch
    }

    private func firstTap(_ kind: String, app: XCUIApplication, row: [String: Any], mode: String) throws {
        let id = try XCTUnwrap(row["documentId"] as? String)
        let inputs = row["inputs"] as? [[String: Any]] ?? []
        XCTAssertTrue(inputs.isEmpty, "The target document already received input before its first test touch")
        XCTAssertEqual(row["gateHidden"] as? Bool, true)
        let button = target(kind, app: app)
        guard button.waitForExistence(timeout: 15), button.isHittable else {
            capture(mode + "-missing-" + kind, app: app)
            XCTFail("First-touch target unavailable; no retry or synthetic input")
            return
        }
        let rect = button.frame
        XCTAssertGreaterThanOrEqual(rect.width, 44)
        XCTAssertGreaterThanOrEqual(rect.height, 44)
        capture(mode + "-before-" + kind)
        // Exactly one native coordinate tap. Never .tap() again to obtain a pass.
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: rect.midX, dy: rect.midY)).tap()
        let outcome = waitReport(timeout: 8) { data in
            data["documentId"] as? String == id &&
                (kind == "chat" ? data["chat"] as? Bool == true : data["dialog"] as? Bool == true)
        }
        capture(mode + "-after-" + kind, app: app)
        XCTAssertNotNil(outcome, "First native tap did not open " + kind)
        // Observe late click effects without touching the application again.
        Thread.sleep(forTimeInterval: 1.2)
        let final = try XCTUnwrap(report(id: id))
        let events = final["inputs"] as? [[String: Any]] ?? []
        XCTAssertTrue(events.contains { ["touchstart", "pointerdown"].contains($0["type"] as? String ?? "") && $0["trusted"] as? Bool == true })
        let clicks = events.filter { $0["type"] as? String == "click" && $0["control"] as? String == kind }
        XCTAssertEqual(clicks.count, 1, "Missing or duplicate button click after one native gesture")
        XCTAssertEqual(kind == "chat" ? final["chat"] as? Bool : final["dialog"] as? Bool, true, "Destination disappeared after a late mouse event")
        print("OKTA_HOME_\(mode)_PASS \(kind) document=\(id) standalone=\(final["standalone"] ?? false) display=\(final["displayStandalone"] ?? false) inputs=\(events)")
    }

    private func safariControl(_ kind: String, port: String) throws {
        let row = try openRoot(port: port)
        XCTAssertEqual(row["displayStandalone"] as? Bool, false)
        try firstTap(kind, app: safari, row: row, mode: "SAFARI")
    }

    private func action(_ predicate: String) -> XCUIElement {
        safari.descendants(matching: .any).matching(NSPredicate(format: predicate)).firstMatch
    }

    private func installAndLaunch(_ kind: String, port: String) throws -> ([String: Any], XCUIApplication) {
        _ = try openRoot(port: port)
        let share = safari.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Share' OR label BEGINSWITH 'Поделиться' OR identifier == 'ShareButton'")).firstMatch
        if !share.waitForExistence(timeout: 5) || !share.isHittable {
            // iOS 26 can put Share in the native Page/More toolbar menu.
            let more = safari.toolbars.buttons.matching(NSPredicate(format:
                "label == 'More' OR label == 'Page Menu' OR label == 'More Actions' OR label == 'Меню страницы' OR label == 'Еще' OR label == 'Ещё' OR identifier == 'PageMenuButton'")).firstMatch
            if more.exists && more.isHittable { more.tap() }
        }
        guard share.waitForExistence(timeout: 5), share.isHittable else {
            try blocked("Safari Share control not exposed by this runtime")
        }
        share.tap()
        let addHome = action("label == 'Add to Home Screen' OR label == 'На экран «Домой»' OR label == 'На экран Домой'")
        // Scroll only the native Share sheet; never touch/retry an application control.
        for _ in 0..<4 {
            if addHome.exists && addHome.isHittable { break }
            safari.swipeUp()
        }
        guard addHome.exists, addHome.isHittable else {
            try blocked("Add to Home Screen unavailable in native Share sheet")
        }
        addHome.tap()
        let name = "Okta QA " + kind
        guard let title = safari.textFields.allElementsBoundByIndex.first(where: { $0.isHittable }) else {
            try blocked("Add to Home Screen name field not exposed")
        }
        title.tap()
        let length = (title.value as? String ?? "").count
        title.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: length))
        title.typeText(name)
        let add = safari.buttons.matching(NSPredicate(format: "label == 'Add' OR label == 'Добавить'")).firstMatch
        guard add.waitForExistence(timeout: 8), add.isHittable else {
            try blocked("Native Add confirmation unavailable")
        }
        add.tap()
        XCUIDevice.shared.press(.home)
        let icon = springboard.icons[name].firstMatch
        guard icon.waitForExistence(timeout: 15) else {
            try blocked("Confirmed Add but SpringBoard icon was not exposed")
        }
        let beforeLaunch = epoch
        icon.tap() // Actual SpringBoard launch, not openURL or a native WebView wrapper.
        guard let row = waitReport({ data in
            data["port"] as? String == port && (data["at"] as? Double ?? 0) >= beforeLaunch &&
                data["visible"] as? Bool == true && data["standalone"] as? Bool == true &&
                data["displayStandalone"] as? Bool == true
        }) else {
            try blocked("SpringBoard launch did not expose an actual standalone loopback document")
        }
        print("OKTA_HOME_NATIVE_STANDALONE_CONFIRMED \(kind)")
        let standaloneId = try XCTUnwrap(row["documentId"] as? String)
        guard let ready = waitReport({ data in
            data["documentId"] as? String == standaloneId && data["ready"] as? Bool == true
        }) else {
            capture("standalone-app-not-ready", app: safari)
            XCTFail("Actual standalone launched but application failed to become ready; not an installation BLOCKED")
            throw NSError(domain: "OktaDiagnostic", code: 2)
        }
        XCTAssertEqual(ready["search"] as? String, "")
        // Web apps normally use this system host. If this runtime uses a different
        // AX host, report unavailable rather than guessing screen coordinates.
        let webApp = XCUIApplication(bundleIdentifier: "com.apple.webapp")
        guard webApp.wait(for: .runningForeground, timeout: 8), webApp.webViews.firstMatch.exists else {
            try blocked("Actual standalone confirmed, but WebApp accessibility host is unavailable")
        }
        return (ready, webApp)
    }

    func testAFirstSafariChat() throws { try safariControl("chat", port: "4866") }
    func testBFirstSafariProfile() throws { try safariControl("profile", port: "4868") }
    func testCFirstStandaloneChat() throws {
        let (row, app) = try installAndLaunch("chat", port: "4866")
        try firstTap("chat", app: app, row: row, mode: "STANDALONE")
    }
    func testDFirstStandaloneProfile() throws {
        let (row, app) = try installAndLaunch("profile", port: "4868")
        try firstTap("profile", app: app, row: row, mode: "STANDALONE")
    }
}
