using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

internal static class Program {
  private const int WH_KEYBOARD_LL = 13;
  private const int WH_MOUSE_LL = 14;
  private const int WM_MOUSEMOVE = 0x0200;
  private const int WM_MOUSEWHEEL = 0x020A;
  private const int WM_MOUSEHWHEEL = 0x020E;
  private const int LLKHF_INJECTED = 0x10;
  private const int LLMHF_INJECTED = 0x01;

  private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  private struct Point {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KeyboardHookData {
    public uint VkCode;
    public uint ScanCode;
    public uint Flags;
    public uint Time;
    public UIntPtr ExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MouseHookData {
    public Point Point;
    public uint MouseData;
    public uint Flags;
    public uint Time;
    public UIntPtr ExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct Message {
    public IntPtr Hwnd;
    public uint MessageId;
    public UIntPtr WParam;
    public IntPtr LParam;
    public uint Time;
    public Point Point;
    public uint Private;
  }

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, HookProc callback, IntPtr module, uint threadId);

  [DllImport("user32.dll")]
  private static extern bool UnhookWindowsHookEx(IntPtr hook);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hook, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  private static extern IntPtr GetModuleHandle(string moduleName);

  [DllImport("user32.dll")]
  private static extern int GetMessage(out Message message, IntPtr hwnd, uint min, uint max);

  [DllImport("user32.dll")]
  private static extern bool TranslateMessage(ref Message message);

  [DllImport("user32.dll")]
  private static extern IntPtr DispatchMessage(ref Message message);

  private static uint _parentPid;
  private static int _lastMouseMove;
  private static HookProc _keyboardProc;
  private static HookProc _mouseProc;

  private static bool ForegroundBelongsToParent() {
    IntPtr foreground = GetForegroundWindow();
    if (foreground == IntPtr.Zero) return false;
    uint pid;
    GetWindowThreadProcessId(foreground, out pid);
    return pid == _parentPid;
  }

  private static void Emit(string kind) {
    Console.WriteLine(kind);
    Console.Out.Flush();
  }

  private static IntPtr KeyboardCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      KeyboardHookData data = Marshal.PtrToStructure<KeyboardHookData>(lParam);
      if ((data.Flags & LLKHF_INJECTED) == 0 && ForegroundBelongsToParent()) {
        Emit("keyboard");
      }
    }
    return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
  }

  private static IntPtr MouseCallback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      MouseHookData data = Marshal.PtrToStructure<MouseHookData>(lParam);
      if ((data.Flags & LLMHF_INJECTED) == 0 && ForegroundBelongsToParent()) {
        int message = unchecked((int)wParam.ToInt64());
        if (message == WM_MOUSEMOVE) {
          int now = Environment.TickCount;
          if (unchecked(now - _lastMouseMove) >= 50) {
            _lastMouseMove = now;
            Emit("mouse");
          }
        } else if (message == WM_MOUSEWHEEL || message == WM_MOUSEHWHEEL) {
          Emit("wheel");
        } else {
          Emit("mouse");
        }
      }
    }
    return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
  }

  private static bool TryParseParent(string[] args, out uint pid) {
    pid = 0;
    for (int i = 0; i + 1 < args.Length; i += 1) {
      if (args[i] == "--parent-pid") return uint.TryParse(args[i + 1], out pid) && pid != 0;
    }
    return false;
  }

  private static int Main(string[] args) {
    if (!TryParseParent(args, out _parentPid)) return 2;
    try {
      Process parent = Process.GetProcessById((int)_parentPid);
      Thread watchdog = new Thread(() => {
        try {
          parent.WaitForExit();
        } catch {
          // Parent already exited.
        }
        Environment.Exit(0);
      });
      watchdog.IsBackground = true;
      watchdog.Start();
    } catch {
      return 2;
    }

    _keyboardProc = KeyboardCallback;
    _mouseProc = MouseCallback;
    IntPtr keyboard = SetWindowsHookEx(WH_KEYBOARD_LL, _keyboardProc, GetModuleHandle(null), 0);
    IntPtr mouse = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, GetModuleHandle(null), 0);
    if (keyboard == IntPtr.Zero || mouse == IntPtr.Zero) {
      if (keyboard != IntPtr.Zero) UnhookWindowsHookEx(keyboard);
      if (mouse != IntPtr.Zero) UnhookWindowsHookEx(mouse);
      return 3;
    }

    Message message;
    while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
      TranslateMessage(ref message);
      DispatchMessage(ref message);
    }
    UnhookWindowsHookEx(keyboard);
    UnhookWindowsHookEx(mouse);
    return 0;
  }
}
