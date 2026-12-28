import XCTest
import UIKit

final class KeyboardTests: XCTestCase {
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    var web: XCUIElement { safari.webViews.firstMatch }
    var keyboard: XCUIElement { safari.keyboards.firstMatch }
    var mainLandmark: XCUIElement { web.otherElements.matching(NSPredicate(format: "label == %@", "main")).firstMatch }
    private var registrationForm: XCUIElement {
        safari.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "QA registration viewport")).firstMatch
    }

    private func openFixture(_ argument: String? = nil) {
        let launcher = XCUIApplication()
        if let argument = argument { launcher.launchArguments.append(argument) }
        launcher.launch()
        let open = launcher.buttons["open-test-page"]
        // A newly booted simulator can be slow to supply its first accessibility
        // snapshot. Use the actual button in the host window once it is ready.
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let button = try? open.snapshot() else { return false }
            return button.isEnabled && !button.frame.isEmpty
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 90), .completed, "Missing Safari launcher button")
        open.tap()
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 60), safari.debugDescription)
    }

    // WebKit can expose a labelled HTML paragraph as Other in the native tree.
    private func webLabel(_ match: String, _ value: String) -> XCUIElement {
        web.descendants(matching: .any).matching(NSPredicate(format: match, value)).firstMatch
    }

    private func registrationFrame() -> CGRect {
        // Safari can replace its WebView accessibility node while the page settles.
        // Take the bounds from one snapshot of the named registration landmark.
        let landmark = registrationForm
        var bounds = CGRect.zero
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard let snapshot = try? landmark.snapshot(), !snapshot.frame.isEmpty else { return false }
            bounds = snapshot.frame
            return true
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed, "Missing native registration bounds")
        return bounds
    }

    private var usableFrame: CGRect {
        // Safari counts its address bar and input accessories in web.frame on iPhone.
        // Its accessibility frame for the <main> landmark is where a swipe can reach the page.
        let panel = registrationFrame().intersection(web.frame)
        let bottom = keyboard.exists ? min(panel.maxY, keyboard.frame.minY) : panel.maxY
        return CGRect(x: panel.minX, y: panel.minY, width: panel.width, height: max(0, bottom-panel.minY))
    }

    private func swipeBackFromEdge() {
        let screen = safari.frame
        let start = point(x: screen.minX + 1, y: web.frame.midY)
        let end = point(x: screen.midX + screen.width * 0.25, y: web.frame.midY)
        start.press(forDuration: 0.05, thenDragTo: end)
    }

    private func paintedTapPoint() -> CGPoint? {
        let screen = safari.frame
        guard let image = XCUIScreen.main.screenshot().image.cgImage,
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        // Work in logical screen points regardless of the simulator's display or web zoom.
        let width = Int(screen.width), height = Int(screen.height)
        guard width > 0 && height > 0 else { return nil }
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let rendered = pixels.withUnsafeMutableBytes { memory -> Bool in
            let format = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
            guard let context = CGContext(data: memory.baseAddress, width: width, height: height,
                bitsPerComponent: 8, bytesPerRow: width * 4, space: colorSpace, bitmapInfo: format) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
            return true
        }
        guard rendered else { return nil }
        // Locate adjacent pink and green runs on the same scanline. Other pink
        // text or avatars elsewhere on the chat screen do not change the result.
        func pink(_ i: Int) -> Bool {
            pixels[i] >= 232 && pixels[i+1] <= 40 && (178...230).contains(Int(pixels[i+2]))
        }
        func green(_ i: Int) -> Bool {
            pixels[i] <= 48 && pixels[i+1] >= 206 && (155...206).contains(Int(pixels[i+2]))
        }
        var seams = [CGPoint]()
        for y in 0..<height {
            var x = 0
            while x < width {
                if !pink((y*width+x)*4) { x += 1; continue }
                let start = x
                while x < width && pink((y*width+x)*4) { x += 1 }
                let seam = x
                guard (2...40).contains(seam-start) else { continue }
                var next = x
                while next < min(width,seam+3) && !green((y*width+next)*4) { next += 1 }
                let beginGreen = next
                while next < width && green((y*width+next)*4) { next += 1 }
                if (2...40).contains(next-beginGreen) && abs(next-beginGreen-(seam-start)) <= 3 {
                    seams.append(CGPoint(x: CGFloat(seam), y: CGFloat(y)))
                }
            }
        }
        guard let first = seams.first, let last = seams.last, seams.count >= 2,
              last.y-first.y < 42, seams.allSatisfy({ abs($0.x-first.x) < 3 }) else { return nil }
        return CGPoint(x: screen.minX + first.x, y: screen.minY + (first.y+last.y+1)/2)
    }

    private func tapAfterLayoutSettles(_ element: XCUIElement) {
        let diagnostic = webLabel("label BEGINSWITH %@", "QA target ")
        var previous: CGPoint?
        let stable = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard element.exists, diagnostic.exists, diagnostic.label.hasPrefix("QA target visible "),
                  let current = self.paintedTapPoint() else { previous = nil; return false }
            defer { previous = current }
            guard let last = previous else { return false }
            return abs(last.x-current.x) < 2 && abs(last.y-current.y) < 2
        }, object: nil)
        guard XCTWaiter.wait(for: [stable], timeout: 45) == .completed, let target = previous else {
            let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            capture.name = "missing-native-tap"
            capture.lifetime = .keepAlways
            add(capture)
            return XCTFail("Missing stable painted target. DOM \(diagnostic.exists ? diagnostic.label : "no marker"), AX \(element.debugDescription)")
        }
        print("OKTA_PAINTED_TAP \(target)")
        point(x: target.x, y: target.y).tap()
    }

    private func openByNativeTap(_ element: XCUIElement, from source: XCUIElement, expecting destination: XCUIElement) {
        let input = webLabel("label BEGINSWITH %@", "QA input ")
        XCTAssertTrue(input.waitForExistence(timeout: 20), safari.debugDescription)
        let initial = input.label
        XCTAssertTrue(initial.hasSuffix(" idle"), initial)
        tapAfterLayoutSettles(element)
        // Safari may use the first tap only to activate a newly opened tab. Repeat
        // solely if the original document is still in place and received no input.
        if !destination.waitForExistence(timeout: 4) && source.exists && input.exists && input.label == initial {
            print("OKTA_NATIVE_TAP page received no input: \(initial)")
            tapAfterLayoutSettles(element)
        }
        XCTAssertTrue(destination.waitForExistence(timeout: 20), safari.debugDescription)
        if input.exists { print("OKTA_NATIVE_TAP \(input.label)") }
    }

    private func waitForNativeHold(after start: Int64) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:4865/__longpress_ready?after=\(start)")!)
        request.timeoutInterval = 25
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let received = expectation(description: "Safari delivered the complete native long press")
        let observation = URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
            received.fulfill()
        }
        observation.resume()
        wait(for: [received], timeout: 30)
    }

    func testSystemLongPressDoesNotOpenSelectionCallout() throws {
        continueAfterFailure = false
        openFixture()
        let heading = webLabel("label == %@", "Регистрация сотрудника")
        XCTAssertTrue(heading.waitForExistence(timeout: 60), safari.debugDescription)
        XCTAssertTrue(registrationForm.waitForExistence(timeout: 20), "Registration landmark did not appear")
        reveal(heading)
        XCTAssertTrue(heading.isHittable, heading.debugDescription)
        let started = Int64(Date().timeIntervalSince1970 * 1000)
        heading.press(forDuration: 1.2)
        waitForNativeHold(after: started)
        // The simulator may use either locale. A callout is outside the page's DOM,
        // so inspect Safari's native accessibility tree after the trusted hold.
        for label in ["Copy", "Look Up", "Search Web", "Select", "Select All", "Share...",
                      "Копировать", "Найти", "Поиск в интернете", "Выбрать", "Выбрать все", "Поделиться"] {
            let item = safari.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
            if item.exists && item.isHittable {
                let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                capture.name = "unexpected-long-press-callout"
                capture.lifetime = .keepAlways
                add(capture)
                XCTFail("Native long press opened the selection/search action: \(label)")
            }
        }
        print("OKTA_SAFARI_LONGPRESS: trusted hold completed without a selection/search callout")
    }

    func testSystemSwipeControlAfterTappingChatLink() throws {
        continueAfterFailure = false
        let input = webLabel("label BEGINSWITH %@", "QA input ")
        // A normal app launch begins in a foreground Safari window. An iPad
        // simulator can retain a blank compositor surface when the helper reopens
        // the same background tab used by the earlier swipe scenario. The DOM
        // and accessibility tree alone cannot distinguish that from a painted page.
        if safari.state != .notRunning { safari.terminate() }
        // Let Safari finish restoring its window before the host opens the control link.
        safari.activate()
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 30))
        openFixture("--chat-navigation-control")
        let list = webLabel("label BEGINSWITH %@", "Личные переписки")
        let row = list.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@",
                                                                        "Мария Тестовая", "Проверка возврата из уведомления")).firstMatch
        let thread = webLabel("label BEGINSWITH %@", "QA route #topics/dm")
        let folder = webLabel("label == %@", "QA route #topics?view=direct")
        let loaded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard input.exists && folder.exists else { return false }
            let label = input.label
            return label.hasSuffix(" idle")
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 60), .completed, safari.debugDescription)
        openByNativeTap(row, from: folder, expecting: thread)
        swipeBackFromEdge()
        XCTAssertTrue(folder.waitForExistence(timeout: 12),
                      safari.debugDescription)
    }

    func testSectionTabsSwipeBothDirections() throws {
        continueAfterFailure = false
        // This scenario starts inside Safari. The cold notification tests exercise cross-app launching separately.
        let address = "http://127.0.0.1:4866/chat-list-control?launch=" + UUID().uuidString
        safari.open(try XCTUnwrap(URL(string: address)))
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 60), safari.debugDescription)
        let folder = webLabel("label == %@", "QA route #topics?view=direct")
        let common = webLabel("label == %@", "QA route #topics")
        let tabs = webLabel("label BEGINSWITH %@", "Виды переписок")
        // On a cold simulator the real page can still be loading after Safari
        // comes to the foreground. Start the gesture only on the requested route.
        XCTAssertTrue(folder.waitForExistence(timeout: 90), safari.debugDescription)
        func swipe(towardRight: Bool) {
            // Safari exposes aria-pressed buttons as switches in its native accessibility tree.
            XCTAssertTrue(tabs.waitForExistence(timeout: 25), safari.debugDescription)
            let direct = tabs.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Личные")).firstMatch
            XCTAssertTrue(direct.waitForExistence(timeout: 15), safari.debugDescription)
            // The chat notification offer can move the strip after it first appears.
            var bounds = CGRect.null
            var since: TimeInterval = 0
            let stable = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                let current = self.web.frame.intersection(tabs.frame).intersection(self.safari.frame)
                let now = ProcessInfo.processInfo.systemUptime
                if current != bounds { bounds = current; since = now }
                return bounds.width > 145 && bounds.height > 20 && direct.isHittable && now - since >= 1.2
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [stable], timeout: 25), .completed, safari.debugDescription)
            if towardRight {
                // The compact heading is accessibility-only and overlaps the
                // notification prompt. Swipe in the empty list below the fixture row.
                let list = webLabel("label BEGINSWITH %@", "Личные переписки")
                let row = list.descendants(matching: .any).matching(NSPredicate(
                    format: "label CONTAINS %@", "Мария Тестовая")).firstMatch
                XCTAssertTrue(row.waitForExistence(timeout: 15), safari.debugDescription)
                let panel = list.frame.intersection(self.web.frame).intersection(self.safari.frame)
                let top = max(row.frame.maxY, panel.minY)
                XCTAssertGreaterThan(panel.maxY - top, 36, safari.debugDescription)
                let x = panel.minX + 50
                let y = top + min(60, (panel.maxY - top) / 2)
                point(x: x, y: y).press(forDuration: 0.05, thenDragTo: point(x: x + 110, y: y))
                return
            }
            let distance = min(85, bounds.width * 0.28)
            let left = point(x: bounds.midX - distance, y: bounds.midY)
            let right = point(x: bounds.midX + distance, y: bounds.midY)
            right.press(forDuration: 0.05, thenDragTo: left)
        }
        swipe(towardRight: true)
        XCTAssertTrue(common.waitForExistence(timeout: 12), safari.debugDescription)
        swipe(towardRight: false)
        XCTAssertTrue(folder.waitForExistence(timeout: 12), safari.debugDescription)
        let list = webLabel("label BEGINSWITH %@", "Личные переписки")
        let topic = list.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@",
                                                                        "Мария Тестовая", "Проверка возврата из уведомления")).firstMatch
        XCTAssertTrue(topic.waitForExistence(timeout: 15), safari.debugDescription)
        var topicFrame = CGRect.null
        var topicStableSince: TimeInterval = 0
        let topicReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard topic.exists && topic.isHittable && folder.exists else { return false }
            let current = topic.frame
            let now = ProcessInfo.processInfo.systemUptime
            if current != topicFrame { topicFrame = current; topicStableSince = now }
            return !current.isEmpty && now - topicStableSince >= 0.35
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [topicReady], timeout: 12), .completed, safari.debugDescription)
        point(x: topic.frame.midX, y: topic.frame.midY).press(forDuration: 0.65)
        let mute = webLabel("label == %@", "Без звука")
        let pin = webLabel("label == %@", "Закрепить у меня")
        XCTAssertTrue(mute.waitForExistence(timeout: 12), safari.debugDescription)
        XCTAssertTrue(pin.waitForExistence(timeout: 12), safari.debugDescription)
        let releasedAt = ProcessInfo.processInfo.systemUptime
        let stable = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            return ProcessInfo.processInfo.systemUptime - releasedAt >= 0.35 && mute.exists && mute.isHittable && pin.exists && pin.isHittable
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [stable], timeout: 5), .completed, safari.debugDescription)
        let close = webLabel("label == %@", "Закрыть")
        XCTAssertTrue(close.isHittable, safari.debugDescription)
        close.tap()
        XCTAssertTrue(folder.waitForExistence(timeout: 12), safari.debugDescription)
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !mute.exists }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 12), .completed, safari.debugDescription)
    }

    func testSystemSwipeFromColdChatNotification() throws {
        continueAfterFailure = false
        openFixture("--chat-notification")
        let thread = safari.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@",
                                                                         "QA route #topics/dm", "message=")).firstMatch
        XCTAssertTrue(thread.waitForExistence(timeout: 60), safari.debugDescription)
        XCTAssertTrue(webLabel("label == %@", "Проверка возврата из уведомления").waitForExistence(timeout: 15),
                      safari.debugDescription)
        swipeBackFromEdge()
        XCTAssertTrue(webLabel("label == %@", "QA route #topics?view=direct").waitForExistence(timeout: 12),
                      safari.debugDescription)
        let list = webLabel("label BEGINSWITH %@", "Личные переписки")
        let row = list.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Мария Тестовая")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 12), safari.debugDescription)
    }

    func testPrivateVideoNotePlaysAndComposerOpens() throws {
        continueAfterFailure = false
        openFixture("--video-note")
        let play = web.buttons["Воспроизвести видеокружок"].firstMatch
        XCTAssertTrue(play.waitForExistence(timeout: 90), safari.debugDescription)
        play.tap()
        let decoded = webLabel("label == %@", "QA decoded video")
        XCTAssertTrue(decoded.waitForExistence(timeout: 30), safari.debugDescription)
        let tools = web.buttons["Действия с личным сообщением"].firstMatch
        XCTAssertTrue(tools.waitForExistence(timeout: 20))
        tools.tap()
        let circle = web.buttons["Видеокружок"].firstMatch
        XCTAssertTrue(circle.waitForExistence(timeout: 20))
        circle.tap()
        XCTAssertTrue(web.buttons["Выбрать видео"].firstMatch.waitForExistence(timeout: 20), safari.debugDescription)
        let camera = web.buttons["Открыть камеру"].firstMatch
        XCTAssertTrue(camera.waitForExistence(timeout: 20), safari.debugDescription)
        camera.tap()
        let send = web.buttons["Отправить видеокружок"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 20), safari.debugDescription)
        send.tap()
        // The fixture starts with a single clip. A failed upload keeps the preview open.
        let delivered = web.buttons.matching(NSPredicate(format: "label == %@", "Воспроизвести видеокружок"))
        let second = delivered.element(boundBy: 1)
        XCTAssertTrue(second.waitForExistence(timeout: 30), safari.debugDescription)
        second.tap()
        XCTAssertTrue(webLabel("label == %@", "QA decoded recorded video").waitForExistence(timeout: 30),
                      safari.debugDescription)
        print("OKTA_IOS_CAPTURE_INPUT_UPLOAD_AND_PLAY")
    }

    func testStaffDiaryShowsIconsAndOpensExpenses() throws {
        continueAfterFailure = false
        openFixture("--diary")
        XCTAssertTrue(webLabel("label == %@", "QA diary icons 3/3").waitForExistence(timeout: 45), safari.debugDescription)
        let tabs = webLabel("label BEGINSWITH %@", "Разделы дневника")
        for label in ["Задачи смены", "Мои записи", "Мои расходы"] {
            let tab = tabs.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
            XCTAssertTrue(tab.isHittable, label)
        }
        let expenses = tabs.buttons["Мои расходы"]
        let tasks = webLabel("label == %@", "QA route #tasks")
        let expensesRoute = webLabel("label == %@", "QA route #expenses")
        openByNativeTap(expenses, from: tasks, expecting: expensesRoute)
        XCTAssertTrue(
            webLabel("label == %@", "Чат личных расходов").waitForExistence(timeout: 20),
            safari.debugDescription
        )
        XCTAssertTrue(
            web.buttons["Отправить расход"].waitForExistence(timeout: 20),
            safari.debugDescription
        )
    }

    // The host can finish typing before WebKit delivers the last trusted input event.
    // Wait on the loopback probe before tapping the next field.
    private func waitForNativeInput(_ field: String, after start: Int64) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:4865/__input_ready?field=\(field)&after=\(start)")!)
        request.timeoutInterval = 95
        let received = expectation(description: "The active registration form received native input in \(field)")
        let observation = URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
            received.fulfill()
        }
        observation.resume()
        wait(for: [received], timeout: 100)
    }

    func testRegistrationWithSystemKeyboard() throws {
        continueAfterFailure = false
        openFixture()
        let email = web.textFields.firstMatch
        if !email.waitForExistence(timeout: 6) {
            for title in ["Continue", "Not Now", "Start Browsing"] {
                let action = safari.buttons[title]
                if action.exists && action.isHittable { action.tap() }
            }
        }
        XCTAssertTrue(email.waitForExistence(timeout: 60), safari.debugDescription)
        XCTAssertTrue(registrationForm.waitForExistence(timeout: 20), "Registration landmark did not appear")
        let note = web.textViews.firstMatch
        let available = usableFrame.height
        dismissSafariTip()
        reveal(email)
        email.tap()
        // The first touch in a newly opened Safari tab may just dismiss a toolbar.
        if !keyboard.waitForExistence(timeout: 4) {
            dismissSafariTip()
            reveal(email)
            point(x: email.frame.midX, y: email.frame.midY).tap()
        }
        XCTAssertTrue(keyboard.waitForExistence(timeout: 12), safari.debugDescription)
        let beforeEmail = Int64(Date().timeIntervalSince1970 * 1000)
        email.typeText("test@example.test")
        waitForNativeInput("email", after: beforeEmail)
        assertVisibleAboveKeyboard(email, name: "email")

        reveal(note)
        note.tap()
        // A touch immediately after scrolling can only stop the remaining momentum.
        // Repeat one native tap at the settled field coordinates, as for the email
        // field above. The complete typing, geometry and painted-surface checks
        // below still have to pass; a wrong focus target cannot satisfy them.
        if !keyboard.waitForExistence(timeout: 4) {
            reveal(note)
            point(x: note.frame.midX, y: note.frame.midY).tap()
        }
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8), "The system keyboard disappeared when the note was selected")
        // Keep the focus established by the employee's tap. Typing on the app sends native
        // key events to the foreground Safari field without asking XCTest to tap it again.
        XCTAssertTrue(keyboard.exists)
        let beforeTyping = Int64(Date().timeIntervalSince1970 * 1000)
        safari.typeText("draft")
        XCTAssertTrue(keyboard.exists, "The software keyboard closed during input")
        waitForNativeInput("note", after: beforeTyping)
        XCTAssertTrue(keyboard.exists)
        assertVisibleAboveKeyboard(note, name: "note")
        let withKeyboard = usableFrame.height

        // iPad can keep the input focused and its shortcuts visible after Hide Keyboard.
        let done = safari.buttons.matching(NSPredicate(format: "label IN %@",
            ["Done", "Hide Keyboard", "Hide keyboard", "Dismiss keyboard"])).firstMatch
        if done.exists && done.isHittable { done.tap() }
        // Finish editing on the form itself. The outer margin stays visible as the
        // keyboard animates, even when the previously focused field has moved.
        let surface = registrationFrame().intersection(web.frame)
        point(x: surface.minX + 12, y: surface.minY + min(80, surface.height / 2)).tap()
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: keyboard)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 12), .completed,
            "The system keyboard did not dismiss after Hide Keyboard. \(safari.debugDescription)")
        XCTAssertEqual(email.value as? String, "test@example.test")
        let settledNote = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            (note.value as? String)?.lowercased() == "draft"
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [settledNote], timeout: 10), .completed, safari.debugDescription)
        let expanded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            self.usableFrame.height > withKeyboard + 90
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expanded], timeout: 10), .completed)
        let restored = usableFrame.height
        assertPaintedSurface(name: "closed")
        print("OKTA_SAFARI: registration height before \(available), after \(restored). Both drafts preserved.")
    }

    @discardableResult
    private func dismissSafariTip() -> Bool {
        let tip = safari.otherElements["TipView"]
        guard tip.exists else { return false }
        let close = tip.buttons["Close"]
        guard close.exists && close.isHittable else { return false }
        close.tap()
        return true
    }

    private func assertVisibleAboveKeyboard(_ element: XCUIElement, name: String) {
        XCTAssertTrue(keyboard.exists)
        let frame = element.frame
        let panel = usableFrame
        let top = panel.minY
        let bottom = panel.maxY
        print("OKTA_SAFARI: \(name) \(frame), usable \(top)..\(bottom), keyboard \(keyboard.frame)")
        XCTAssertTrue(element.isHittable)
        XCTAssertGreaterThanOrEqual(frame.minY, top - 2)
        XCTAssertLessThanOrEqual(frame.maxY, bottom + 2)
        assertPaintedSurface(name: name)
    }

    private func assertPaintedSurface(name: String) {
        let nativeBounds = registrationFrame()
        let screenshot = XCUIScreen.main.screenshot()
        let capturedAt = Int64(Date().timeIntervalSince1970 * 1_000)
        let evidence = XCTAttachment(screenshot: screenshot)
        evidence.name = "registration-" + name
        evidence.lifetime = .deleteOnSuccess
        add(evidence)
        guard let image = screenshot.image.cgImage else { return XCTFail("Missing screen image") }
        let scale = CGFloat(image.width) / safari.frame.width
        let column = CGRect(x: round((nativeBounds.minX + 4) * scale), y: 0, width: 1, height: CGFloat(image.height))
        guard let strip = image.cropping(to: column), let rgb = CGColorSpace(name: CGColorSpace.sRGB) else {
            return XCTFail("Cannot read the painted edge of the form")
        }
        var bytes = [UInt8](repeating: 0, count: image.height * 4)
        let rendered = bytes.withUnsafeMutableBytes { memory -> Bool in
            let format = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
            guard let context = CGContext(data: memory.baseAddress, width: 1, height: image.height,
                bitsPerComponent: 8, bytesPerRow: 4, space: rgb, bitmapInfo: format) else { return false }
            context.draw(strip, in: CGRect(x: 0, y: 0, width: 1, height: CGFloat(image.height)))
            return true
        }
        XCTAssertTrue(rendered)
        var first = 0, length = 0, start = 0, longest = 0
        for y in 0..<image.height {
            let i = y * 4
            if bytes[i] < 45 && bytes[i + 1] > 208 && (80...130).contains(Int(bytes[i + 2])) {
                if length == 0 { first = y }
                length += 1
                if length > longest { start = first; longest = length }
            } else { length = 0 }
        }
        let top = CGFloat(start) / scale, height = CGFloat(longest) / scale
        print("OKTA_PAINT \(name) top=\(top) height=\(height) at=\(capturedAt) native=\(nativeBounds)")
        XCTAssertGreaterThan(height, 90, "The registration surface is missing from the screenshot")
        XCTAssertEqual(top, nativeBounds.minY, accuracy: 3, "The top of the form is clipped")
        XCTAssertEqual(height, nativeBounds.height, accuracy: 3, "The form is partly hidden")
    }

    private func point(x: CGFloat, y: CGFloat) -> XCUICoordinate {
        safari.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }

    private func reveal(_ element: XCUIElement) {
        for _ in 0..<8 {
            let panel = usableFrame
            let upper = panel.minY + 8
            let lower = panel.maxY - 8
            let frame = element.frame
            if element.exists && element.isHittable && frame.minY >= upper && frame.maxY <= lower { return }
            let down = !element.exists || frame.minY >= upper
            let high = upper + (lower-upper) * 0.25
            let low = upper + (lower-upper) * 0.83
            let x = panel.minX + min(24, panel.width / 5)
            print("OKTA_SAFARI: scroll inside \(panel) to reach \(frame)")
            point(x: x, y: down ? low : high).press(forDuration: 0.08, thenDragTo: point(x: x, y: down ? high : low))
        }
        XCTFail("Could not reach field in the visible form. \(safari.debugDescription)")
    }
}
