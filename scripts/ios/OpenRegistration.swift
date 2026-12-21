import UIKit

// The external host delivers a URL to Safari after the simulator accepts a real tap.
@main
final class OpenRegistration: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ app: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        let controller = UIViewController()
        controller.view.backgroundColor = .systemBackground
        let open = UIButton(type: .system)
        open.setTitle("Open test page in Safari", for: .normal)
        open.accessibilityIdentifier = "open-test-page"
        open.addTarget(self, action: #selector(openPage), for: .touchUpInside)
        open.translatesAutoresizingMaskIntoConstraints = false
        controller.view.addSubview(open)
        NSLayoutConstraint.activate([
            open.centerXAnchor.constraint(equalTo: controller.view.centerXAnchor),
            open.centerYAnchor.constraint(equalTo: controller.view.centerYAnchor),
            open.heightAnchor.constraint(greaterThanOrEqualToConstant: 48)
        ])
        window.rootViewController = controller
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    @objc private func openPage() {
        let args = ProcessInfo.processInfo.arguments
        // Temporary native diagnostic: an unmodified root URL is required for launchLocation.
        if let root = args.first(where: { $0.hasPrefix("--home-port=") }),
           let port = root.split(separator: "=").last, ["4866", "4868"].contains(String(port)) {
            UIApplication.shared.open(URL(string: "http://127.0.0.1:\(port)/")!)
            return
        }

        let address: String
        if args.contains("--chat-notification") { address = "http://127.0.0.1:4866/open-chat" }
        else if args.contains("--chat-navigation-control") { address = "http://127.0.0.1:4868/chat-list-control" }
        else if args.contains("--video-note") { address = "http://127.0.0.1:4869/video-control" }
        else if args.contains("--diary") { address = "http://127.0.0.1:4867/diary-control" }
        else { address = "http://127.0.0.1:4865/register/" }
        var request = URLComponents(string: address)!
        request.queryItems = [URLQueryItem(name: "launch", value: UUID().uuidString)]
        UIApplication.shared.open(request.url!)
    }
}
