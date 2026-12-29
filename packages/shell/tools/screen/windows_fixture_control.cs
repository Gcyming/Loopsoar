using System;
using System.Runtime.InteropServices;

namespace Loopsoar.ScreenFixture
{
    internal static class Program
    {
        private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hwnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string title);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(
            IntPtr hwnd,
            IntPtr insertAfter,
            int x,
            int y,
            int width,
            int height,
            uint flags
        );

        private static int Main(string[] args)
        {
            if (args.Length >= 3 && args[0] == "topmost")
            {
                IntPtr window = FindWindow(null, args[1]);
                if (window == IntPtr.Zero) return 3;
                IntPtr after = args[2] == "off" ? new IntPtr(-2) : new IntPtr(-1);
                return SetWindowPos(
                    window,
                    after,
                    0,
                    0,
                    0,
                    0,
                    0x0001 | 0x0002 | 0x0010
                ) ? 0 : 4;
            }
            if (args.Length < 6 || args[0] != "move") return 2;
            uint processId;
            int x;
            int y;
            int width;
            int height;
            if (!uint.TryParse(args[1], out processId) ||
                !int.TryParse(args[2], out x) ||
                !int.TryParse(args[3], out y) ||
                !int.TryParse(args[4], out width) ||
                !int.TryParse(args[5], out height)) return 2;
            IntPtr target = IntPtr.Zero;
            EnumWindows(delegate(IntPtr hwnd, IntPtr ignored)
            {
                uint owner;
                GetWindowThreadProcessId(hwnd, out owner);
                if (owner == processId && IsWindowVisible(hwnd))
                {
                    target = hwnd;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            if (target == IntPtr.Zero) return 3;
            return SetWindowPos(target, IntPtr.Zero, x, y, width, height, 0x0004 | 0x0010) ? 0 : 4;
        }
    }
}
