import UIKit

// Open a local test entry point in system Safari, as an external notification does.
@main
final class OpenRegistration: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ app: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        self.window = window
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            let args = ProcessInfo.processInfo.arguments
            let address: String
            if args.contains("--chat-notification") { address = "http://127.0.0.1:4866/open-chat" }
            else if args.contains("--chat-navigation-control") { address = "http://127.0.0.1:4866/chat-list-control" }
            else { address = "http://127.0.0.1:4865/register/" }
            app.open(URL(string: address)!)
        }
        return true
    }
}
