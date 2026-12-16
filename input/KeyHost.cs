// KeyHost — маленький помощник для отслеживания отпускания стрелок ←/→.
// Терминальный ввод в Node.js на Windows не доставляет keyup-события,
// поэтому опрашиваем состояние клавиш через user32!GetAsyncKeyState и
// пишем в stdout строки "left 1/0" и "right 1/0".
// Сборка: scripts\build-audio.cmd (csc из .NET Framework 4.x).

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace TetrisTui
{
    internal static class KeyHost
    {
        private const int VkLeft = 0x25;
        private const int VkRight = 0x27;
        private static volatile bool _running = true;

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int vKey);

        private static bool IsDown(int vk)
        {
            return (GetAsyncKeyState(vk) & 0x8000) != 0;
        }

        private static void Report(string name, bool down)
        {
            Console.Out.WriteLine(name + (down ? " 1" : " 0"));
            Console.Out.Flush();
        }

        private static int Main()
        {
            Thread watcher = new Thread(() =>
            {
                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        if (line.Trim() == "quit") break;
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

            bool left = false;
            bool right = false;
            try
            {
                while (_running)
                {
                    bool nextLeft = IsDown(VkLeft);
                    bool nextRight = IsDown(VkRight);
                    if (nextLeft != left)
                    {
                        left = nextLeft;
                        Report("left", left);
                    }
                    if (nextRight != right)
                    {
                        right = nextRight;
                        Report("right", right);
                    }
                    Thread.Sleep(8);
                }
            }
            catch (Exception)
            {
                // Родитель закрыл stdout — просто выходим.
            }
            return 0;
        }
    }
}
