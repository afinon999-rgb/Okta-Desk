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
        // Preserve the screenshot before any potentially unstable AX query.
        capture("standalone-unavailable")
        logSystemMenuControls()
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

    private var nativeHosts: [(String, XCUIApplication)] {
        [("Safari", safari), ("SpringBoard", springboard),
         ("SharingViewService", XCUIApplication(bundleIdentifier: "com.apple.SharingViewService"))]
    }

    private func nativeControl(_ predicate: String, timeout: Double = 8) -> XCUIElement? {
        let until = Date().addingTimeInterval(timeout)
        repeat {
            for (_, host) in nativeHosts where host.state != .notRunning {
                let matches = host.descendants(matching: .any).matching(NSPredicate(format: predicate))
                // Share can be a menuItem or cell, not a button. Resolve only a
                // visible native item; do not assume the first AX match is usable.
                for item in matches.allElementsBoundByAccessibilityElement.prefix(20) where item.isHittable { return item }
            }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < until
        return nil
    }

    private func logSystemMenuControls() {
        let allowed = Set(["Share", "Поделиться", "More", "More Options", "More Actions", "Page Menu",
            "Ещё", "Еще", "Меню страницы", "Add to Home Screen", "На экран «Домой»", "На экран Домой",
            "Add", "Добавить", "Cancel", "Отменить", "Done", "Готово", "Copy", "Скопировать",
            "Edit Actions", "Править действия", "Open as Web App", "Открывать как веб-приложение"])
        var printed = 0
        for (name, host) in nativeHosts where host.state != .notRunning {
            // Query only known system commands, bound by accessibility identity.
            // Never enumerate a moving full tree by numeric index.
            let controls = host.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", Array(allowed)))
            for control in controls.allElementsBoundByAccessibilityElement.prefix(20) {
                guard let snapshot = try? control.snapshot() else { continue }
                let rect = snapshot.frame
                print("OKTA_HOME_NATIVE_CONTROL host=\(name) type=\(snapshot.elementType.rawValue) action=\(snapshot.label) enabled=\(snapshot.isEnabled) rect=\(Int(rect.minX)),\(Int(rect.minY)),\(Int(rect.width)),\(Int(rect.height))")
                printed += 1
                if printed >= 25 { return }
            }
        }
        if printed == 0 { print("OKTA_HOME_NATIVE_CONTROL no allowlisted system menu controls exposed") }
    }

    private func shareActionRowMore() -> XCUIElement? {
        let until = Date().addingTimeInterval(6)
        repeat {
            for (_, host) in nativeHosts where host.state != .notRunning {
                let copies = host.staticTexts.matching(NSPredicate(format: "label == 'Copy' OR label == 'Скопировать'"))
                let mores = host.staticTexts.matching(NSPredicate(format: "label == 'More' OR label == 'Ещё' OR label == 'Еще'"))
                for copy in copies.allElementsBoundByAccessibilityElement.prefix(5) {
                    guard let left = try? copy.snapshot(), copy.isHittable,
                          left.frame.midY > safari.frame.height * 0.75 else { continue }
                    for more in mores.allElementsBoundByAccessibilityElement.prefix(8) {
                        guard let right = try? more.snapshot(), more.isHittable else { continue }
                        // Attempt 2: Copy (27,818,81,14), target More (292,818,82,14).
                        // Reject the toolbar More and the other Share-row More.
                        if abs(right.frame.midY - left.frame.midY) <= 12 && right.frame.minX > left.frame.maxX + 12 {
                            print("OKTA_HOME_NATIVE_SHARE_MORE matched native More in Copy action row")
                            return more
                        }
                    }
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < until
        return nil
    }

    private func openNativeShare() throws {
        let sharePredicate = "label == 'Share' OR label == 'Share…' OR label == 'Share...' OR label == 'Поделиться' OR identifier == 'ShareButton'"
        if let share = nativeControl(sharePredicate, timeout: 2) { share.tap(); return }
        let morePredicate = "label == 'More' OR label == 'More Options' OR label == 'More Actions' OR label == 'Page Menu' OR label == 'Меню страницы' OR label == 'Еще' OR label == 'Ещё' OR identifier == 'PageMenuButton'"
        if let more = nativeControl(morePredicate, timeout: 3) {
            more.tap()
            print("OKTA_HOME_NATIVE_MENU opened via exposed More/Page control")
        } else {
            let env = ProcessInfo.processInfo.environment
            let version = ProcessInfo.processInfo.operatingSystemVersion
            let frame = safari.frame
            let exactModel = env["SIMULATOR_MODEL_IDENTIFIER"] == "iPhone18,3" || env["SIMULATOR_DEVICE_NAME"] == "iPhone 17"
            // Evidence from attempt 1: iPhone 17, iOS 26.2, 1206x2622 screenshot
            // (402x874 points), native ellipsis centre x=.855/y=.935. This never
            // targets the web page and is forbidden for any other geometry/OS.
            guard exactModel, version.majorVersion == 26, version.minorVersion == 2,
                  abs(frame.width - 402) < 1, abs(frame.height - 874) < 1 else {
                try blocked("Native More not exposed; measured iPhone 17 / iOS 26.2 fallback is inapplicable")
            }
            safari.coordinate(withNormalizedOffset: CGVector(dx: 0.855, dy: 0.935)).tap()
            print("OKTA_HOME_NATIVE_MENU opened with measured iPhone17-26.2 ellipsis coordinate")
        }
        guard let share = nativeControl(sharePredicate, timeout: 10) else {
            try blocked("Native More opened once, but Share/menuItem not exposed")
        }
        share.tap()
    }

    private func addHomeControl() -> XCUIElement? {
        let predicate = "label == 'Add to Home Screen' OR label == 'На экран «Домой»' OR label == 'На экран Домой'"
        if let item = nativeControl(predicate, timeout: 3) { return item }
        if let more = shareActionRowMore() {
            more.tap() // One native action-sheet More, not the page-menu ellipsis.
            if let item = nativeControl(predicate, timeout: 10) { return item }
        }
        // Scroll only an exposed native sheet/list, never the Safari web page.
        for _ in 0..<3 {
            var container: XCUIElement?
            for (_, host) in nativeHosts where host.state != .notRunning {
                let lists = host.sheets.allElementsBoundByAccessibilityElement + host.tables.allElementsBoundByAccessibilityElement + host.collectionViews.allElementsBoundByAccessibilityElement
                container = lists.first { $0.isHittable && $0.frame.height > 200 }
                if container != nil { break }
            }
            guard let list = container else { return nil }
            list.swipeUp()
            if let item = nativeControl(predicate, timeout: 3) { return item }
        }
        return nil
    }

    private func installAndLaunch(_ kind: String, port: String) throws -> ([String: Any], XCUIApplication) {
        _ = try openRoot(port: port)
        try openNativeShare()
        guard let addHome = addHomeControl() else {
            try blocked("Native Share sheet lacks Add to Home Screen or exposes no scrollable native list")
        }
        addHome.tap()
        let name = "Okta QA " + kind
        // Wait for the next native dialog instead of querying its fields in the
        // animation frame of the previous sheet. Never type in Safari's URL bar.
        let deadline = Date().addingTimeInterval(10)
        var title: XCUIElement?
        repeat {
            for (_, host) in nativeHosts where host.state != .notRunning {
                title = host.textFields.allElementsBoundByAccessibilityElement.first {
                    $0.isHittable && ($0.value as? String ?? "").contains("Okta")
                }
                if title != nil { break }
            }
            if title != nil { break }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < deadline
        guard let title = title else { try blocked("Native A2HS title field not exposed after waiting") }
        // Place the native field caret at its trailing edge (or its clear
        // affordance), so deletion cannot leave a suffix after a middle tap.
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        let length = (title.value as? String ?? "").count
        title.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: length))
        title.typeText(name)
        let renamed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in title.value as? String == name }, object: nil)
        guard XCTWaiter.wait(for: [renamed], timeout: 4) == .completed else {
            try blocked("Native A2HS name could not be set exactly; refusing an ambiguous Home icon")
        }
        guard let add = nativeControl("label == 'Add' OR label == 'Добавить'", timeout: 8) else {
            try blocked("Native Add confirmation unavailable")
        }
        add.tap()
        // Observe native dismissal before pressing Home; never add a second time.
        let closed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !title.exists || !title.isHittable }, object: nil)
        guard XCTWaiter.wait(for: [closed], timeout: 10) == .completed else {
            try blocked("Native Add confirmation did not dismiss")
        }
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
        // Try the usual WebApp host first. Other runtime-specific hosts must be
        // observed in the simulator's actual launch labels, never guessed input.
        var candidates = ["com.apple.webapp"]
        let semaphore = DispatchSemaphore(value: 0)
        var observed = [String]()
        var request = URLRequest(url: URL(string: "http://127.0.0.1:4866/__qa_home/native-hosts")!)
        request.timeoutInterval = 12
        URLSession.shared.dataTask(with: request) { data, _, _ in
            defer { semaphore.signal() }
            if let data = data, let value = try? JSONSerialization.jsonObject(with: data) as? [String] { observed = value }
        }.resume()
        _ = semaphore.wait(timeout: .now() + 13)
        for identifier in observed where !candidates.contains(identifier) { candidates.append(identifier) }
        let hostDeadline = Date().addingTimeInterval(10)
        repeat {
            for identifier in candidates {
                let app = XCUIApplication(bundleIdentifier: identifier)
                if app.state == .runningForeground && app.webViews.firstMatch.exists && target(kind, app: app).exists {
                    print("OKTA_HOME_NATIVE_FOREGROUND_HOST found AX web host after actual standalone launch")
                    return (ready, app)
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        } while Date() < hostDeadline
        try blocked("Actual standalone confirmed, but no observed foreground AX web host exposes the target")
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
