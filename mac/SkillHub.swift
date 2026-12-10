// SkillHub.app — 原生窗口包住本地控制台。
// 启动：4319 上已有 SkillHub 服务就直接连；没有就用登录 shell 拉起 `skillhub serve`，退出时一并停掉。
import Cocoa
import WebKit

let port = 4319
let baseURL = URL(string: "http://127.0.0.1:\(port)/")!

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var server: Process?
    var serverLog = ""

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        buildWindow()
        showMessage("正在启动 SkillHub…")
        DispatchQueue.global().async {
            if self.isServerUp() {
                DispatchQueue.main.async { self.load() }
                return
            }
            self.startServer()
            // 冷启动要扫全部技能根，实测 20–30 秒；最多等 120 秒，期间显示已等多久。
            let start = Date()
            var lastShown = 0
            while Date().timeIntervalSince(start) < 120 {
                if self.isServerUp() {
                    DispatchQueue.main.async { self.load() }
                    return
                }
                if let p = self.server, !p.isRunning { break }
                let sec = Int(Date().timeIntervalSince(start))
                if sec >= lastShown + 3 {
                    lastShown = sec
                    DispatchQueue.main.async { self.showMessage("正在启动 SkillHub…（扫描技能目录，已等 \(sec) 秒）") }
                }
                Thread.sleep(forTimeInterval: 0.5)
            }
            DispatchQueue.main.async {
                self.showMessage("SkillHub 服务没起来。\n\n终端里先确认 `skillhub serve --port \(port)` 能跑。\n\n\(self.serverLog.suffix(1500))")
            }
        }
    }

    // 官网的「打开 SkillHub」走 skillhub:// 链接：只把窗口叫到前面，链接内容不读。
    // 冷启动时窗口还没建好，启动流程自己会显示它。
    func application(_ application: NSApplication, open urls: [URL]) {
        guard window != nil else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        if let p = server, p.isRunning { p.terminate(); p.waitUntilExit() }
    }

    // MARK: server

    func isServerUp() -> Bool {
        var req = URLRequest(url: baseURL)
        req.timeoutInterval = 0.5
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            ok = ((resp as? HTTPURLResponse)?.statusCode ?? 0) < 500 && resp != nil
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 1)
        return ok
    }

    func startServer() {
        // GUI 进程拿不到终端 PATH（mise/nvm），走登录交互 shell 解析 skillhub 与 node；exec 让 PID 就是 node。
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lic", "exec skillhub serve --port \(port)"]
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            if let s = String(data: h.availableData, encoding: .utf8) { self?.serverLog += s }
        }
        do { try p.run(); server = p } catch { serverLog += "启动失败：\(error)" }
    }

    // MARK: UI

    func buildWindow() {
        let cfg = WKWebViewConfiguration()
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "SkillHub"
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 820, height: 560)
        window.contentView = webView
        window.setFrameAutosaveName("SkillHubMain")
        if !window.setFrameUsingName("SkillHubMain") { window.center() }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func load() { webView.load(URLRequest(url: baseURL)) }

    func showMessage(_ text: String) {
        let esc = text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        webView.loadHTMLString("""
        <html><body style="font:14px -apple-system;color:#667;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
        <pre style="white-space:pre-wrap;max-width:640px;font:inherit">\(esc)</pre></body></html>
        """, baseURL: nil)
    }

    @objc func reload(_ sender: Any?) { load() }

    // 站外链接交给默认浏览器
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, let host = url.host, host != "127.0.0.1", host != "localhost",
           url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let app = NSMenu()
        app.addItem(withTitle: "关于 SkillHub", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 SkillHub", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 SkillHub", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "显示")
        view.addItem(withTitle: "重新载入", action: #selector(reload(_:)), keyEquivalent: "r")
        viewItem.submenu = view

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "窗口")
        win.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winItem.submenu = win
        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
