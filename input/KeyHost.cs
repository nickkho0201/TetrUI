// KeyHost — помощник горизонтального управления для терминальной игры.
// Терминальный ввод в Node.js на Windows не доставляет keyup-события и имеет
// системную задержку автоповтора, поэтому KeyHost сам опрашивает физическое
// состояние стрелок ←/→ через user32!GetAsyncKeyState и формирует события:
//   left_down / left_up / left_move
//   right_down / right_up / right_move
// Задержка автоповтора настраивается командой из stdin: "delay <мс>".
// Повторяющиеся события движения выдаются только пока клавиша реально
// нажата и терминальное окно в фокусе, поэтому после отпускания инерции нет.
// Сборка: scripts\build-audio.cmd (csc из .NET Framework 4.x).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace TetrisTui
{
    internal static class KeyHost
    {
        private const int VkLeft = 0x25;
        private const int VkRight = 0x27;
        private const int DefaultDelayMs = 170;
        private const int RepeatRateMs = 50;
        private const uint Th32csSnapProcess = 0x00000002;

        private static volatile bool _running = true;
        private static volatile int _delayMs = DefaultDelayMs;
        private static HashSet<uint> _ancestorPids = new HashSet<uint>();

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct ProcessEntry32
        {
            public uint dwSize;
            public uint cntUsage;
            public uint th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public uint th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Process32FirstW(IntPtr hSnapshot, ref ProcessEntry32 lppe);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Process32NextW(IntPtr hSnapshot, ref ProcessEntry32 lppe);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr hObject);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLengthW(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("kernel32.dll")]
        private static extern IntPtr GetConsoleWindow();

        [DllImport("winmm.dll")]
        private static extern uint timeBeginPeriod(uint uPeriod);

        [DllImport("winmm.dll")]
        private static extern uint timeEndPeriod(uint uPeriod);

        private static bool IsDown(int vk)
        {
            return (GetAsyncKeyState(vk) & 0x8000) != 0;
        }

        private static HashSet<uint> BuildAncestorPids()
        {
            var result = new HashSet<uint>();
            var parents = new Dictionary<uint, uint>();
            IntPtr snapshot = CreateToolhelp32Snapshot(Th32csSnapProcess, 0);
            if (snapshot != IntPtr.Zero && snapshot != new IntPtr(-1))
            {
                try
                {
                    ProcessEntry32 entry = new ProcessEntry32();
                    entry.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry32));
                    if (Process32FirstW(snapshot, ref entry))
                    {
                        do
                        {
                            parents[entry.th32ProcessID] = entry.th32ParentProcessID;
                        } while (Process32NextW(snapshot, ref entry));
                    }
                }
                finally
                {
                    CloseHandle(snapshot);
                }
            }
            uint pid = (uint)Process.GetCurrentProcess().Id;
            for (int i = 0; i < 64 && pid != 0 && !result.Contains(pid); i++)
            {
                result.Add(pid);
                uint parent;
                if (!parents.TryGetValue(pid, out parent)) break;
                pid = parent;
            }
            return result;
        }

        private static bool IsFocused(string title)
        {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            if (fg == GetConsoleWindow()) return true;
            uint fgPid;
            GetWindowThreadProcessId(fg, out fgPid);
            if (fgPid != 0 && _ancestorPids.Contains(fgPid)) return true;
            int len = GetWindowTextLengthW(fg);
            if (len <= 0) return false;
            StringBuilder sb = new StringBuilder(len + 2);
            GetWindowTextW(fg, sb, sb.Capacity);
            string text = sb.ToString();
            return text.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static int EffectiveDelay(int delayMs)
        {
            if (delayMs < 0) delayMs = 0;
            if (delayMs == 0) return RepeatRateMs;
            return delayMs;
        }

        private static void Emit(string evt)
        {
            Console.Out.WriteLine(evt);
            Console.Out.Flush();
        }

        private static int Main(string[] args)
        {
            string title = args.Length > 0 && !string.IsNullOrEmpty(args[0]) ? args[0] : "ТЕТРИС";
            _ancestorPids = BuildAncestorPids();

            Thread watcher = new Thread(() =>
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        string trimmed = line.Trim();
                        if (trimmed.Length == 0) continue;
                        if (trimmed == "quit" || trimmed == "exit") break;
                        if (trimmed.StartsWith("delay ", StringComparison.Ordinal))
                        {
                            int value;
                            if (int.TryParse(trimmed.Substring(6).Trim(), out value))
                            {
                                if (value < 0) value = 0;
                                if (value > 10000) value = 10000;
                                _delayMs = value;
                            }
                        }
                    }
                }
                catch (Exception)
                {
                    // Закрытая труба — выходим.
                }
                _running = false;
            });
            watcher.IsBackground = true;
            watcher.Name = "TetrisKeyWatcher";
            watcher.Start();

            timeBeginPeriod(1);
            Stopwatch clock = Stopwatch.StartNew();
            bool left = false;
            bool right = false;
            int active = 0; // -1 = влево, +1 = вправо
            long activeStartedAt = 0;
            long nextRepeatAt = 0;
            bool repeated = false;
            int appliedDelay = -1;

            try
            {
                while (_running)
                {
                    long now = clock.ElapsedMilliseconds;
                    int delay = _delayMs;
                    if (delay != appliedDelay)
                    {
                        appliedDelay = delay;
                        if (active != 0 && !repeated)
                        {
                            nextRepeatAt = activeStartedAt + EffectiveDelay(delay);
                        }
                    }

                    if (!IsFocused(title))
                    {
                        // Потеря фокуса: удержание сбрасываем, но физическое
                        // состояние запоминаем молча, чтобы возврат фокуса при
                        // всё ещё зажатой стрелке не начал движение сам по себе.
                        left = IsDown(VkLeft);
                        right = IsDown(VkRight);
                        active = 0;
                        repeated = false;
                        Thread.Sleep(3);
                        continue;
                    }

                    bool leftNow = IsDown(VkLeft);
                    bool rightNow = IsDown(VkRight);

                    if (leftNow != left)
                    {
                        left = leftNow;
                        if (left)
                        {
                            Emit("left_down");
                            active = -1;
                            activeStartedAt = now;
                            nextRepeatAt = now + EffectiveDelay(delay);
                            repeated = false;
                            Emit("left_move");
                        }
                        else
                        {
                            Emit("left_up");
                            if (active == -1)
                            {
                                if (right)
                                {
                                    active = 1;
                                    activeStartedAt = now;
                                    nextRepeatAt = now + EffectiveDelay(delay);
                                    repeated = false;
                                    Emit("right_move");
                                }
                                else
                                {
                                    active = 0;
                                    repeated = false;
                                }
                            }
                        }
                    }

                    if (rightNow != right)
                    {
                        right = rightNow;
                        if (right)
                        {
                            Emit("right_down");
                            active = 1;
                            activeStartedAt = now;
                            nextRepeatAt = now + EffectiveDelay(delay);
                            repeated = false;
                            Emit("right_move");
                        }
                        else
                        {
                            Emit("right_up");
                            if (active == 1)
                            {
                                if (left)
                                {
                                    active = -1;
                                    activeStartedAt = now;
                                    nextRepeatAt = now + EffectiveDelay(delay);
                                    repeated = false;
                                    Emit("left_move");
                                }
                                else
                                {
                                    active = 0;
                                    repeated = false;
                                }
                            }
                        }
                    }

                    if (active != 0 && now >= nextRepeatAt)
                    {
                        int vk = active == -1 ? VkLeft : VkRight;
                        // Свежая проверка прямо перед выдачей повтора: если клавиша
                        // уже отпущена или фокус потерян — повтор не выдаём.
                        if (IsDown(vk) && IsFocused(title))
                        {
                            Emit(active == -1 ? "left_move" : "right_move");
                            repeated = true;
                            nextRepeatAt += RepeatRateMs;
                            if (nextRepeatAt <= now) nextRepeatAt = now + RepeatRateMs;
                        }
                        else
                        {
                            nextRepeatAt = now + 1;
                        }
                    }

                    Thread.Sleep(1);
                }
            }
            catch (Exception)
            {
                // Родитель закрыл stdout — просто выходим.
            }
            finally
            {
                timeEndPeriod(1);
            }
            return 0;
        }
    }
}
