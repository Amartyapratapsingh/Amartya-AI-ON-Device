using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;

static class Program
{
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(nint context);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindow(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(nint hwnd, int command);
    [DllImport("user32.dll")] static extern bool GetWindowRect(nint hwnd, out Rect bounds);
    [DllImport("user32.dll")] static extern bool PrintWindow(nint hwnd, nint dc, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(nint hwnd, int attribute, out Rect bounds, int size);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(nint hwnd, uint message, nint wParam, nint lParam);
    [DllImport("user32.dll")] static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, nint param);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(nint hwnd, StringBuilder text, int length);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hwnd, out uint pid);
    delegate bool EnumProc(nint hwnd, nint param);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public InputUnion Data; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MouseInput Mouse; [FieldOffset(0)] public KeyboardInput Key; }
    [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int X, Y; public uint MouseData, Flags, Time; public nuint Extra; }
    [StructLayout(LayoutKind.Sequential)] struct KeyboardInput { public ushort Vk, Scan; public uint Flags, Time; public nuint Extra; }

    [STAThread]
    static void Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        if (args.Length == 2 && args[0] == "--current-desktop") {
            try {
                var type = Type.GetTypeFromCLSID(new Guid("AA509086-5CA9-4C25-8F95-589D3C07B48A"), true)!;
                var desktops = (IVirtualDesktopManager)Activator.CreateInstance(type)!;
                desktops.IsWindowOnCurrentVirtualDesktop(new nint(long.Parse(args[1])), out var current);
                Console.WriteLine(current ? "current" : "other");
            } catch (COMException) { Console.WriteLine("unknown"); }
            return;
        }
        if (args.Contains("--test-voice-shortcut")) { VoiceShortcut.SelfTest(); return; }
        if (args.Contains("--voice-shortcut")) { VoiceShortcut.Run(); return; }
        if (args.Contains("--resolve-chrome")) {
            try { Console.WriteLine(JsonSerializer.Serialize(new { executable = ResolveChrome() })); }
            catch (Exception e) { Console.WriteLine(JsonSerializer.Serialize(new { error = e.Message })); Environment.ExitCode = 1; }
            return;
        }
        if (args.Contains("--self-test")) {
            Console.WriteLine(JsonSerializer.Serialize(new { ok = true, pointerSize = IntPtr.Size, inputSize = Marshal.SizeOf<Input>(), tools = 10 }));
            return;
        }
        try {
            SetProcessDpiAwarenessContext(new nint(-4));
            using var doc = JsonDocument.Parse(Console.In.ReadToEnd());
            var p = doc.RootElement;
            var action = Text(p, "action");
            object result = action switch {
                "windows_list" => ListWindows(),
                "windows_open_location" => OpenLocation(Text(p, "path")),
                "windows_inspect" => Inspect(Handle(p)),
                "windows_invoke" => Invoke(p.GetProperty("ref")),
                "windows_set_text" => SetText(p.GetProperty("ref"), Text(p, "text")),
                "windows_screenshot" => Screenshot(Handle(p)),
                "windows_click" => Click(p),
                "windows_key" => Key(Handle(p), Text(p, "key")),
                "windows_type" => TypeText(Handle(p), Text(p, "text")),
                "windows_open" => OpenApp(Text(p, "app"), p.TryGetProperty("url", out var url) ? url.GetString() : null),
                "windows_close" => CloseWindow(p),
                _ => throw new Exception("Unknown action")
            };
            Console.WriteLine(JsonSerializer.Serialize(new { ok = true, result }));
        } catch (Exception e) {
            Console.WriteLine(JsonSerializer.Serialize(new { ok = false, error = e.Message }));
            Environment.ExitCode = 1;
        }
    }
    static string Text(JsonElement p, string key) => p.GetProperty(key).GetString() ?? throw new Exception($"Missing {key}");
    static object OpenLocation(string input) {
        if (!Path.IsPathFullyQualified(input) || !char.IsAsciiLetter(input[0]) || input[1] != ':')
            throw new Exception("Choose an absolute local file or folder path.");
        var path = Path.GetFullPath(input);
        var directory = File.Exists(path) ? Path.GetDirectoryName(path)! : path;
        if (!Directory.Exists(directory)) throw new Exception("The recorded location no longer exists.");
        var explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
        using var launched = Process.Start(new ProcessStartInfo(explorer) { UseShellExecute = false, ArgumentList = { directory } });
        return new { requestedFolder = directory };
    }
    static nint Handle(JsonElement p) {
        var hwnd = new nint(long.Parse(Text(p, "hwnd")));
        if (!IsWindow(hwnd) || !IsWindowVisible(hwnd)) throw new Exception("Window no longer exists or is hidden. List windows again.");
        return hwnd;
    }
    static int[] Bounds(nint hwnd) {
        if (DwmGetWindowAttribute(hwnd, 9, out var b, Marshal.SizeOf<Rect>()) != 0 && !GetWindowRect(hwnd, out b)) throw new Exception("Cannot read window bounds.");
        return [b.Left, b.Top, b.Right - b.Left, b.Bottom - b.Top];
    }
    static void Focus(nint hwnd) {
        if (GetForegroundWindow() == hwnd && !IsIconic(hwnd)) return;
        if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
        SetForegroundWindow(hwnd);
        if (SpinWait.SpinUntil(() => GetForegroundWindow() == hwnd, 350)) return;
        try { AutomationElement.FromHandle(hwnd).SetFocus(); }
        catch (Exception e) when (e is InvalidOperationException or COMException or ElementNotAvailableException) { }
        if (!SpinWait.SpinUntil(() => GetForegroundWindow() == hwnd, 550))
            throw new Exception("The window is open but Windows withheld keyboard focus. Use windows_inspect and a supported accessibility action for the requested control.");
    }
    static object ListWindows() {
        var windows = new List<object>();
        EnumWindows((hwnd, _) => {
            if (!IsWindowVisible(hwnd)) return true;
            var text = new StringBuilder(1024);
            GetWindowText(hwnd, text, text.Capacity);
            if (text.Length == 0) return true;
            GetWindowThreadProcessId(hwnd, out var pid);
            string process;
            try { process = Process.GetProcessById((int)pid).ProcessName; } catch { process = "unknown"; }
            windows.Add(new { hwnd = hwnd.ToString(), title = text.ToString(), process, pid, bounds = Bounds(hwnd), foreground = GetForegroundWindow() == hwnd });
            return true;
        }, 0);
        return windows;
    }
    static object Inspect(nint hwnd) {
        var items = new List<object>();
        var root = AutomationElement.FromHandle(hwnd);
        var watch = Stopwatch.StartNew();
        void Walk(AutomationElement element, int[] path, int depth) {
            if (depth > 12 || items.Count >= 250 || watch.ElapsedMilliseconds > 7000) return;
            try {
                var c = element.Current;
                var r = c.BoundingRectangle;
                string? value = null;
                if (!c.IsPassword && element.TryGetCurrentPattern(ValuePattern.Pattern, out var raw)) value = ((ValuePattern)raw).Current.Value;
                items.Add(new {
                    name = c.Name, controlType = c.ControlType.ProgrammaticName, enabled = c.IsEnabled,
                    offscreen = c.IsOffscreen, password = c.IsPassword, value,
                    bounds = !r.IsEmpty && double.IsFinite(r.X) && double.IsFinite(r.Y) &&
                        double.IsFinite(r.Width) && double.IsFinite(r.Height) ? new[] { r.X, r.Y, r.Width, r.Height } : null,
                    reference = new { hwnd = hwnd.ToString(), path, runtimeId = string.Join(",", element.GetRuntimeId()) }
                });
                var child = TreeWalker.ControlViewWalker.GetFirstChild(element);
                int index = 0;
                while (child != null && items.Count < 250 && watch.ElapsedMilliseconds < 7000) {
                    Walk(child, [..path, index++], depth + 1);
                    child = TreeWalker.ControlViewWalker.GetNextSibling(child);
                }
            } catch (ElementNotAvailableException) { }
        }
        Walk(root, [], 0);
        return new { hwnd = hwnd.ToString(), elements = items, truncated = items.Count >= 250 || watch.ElapsedMilliseconds >= 7000 };
    }
    static AutomationElement Resolve(JsonElement reference) {
        var hwnd = Handle(reference);
        var element = AutomationElement.FromHandle(hwnd);
        foreach (var part in reference.GetProperty("path").EnumerateArray()) {
            int index = part.GetInt32();
            if (index < 0 || index > 5000) throw new Exception("Invalid control path.");
            element = TreeWalker.ControlViewWalker.GetFirstChild(element) ?? throw new Exception("Stale control. Inspect again.");
            for (int i = 0; i < index; i++) element = TreeWalker.ControlViewWalker.GetNextSibling(element) ?? throw new Exception("Stale control. Inspect again.");
        }
        if (string.Join(",", element.GetRuntimeId()) != Text(reference, "runtimeId")) throw new Exception("Control changed. Inspect again before acting.");
        if (!element.Current.IsEnabled) throw new Exception("Control is disabled.");
        return element;
    }
    static object Invoke(JsonElement reference) {
        var element = Resolve(reference);
        if (element.TryGetCurrentPattern(InvokePattern.Pattern, out var invoke)) ((InvokePattern)invoke).Invoke();
        else if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var select)) ((SelectionItemPattern)select).Select();
        else if (element.TryGetCurrentPattern(TogglePattern.Pattern, out var toggle)) ((TogglePattern)toggle).Toggle();
        else if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var expand)) ((ExpandCollapsePattern)expand).Expand();
        else throw new Exception("This control has no supported action. Take a screenshot and click it.");
        return new { invoked = true, verify = "Inspect the resulting window state." };
    }
    static object SetText(JsonElement reference, string text) {
        if (text.Length > 20000) throw new Exception("Text exceeds 20,000 characters.");
        var element = Resolve(reference);
        if (element.Current.IsPassword) throw new Exception("Enter passwords yourself in the target application.");
        if (!element.TryGetCurrentPattern(ValuePattern.Pattern, out var value)) throw new Exception("No editable value pattern. Focus the control and use windows_type.");
        ((ValuePattern)value).SetValue(text);
        return new { set = true };
    }
    static object Screenshot(nint hwnd) {
        var b = Bounds(hwnd);
        if (!IsIconic(hwnd) && GetForegroundWindow() != hwnd && GetWindowRect(hwnd, out var rect)) {
            var width = rect.Right - rect.Left;
            var height = rect.Bottom - rect.Top;
            var crop = new Rectangle(b[0] - rect.Left, b[1] - rect.Top, b[2], b[3]);
            if (width > 0 && height > 0 && (long)width * height <= 32000000 && crop.Width > 0 && crop.Height > 0 &&
                new Rectangle(0, 0, width, height).Contains(crop)) {
                using var surface = new Bitmap(width, height);
                bool rendered;
                using (var g = Graphics.FromImage(surface)) {
                    var dc = g.GetHdc();
                    try { rendered = PrintWindow(hwnd, dc, 2); }
                    finally { g.ReleaseHdc(dc); }
                }
                // Some accelerated or protected windows report success with a blank surface.
                if (rendered && HasDetail(surface, crop) && b.SequenceEqual(Bounds(hwnd))) {
                    using var clipped = surface.Clone(crop, PixelFormat.Format24bppRgb);
                    return EncodeCapture(clipped, b);
                }
            }
        }
        Focus(hwnd);
        Thread.Sleep(180);
        b = Bounds(hwnd);
        var desktop = System.Windows.Forms.SystemInformation.VirtualScreen;
        // Capture actual desktop pixels; reject partial off-screen windows to keep coordinates unambiguous.
        if (b[2] <= 0 || b[3] <= 0 || b[2] > 10000 || b[3] > 10000 || !desktop.Contains(new Rectangle(b[0], b[1], b[2], b[3])))
            throw new Exception("Move the entire window onto a monitor before capturing it.");
        using var bitmap = new Bitmap(b[2], b[3]);
        using (var g = Graphics.FromImage(bitmap)) g.CopyFromScreen(b[0], b[1], 0, 0, new Size(b[2], b[3]));
        if (GetForegroundWindow() != hwnd || !b.SequenceEqual(Bounds(hwnd))) throw new Exception("Window changed during capture. Inspect again.");
        return EncodeCapture(bitmap, b);
    }
    static bool HasDetail(Bitmap bitmap, Rectangle area) {
        var first = bitmap.GetPixel(area.X, area.Y).ToArgb();
        for (int y = area.Top; y < area.Bottom; y += Math.Max(1, area.Height / 24))
            for (int x = area.Left; x < area.Right; x += Math.Max(1, area.Width / 24))
                if (bitmap.GetPixel(x, y).ToArgb() != first) return true;
        return false;
    }
    static object EncodeCapture(Bitmap bitmap, int[] b) {
        using var stream = new MemoryStream();
        bitmap.Save(stream, ImageFormat.Png);
        return new { width = b[2], height = b[3], bounds = b, image = "data:image/png;base64," + Convert.ToBase64String(stream.ToArray()) };
    }
    static void Send(params Input[] inputs) {
        if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) != inputs.Length)
            throw new Exception("Windows blocked input. Check foreground focus, desktop lock, or app elevation. Do not bypass UAC.");
    }
    static Input Keyboard(ushort vk, bool up = false) => new() { Type = 1, Data = new() { Key = new() { Vk = vk, Flags = up ? 2u : 0u } } };
    static object Click(JsonElement p) {
        var hwnd = Handle(p);
        var b = Bounds(hwnd);
        var expected = p.GetProperty("bounds").EnumerateArray().Select(e => e.GetInt32()).ToArray();
        if (!b.SequenceEqual(expected)) throw new Exception("Window moved. Capture it again.");
        var x = p.GetProperty("x").GetInt32(); var y = p.GetProperty("y").GetInt32();
        if (x < 0 || y < 0 || x >= b[2] || y >= b[3]) throw new Exception("Click outside window.");
        var point = new Point(b[0] + x, b[1] + y);
        bool Exposed() => !IsIconic(hwnd) && GetAncestor(WindowFromPoint(point), 2) == hwnd;
        if (!Exposed()) {
            if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
            SetForegroundWindow(hwnd);
            if (!SpinWait.SpinUntil(Exposed, 250)) {
                // Raise without requiring keyboard activation. A topmost window or
                // modal dialog can still cover the point; the hit test decides.
                SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0013); // NOMOVE | NOSIZE | NOACTIVATE
                if (!SpinWait.SpinUntil(Exposed, 400))
                    throw new Exception("Another window covers this control. No click was sent. Inspect the covering window or use an accessibility action.");
            }
        }
        if (!b.SequenceEqual(Bounds(hwnd))) throw new Exception("Window moved. Capture it again.");
        if (!SetCursorPos(point.X, point.Y)) throw new Exception("Cannot move pointer.");
        if (!GetCursorPos(out var actual) || actual != point || !Exposed() || !b.SequenceEqual(Bounds(hwnd)))
            throw new Exception("Click target changed under the pointer. No click was sent. Capture it again.");
        Send(new Input { Type = 0, Data = new() { Mouse = new() { Flags = 2 } } }, new Input { Type = 0, Data = new() { Mouse = new() { Flags = 4 } } });
        return new { clicked = true, verify = "Inspect or capture again to verify the result." };
    }
    static object Key(nint hwnd, string key) {
        var keys = new Dictionary<string, ushort[]> {
            ["ENTER"] = [13], ["TAB"] = [9], ["ESC"] = [27], ["BACKSPACE"] = [8], ["DELETE"] = [46],
            ["PAGEUP"] = [33], ["PAGEDOWN"] = [34], ["UP"] = [38], ["DOWN"] = [40], ["HOME"] = [36], ["END"] = [35],
            ["CTRL+A"] = [17, 65], ["CTRL+C"] = [17, 67], ["CTRL+V"] = [17, 86], ["CTRL+L"] = [17, 76], ["CTRL+F"] = [17, 70],
            ["ALT+LEFT"] = [18, 37], ["ALT+RIGHT"] = [18, 39]
        };
        if (!keys.TryGetValue(key.ToUpperInvariant(), out var combination)) throw new Exception("Unsupported shortcut.");
        Focus(hwnd);
        Send(combination.Select(k => Keyboard(k)).Concat(combination.Reverse().Select(k => Keyboard(k, true))).ToArray());
        return new { pressed = key };
    }
    static object TypeText(nint hwnd, string text) {
        if (text.Length > 20000) throw new Exception("Text exceeds 20,000 characters.");
        Focus(hwnd);
        foreach (char c in text) {
            if (GetForegroundWindow() != hwnd) throw new Exception("Focus changed; typing stopped.");
            Send(new Input { Type = 1, Data = new() { Key = new() { Scan = c, Flags = 4 } } }, new Input { Type = 1, Data = new() { Key = new() { Scan = c, Flags = 6 } } });
        }
        return new { typed = text.Length };
    }
    static object CloseWindow(JsonElement p) {
        var hwnd = Handle(p);
        if (GetAncestor(hwnd, 2) != hwnd) throw new Exception("Select a top-level application window from windows_list.");
        GetWindowThreadProcessId(hwnd, out var pid);
        var expectedPid = p.GetProperty("pid").GetUInt32();
        var expectedProcess = Text(p, "process");
        using var process = Process.GetProcessById((int)pid);
        if (pid != expectedPid || !string.Equals(process.ProcessName, expectedProcess, StringComparison.OrdinalIgnoreCase))
            throw new Exception("Window identity changed. List windows again before closing.");
        if (!PostMessage(hwnd, 0x0010, 0, 0)) throw new Exception("Windows blocked the close request. The target may be elevated.");
        var timer = Stopwatch.StartNew();
        while (IsWindow(hwnd) && IsWindowVisible(hwnd) && timer.ElapsedMilliseconds < 2500) Thread.Sleep(50);
        return new { closeRequested = true, windowClosed = !IsWindow(hwnd) || !IsWindowVisible(hwnd), processStillRunning = !process.HasExited,
            verify = "List windows again. If a save or confirmation dialog remains, do not discard data without permission. Closing a window may leave its tray process running." };
    }
    static string ResolveChrome() {
        var candidates = new[] {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe"),
        };
        foreach (var candidate in candidates.Distinct()) {
            if (!File.Exists(candidate)) continue;
            var version = FileVersionInfo.GetVersionInfo(candidate);
            if (version.ProductName == "Google Chrome" && version.CompanyName?.Contains("Google", StringComparison.OrdinalIgnoreCase) == true) return candidate;
        }
        throw new Exception("Google Chrome was not found in its standard installation folders. No other browser was opened.");
    }
    static object OpenApp(string app, string? url) {
        if (url != null && (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != "http" && uri.Scheme != "https"))) throw new Exception("Only HTTP(S) URLs are allowed.");
        if (url != null && app != "chrome" && app != "edge") throw new Exception("URLs are only supported for Chrome and Edge.");
        var target = app switch {
            "chrome" => ResolveChrome(), "edge" => "msedge.exe", "whatsapp" => "whatsapp:",
            "notepad" => "notepad.exe", "calculator" => "calc.exe", "explorer" => "explorer.exe",
            _ => throw new Exception("Unsupported app. Use the inspected Start menu or an approved shell command.")
        };
        var info = new ProcessStartInfo(target) { UseShellExecute = app != "chrome" };
        if (url != null) info.ArgumentList.Add(url);
          using var launched = Process.Start(info);
          if (app == "chrome") {
              // Chrome can hand the launch to an existing process. Check the foreground window's actual binary.
              var timer = Stopwatch.StartNew();
              while (timer.ElapsedMilliseconds < 5000) {
                  var hwnd = GetForegroundWindow();
                  GetWindowThreadProcessId(hwnd, out var pid);
                  if (pid != 0 && IsWindowVisible(hwnd)) {
                      try {
                          using var owner = Process.GetProcessById((int)pid);
                          if (string.Equals(owner.MainModule?.FileName, target, StringComparison.OrdinalIgnoreCase))
                              return new { launched = app, executable = target, foregroundVerified = true, hwnd = hwnd.ToString(), pid };
                      } catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception) { }
                  }
                  Thread.Sleep(100);
              }
              return new { launched = app, executable = target, foregroundVerified = false,
                  verify = "Launch requested. Chrome has not been verified in the foreground. Inspect windows before claiming success or sending input." };
          }
        return new { launched = app, executable = target, verify = "List windows to confirm the requested app opened. Do not substitute a different browser." };
    }
}

[ComImport, Guid("A5CD92FF-29BE-454C-8D04-D82879FB3F1B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IVirtualDesktopManager {
    void IsWindowOnCurrentVirtualDesktop(nint hwnd, [MarshalAs(UnmanagedType.Bool)] out bool current);
}
