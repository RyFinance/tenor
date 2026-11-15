// Tenor.app: a native window around the local engine.
// Starts `python -m tenor serve` from the project folder (unless it is already running),
// waits for it, and shows the page in a WKWebView. Quitting stops the engine it started.
import AppKit
import WebKit

let port = 8770
let url = URL(string: "http://127.0.0.1:\(port)/?app=1")!
let root = Bundle.main.object(forInfoDictionaryKey: "TenorRoot") as? String ?? ""

func color(_ hex: String) -> NSColor? {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    return NSColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var web: WKWebView!
    var engine: Process?

    // The page tells us its panel colour, theme and title so the title strip matches it,
    // and hands over files to save (CSV exports).
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        if let s = m.body as? String {                       // older pages: "dark" | "light"
            setChrome(bg: s == "dark" ? "#1f1f21" : "#ffffff", dark: s == "dark")
            return
        }
        guard let d = m.body as? [String: Any] else { return }
        if let bg = d["bg"] as? String { setChrome(bg: bg, dark: (d["dark"] as? Bool) ?? true) }
        if let t = d["title"] as? String, !t.isEmpty { window.title = t }
        if let f = d["save"] as? [String: Any], let name = f["name"] as? String, let text = f["text"] as? String { save(name, text) }
    }

    func setChrome(bg: String, dark: Bool) {
        if let c = color(bg) { window.backgroundColor = c }
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    }

    func save(_ name: String, _ text: String) {
        let p = NSSavePanel()
        p.nameFieldStringValue = name
        p.canCreateDirectories = true
        p.beginSheetModal(for: window) { r in
            guard r == .OK, let u = p.url else { return }
            try? text.write(to: u, atomically: true, encoding: .utf8)
        }
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        let menu = NSMenu()
        let appItem = NSMenuItem(); menu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").keyEquivalentModifierMask = [.command, .shift]
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Tenor", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Quit Tenor", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        let editItem = NSMenuItem(); menu.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        let viewItem = NSMenuItem(); menu.addItem(viewItem)
        let view = NSMenu(title: "View")
        view.addItem(withTitle: "Zoom In", action: #selector(zoomIn), keyEquivalent: "+")
        view.addItem(withTitle: "Zoom Out", action: #selector(zoomOut), keyEquivalent: "-")
        view.addItem(withTitle: "Actual Size", action: #selector(zoomReset), keyEquivalent: "0")
        view.addItem(.separator())
        view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        viewItem.submenu = view
        NSApp.mainMenu = menu

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1480, height: 940),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.title = "Tenor"
        window.minSize = NSSize(width: 1000, height: 640)
        window.backgroundColor = color("#1f1f21")
        window.appearance = NSAppearance(named: .darkAqua)
        window.center()
        window.setFrameAutosaveName("TenorMain2")
        window.delegate = self
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(self, name: "app")
        cfg.userContentController.add(self, name: "theme")
        web = WKWebView(frame: window.contentView!.bounds, configuration: cfg)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        let z = UserDefaults.standard.double(forKey: "zoom")
        if z >= 0.6 && z <= 1.6 { web.pageZoom = CGFloat(z) }
        window.contentView!.addSubview(web)
        web.loadHTMLString("<body style='margin:0;display:grid;place-items:center;height:100vh;background:#18181a;font:500 13px -apple-system;color:#7d7d85'>Starting the engine…</body>", baseURL: nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.global().async { self.boot() }
    }

    func up() -> Bool {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/state")!); req.timeoutInterval = 1.5
        let sem = DispatchSemaphore(value: 0); var ok = false
        URLSession.shared.dataTask(with: req) { _, r, _ in ok = (r as? HTTPURLResponse)?.statusCode == 200; sem.signal() }.resume()
        _ = sem.wait(timeout: .now() + 2)
        return ok
    }

    func boot() {
        if !up() {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: root + "/.venv/bin/python")
            p.arguments = ["-W", "ignore", "-m", "tenor", "serve", String(port)]
            p.currentDirectoryURL = URL(fileURLWithPath: root)
            let logDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs")
            let log = logDir.appendingPathComponent("Tenor.log")
            FileManager.default.createFile(atPath: log.path, contents: nil)
            if let h = try? FileHandle(forWritingTo: log) { p.standardOutput = h; p.standardError = h }
            do { try p.run(); engine = p } catch {
                DispatchQueue.main.async { self.fail("Couldn't start the engine at \(root): \(error.localizedDescription)") }
                return
            }
            for _ in 0..<120 { if up() { break }; Thread.sleep(forTimeInterval: 0.25) }
        }
        DispatchQueue.main.async { self.web.load(URLRequest(url: url)) }
    }

    func fail(_ m: String) {
        let a = NSAlert(); a.messageText = "Tenor"; a.informativeText = m; a.runModal(); NSApp.terminate(nil)
    }

    func setZoom(_ z: CGFloat) {
        web.pageZoom = min(1.6, max(0.6, z))
        UserDefaults.standard.set(Double(web.pageZoom), forKey: "zoom")
    }
    @objc func zoomIn() { setZoom(web.pageZoom + 0.1) }
    @objc func zoomOut() { setZoom(web.pageZoom - 0.1) }
    @objc func zoomReset() { setZoom(1) }
    @objc func reload() { web.load(URLRequest(url: url)) }
    func windowWillClose(_ n: Notification) { NSApp.terminate(nil) }
    func applicationWillTerminate(_ n: Notification) { engine?.terminate() }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
