using System.Runtime.InteropServices;

// Emits only a fixed activation event; never stores or forwards typed keys.
static class VoiceShortcut
{
    delegate nint HookProc(int code, nint message, nint data);
    [DllImport("user32.dll", SetLastError = true)] static extern nint SetWindowsHookEx(int id, HookProc callback, nint module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(nint hook);
    [DllImport("user32.dll")] static extern nint CallNextHookEx(nint hook, int code, nint message, nint data);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandle(string? module);
    [StructLayout(LayoutKind.Sequential)] struct KeyEvent { public uint Key, Scan, Flags, Time; public nuint Extra; }
    static nint hook;
    const uint LeftControl = 0xA2, RightControl = 0xA3, LeftWin = 0x5B, RightWin = 0x5C;
    static readonly Chord chord = new();
    sealed class Chord
    {
        int held;
        bool paired, cancelled;
        public bool Update(uint key, bool up, bool otherHeld = false)
        {
            int bit = key switch { LeftControl => 1, RightControl => 2, LeftWin => 4, RightWin => 8, _ => 0 };
            if (bit == 0) {
                if (!up && held != 0) cancelled = true;
                return false;
            }
            if (!up) {
                if ((held & bit) != 0) return false;
                if (paired || otherHeld) cancelled = true;
                held |= bit;
                paired |= (held & 3) != 0 && (held & 12) != 0;
                return false;
            }
            if ((held & bit) == 0) return false;
            held &= ~bit;
            if (held != 0) return false;
            bool activate = paired && !cancelled;
            paired = cancelled = false;
            return activate;
        }
    }
    static bool OtherKeyHeld()
    {
        for (int vk = 1; vk < 255; vk++) {
            if (vk is 0x11 or (int)LeftControl or (int)RightControl or (int)LeftWin or (int)RightWin) continue;
            if (GetAsyncKeyState(vk) < 0) return true;
        }
        return false;
    }
    static readonly HookProc callback = OnKey;
    static nint OnKey(int code, nint message, nint data)
    {
        if (code >= 0) {
            var key = Marshal.PtrToStructure<KeyEvent>(data);
            if ((key.Flags & 0x10) == 0) {
                bool up = (key.Flags & 0x80) != 0;
                bool modifier = key.Key is LeftControl or RightControl or LeftWin or RightWin;
                if (chord.Update(key.Key, up, modifier && !up && OtherKeyHeld())) Console.WriteLine("voice");
            }
        }
        return CallNextHookEx(hook, code, message, data);
    }
    public static void SelfTest()
    {
        // Positive keys are presses; negative keys are releases. Run the same state machine as the hook.
        static void Check(int expected, params int[] events) {
            var state = new Chord();
            int count = events.Count(k => state.Update((uint)Math.Abs(k), k < 0));
            if (count != expected) throw new Exception("Unexpected shortcut count: " + count);
        }
        Check(1, 162, 91, 91, -91, -162);
        Check(1, 92, 163, -92, -163);
        Check(0, 162, 65, -65, -162);             // Select all
        Check(0, 91, -91, 162, -162);             // Separate taps
        Check(0, 162, 91, 39, -39, -91, -162);    // Virtual desktop switch
        Check(0, 162, 91, -162, 68, -68, -91);    // Third key during release
        Check(0, 162, 16, 91, -16, -91, -162);
        Check(2, 162, 91, -91, -162, 91, 162, -162, -91);
        var held = new Chord();
        held.Update(LeftWin, false, true); held.Update(RightControl, false);
        held.Update(LeftWin, true);
        if (held.Update(RightControl, true)) throw new Exception("Held key triggered a shortcut.");
        Console.WriteLine("shortcut-test-ok");
    }
    public static void Run()
    {
        hook = SetWindowsHookEx(13, callback, GetModuleHandle(null), 0);
        if (hook == 0) { Console.WriteLine("error"); return; }
        // Parent owns stdin. If Amar exits or crashes, this helper exits too.
        _ = Task.Run(() => { Console.In.ReadToEnd(); Environment.Exit(0); });
        Console.WriteLine("ready");
        try { System.Windows.Forms.Application.Run(); }
        finally { UnhookWindowsHookEx(hook); }
    }
}
