// 桌面快捷方式「棋谱」实际运行的小程序（由 create-shortcut.ps1 用系统自带的 csc 编译）。
// 服务已在运行：直接打开浏览器。没在运行：隐藏启动 node server/index.mjs（日志写到 data/server.log），端口一通就打开。
using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const int Port = 4320;
    const string Url = "http://127.0.0.1:4320/";

    static bool PortOpen()
    {
        try
        {
            using (var client = new TcpClient())
            {
                var attempt = client.BeginConnect("127.0.0.1", Port, null, null);
                return attempt.AsyncWaitHandle.WaitOne(150) && client.Connected;
            }
        }
        catch { return false; }
    }

    static string FindNode()
    {
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try
            {
                var candidate = Path.Combine(dir.Trim(), "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch { }
        }
        var fallback = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        return File.Exists(fallback) ? fallback : null;
    }

    static void Fail(string message)
    {
        MessageBox.Show(message, "棋谱", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    [STAThread]
    static int Main(string[] args)
    {
        // --background：开机自启用，只在后台拉起服务，不打开浏览器、不弹窗
        var background = Array.IndexOf(args, "--background") >= 0;
        // exe 放在项目的 launcher 目录里，项目根目录就是它的上一级
        var app = Path.GetDirectoryName(Path.GetDirectoryName(Application.ExecutablePath));
        var log = Path.Combine(app, "data", "server.log");
        if (!PortOpen())
        {
            var node = FindNode();
            if (node == null) { if (!background) Fail("没有找到 Node.js（node.exe），无法启动棋谱。"); return 1; }
            if (!File.Exists(Path.Combine(app, "web", "dist", "index.html")))
            {
                if (!background) Fail("前端还没有构建，请在项目目录运行一次 npm run build。");
                return 1;
            }
            Directory.CreateDirectory(Path.Combine(app, "data"));
            // 借 cmd 把服务输出追加到日志；外层多一对引号是 cmd /c 的引号规则要求的
            Process.Start(new ProcessStartInfo("cmd.exe", "/c \"\"" + node + "\" server\\index.mjs >> \"" + log + "\" 2>&1\"")
            {
                WorkingDirectory = app,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            });
            if (background) return 0;
            var ready = false;
            for (var i = 0; i < 100 && !ready; i++)
            {
                ready = PortOpen();
                if (!ready) Thread.Sleep(150);
            }
            if (!ready) { Fail("棋谱 15 秒内没有就绪。\n可以查看日志：" + log); return 1; }
        }
        if (!background) Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
        return 0;
    }
}
