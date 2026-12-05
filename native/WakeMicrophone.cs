using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

// The wake helper owns the default microphone only while Amartya AI is idle.
internal static class WakeMicrophone {
    const int Rate = 16000, Block = 320;
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format { public ushort tag, channels; public uint rate, bytesPerSecond; public ushort align, bits, extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        public IntPtr data; public uint length, recorded; public UIntPtr user;
        public uint flags, loops; public IntPtr next; public UIntPtr reserved;
    }
    [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr handle, uint id, ref Format format, IntPtr callback, IntPtr instance, uint flags);
    [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr handle, IntPtr buffer, int size);
    [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr handle, IntPtr buffer, int size);
    [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr handle, IntPtr buffer, int size);
    [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr handle);
    [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr handle);
    [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr handle);
    [DllImport("WakeNames")] static extern IntPtr OpenNames();
    [DllImport("WakeNames")] static extern int MatchName(IntPtr model, float[] samples, int count, int rate);

    sealed class Detector {
        readonly IntPtr model = OpenNames();
        readonly List<float> phrase = new List<float>();
        readonly Queue<float> preRoll = new Queue<float>();
        int quiet, duration;
        int prefixTail = -1;
        readonly double[] levels = new double[100];
        int measured;
        double noiseThreshold = 85;
        public short[] Tail = new short[0];
        public Detector() { if (model == IntPtr.Zero) throw new IOException("Wake model failed to load."); }
        public bool Accept(short[] pcm, int count) {
            double energy = 0;
            for (int i = 0; i < count; ++i) energy += (double)pcm[i] * pcm[i];
            double rms = Math.Sqrt(energy / count);
            levels[measured % levels.Length] = rms;
            measured++;
            if (measured >= levels.Length && measured % 10 == 0) {
                // The quieter fifth of the last two seconds tracks steady fans
                // and room noise without raising the gate on a single word.
                var sorted = (double[])levels.Clone();
                Array.Sort(sorted);
                noiseThreshold = Math.Max(85, Math.Min(2200, sorted[19] * 1.8));
            }
            bool speaking = rms > noiseThreshold;
            if (duration == 0 && !speaking) {
                for (int i = 0; i < count; ++i) preRoll.Enqueue(pcm[i] / 32768f);
                while (preRoll.Count > Rate / 5) preRoll.Dequeue();
                return false;
            }
            if (duration == 0) { phrase.AddRange(preRoll); preRoll.Clear(); }
            duration += count;
            if (duration <= 3 * Rate)
                for (int i = 0; i < count; ++i) phrase.Add(pcm[i] / 32768f);
            quiet = speaking ? 0 : quiet + count;
            bool ended = quiet >= Rate / 4;
            bool prefixCheck = duration == 31 * Block || duration == 48 * Block || duration == 64 * Block || duration == 80 * Block || duration == 2 * Rate || duration == 3 * Rate;
            if (!ended && !prefixCheck) return false;
            bool match = false;
            if (duration <= 3 * Rate) {
                int padding = ended ? Rate / 2 : 3 * Rate / 4;
                var samples = new float[phrase.Count + padding];
                phrase.CopyTo(samples);
                int tail = MatchName(model, samples, samples.Length, Rate) - 1;
                // A short prefix can still turn into "Hey Amanda". Wait for
                // continued speech or the complete name before committing.
                if (!ended && duration < 64 * Block) {
                    if (prefixTail < 0 && tail >= 0) prefixTail = tail;
                    return false;
                }
                if (tail < 0 && duration >= 64 * Block && duration - quiet >= Rate && prefixTail >= 0)
                    tail = prefixTail;
                match = tail >= 0;
                if (match) {
                    int start = Math.Min(tail, phrase.Count);
                    Tail = new short[phrase.Count - start];
                    for (int i = 0; i < Tail.Length; i++) Tail[i] = (short)(phrase[start + i] * 32768f);
                }
            }
            if (!ended && !match) return false;
            phrase.Clear(); duration = quiet = 0; prefixTail = -1;
            return match;
        }
    }
    static void Check(uint code) { if (code != 0) throw new IOException("Microphone error " + code); }
    static void SendAudio(short[] pcm, int count) {
        if (count <= 0) return;
        var bytes = new byte[count * 2];
        Buffer.BlockCopy(pcm, 0, bytes, 0, bytes.Length);
        Console.WriteLine("pcm:" + Convert.ToBase64String(bytes));
    }
    static void Listen(Detector detector) {
        var format = new Format { tag = 1, channels = 1, rate = Rate, bytesPerSecond = Rate * 2, align = 2, bits = 16 };
        int size = Marshal.SizeOf(typeof(Header));
        using (var ready = new AutoResetEvent(false))
        using (var stop = new ManualResetEvent(false)) {
            IntPtr device;
            Check(waveInOpen(out device, UInt32.MaxValue, ref format, ready.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, 0x50000));
            var headers = new List<IntPtr>();
            var memory = new List<IntPtr>();
            try {
                for (int i = 0; i < 24; ++i) {
                    IntPtr data = Marshal.AllocHGlobal(Block * 2), header = Marshal.AllocHGlobal(size);
                    memory.Add(data); memory.Add(header);
                    Marshal.StructureToPtr(new Header { data = data, length = Block * 2 }, header, false);
                    Check(waveInPrepareHeader(device, header, size)); headers.Add(header);
                    Check(waveInAddBuffer(device, header, size));
                }
                Check(waveInStart(device));
                new Thread(() => { Console.ReadLine(); try { stop.Set(); } catch (ObjectDisposedException) {} }) { IsBackground = true }.Start();
                Console.WriteLine("ready");
                var pcm = new short[Block];
                var waits = new WaitHandle[] { stop, ready };
                int next = 0;
                bool dictating = false;
                for (;;) {
                    int signaled = WaitHandle.WaitAny(waits, 3000);
                    if (signaled == 0) break;
                    if (signaled == WaitHandle.WaitTimeout) throw new IOException("Microphone stopped delivering audio.");
                    for (int i = 0; i < headers.Count; ++i) {
                        var ptr = headers[next];
                        var h = (Header)Marshal.PtrToStructure(ptr, typeof(Header));
                        if ((h.flags & 1) == 0) break;
                        int count = (int)h.recorded / 2;
                        Marshal.Copy(h.data, pcm, 0, count);
                        Check(waveInAddBuffer(device, ptr, size));
                        next = (next + 1) % headers.Count;
                        if (count == 0) continue;
                        if (dictating) SendAudio(pcm, count);
                        else if (detector.Accept(pcm, count)) {
                            dictating = true;
                            Console.WriteLine("wake");
                            SendAudio(detector.Tail, detector.Tail.Length);
                        }
                    }
                }
            } finally {
                waveInReset(device);
                foreach (var h in headers) waveInUnprepareHeader(device, h, size);
                waveInClose(device);
                foreach (var p in memory) Marshal.FreeHGlobal(p);
            }
        }
        Console.WriteLine("released");
    }
    // Feed standard PCM test files through the exact same gating and recognition path.
    static bool Probe(Detector detector, string file, bool streamCommand = false) {
        using (var r = new BinaryReader(File.OpenRead(file))) {
            r.BaseStream.Position = 12;
            bool found = false;
            var pcm = new short[Block];
            for (int i = 0; i < 15; ++i) detector.Accept(pcm, Block);
            while (r.BaseStream.Position + 8 <= r.BaseStream.Length) {
                string chunk = new string(r.ReadChars(4)); int length = r.ReadInt32();
                if (chunk != "data") { r.BaseStream.Seek(length + (length & 1), SeekOrigin.Current); continue; }
                for (int remaining = length / 2; remaining > 0; remaining -= Block) {
                    int n = Math.Min(remaining, Block);
                    for (int i = 0; i < n; ++i) pcm[i] = r.ReadInt16();
                    if (found && streamCommand) SendAudio(pcm, n);
                    else if (detector.Accept(pcm, n)) {
                        found = true;
                        if (streamCommand) SendAudio(detector.Tail, detector.Tail.Length);
                    }
                }
                Array.Clear(pcm, 0, pcm.Length);
                for (int i = 0; i < 30; ++i) found |= detector.Accept(pcm, Block);
                return found;
            }
            throw new IOException("PCM data missing.");
        }
    }
    static int Main(string[] args) {
        try {
            Directory.SetCurrentDirectory(AppDomain.CurrentDomain.BaseDirectory);
            var detector = new Detector();
            if (args.Length == 0) Listen(detector);
            else if (args.Length == 2 && args[0] == "--probe-command") return Probe(detector, args[1], true) ? 0 : 2;
            else foreach (var file in args) Console.WriteLine("{0}\t{1}", Probe(detector, file), Path.GetFileNameWithoutExtension(file));
            return 0;
        } catch (Exception ex) { Console.Error.WriteLine(ex.Message); Console.WriteLine("error"); return 1; }
    }
}
