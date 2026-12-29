using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace Loopsoar.Screen
{
    internal sealed class WindowTarget
    {
        public string Token;
        public IntPtr Hwnd;
        public uint ProcessId;
        public long ProcessBirth;
        public string ProcessName;
        public string Title;
        public Native.RECT Rect;
        public Native.RECT RawRect;
        public bool AutomationWarmAttempted;
    }

    internal sealed class UiaControl
    {
        public string Ref;
        public AutomationElement Element;
        public string Role;
        public string Name;
        public int X;
        public int Y;
        public int Width;
        public int Height;
        public bool Enabled;
        public bool Focused;
        public bool Password;
        public string AutomationId;
        public string Identity;
    }

    internal sealed class ScreenSession
    {
        public string WindowId;
        public WindowTarget Target;
        public int Epoch;
        public Native.RECT Rect;
        public int VirtualX;
        public int VirtualY;
        public int VirtualWidth;
        public int VirtualHeight;
        public int Monitors;
        public Dictionary<string, UiaControl> Controls = new Dictionary<string, UiaControl>();
        public HashSet<string> ActionIds = new HashSet<string>();
        public bool Revoked;
        public bool WatchInput;
        public IntPtr LastInputHandle = IntPtr.Zero;
    }

    internal static class FrameIo
    {
        public const int MaxFrameBytes = 8388608;
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer
        {
            MaxJsonLength = MaxFrameBytes
        };
        private static readonly object WriteLock = new object();

        public static byte[] ReadFrame(Stream input)
        {
            byte[] header = ReadExact(input, 4, true);
            if (header == null) return null;
            uint length = (uint)(header[0] | (header[1] << 8) | (header[2] << 16) | (header[3] << 24));
            if (length == 0 || length > MaxFrameBytes)
                throw new InvalidDataException("WINDOWS_FRAME_TOO_LARGE");
            return ReadExact(input, (int)length, false);
        }

        private static byte[] ReadExact(Stream input, int length, bool allowEof)
        {
            byte[] buffer = new byte[length];
            int read = 0;
            while (read < length)
            {
                int count = input.Read(buffer, read, length - read);
                if (count <= 0)
                {
                    if (allowEof && read == 0) return null;
                    throw new EndOfStreamException("WINDOWS_FRAME_TRUNCATED");
                }
                read += count;
            }
            return buffer;
        }

        public static IDictionary<string, object> Decode(byte[] bytes)
        {
            object raw = Json.DeserializeObject(Encoding.UTF8.GetString(bytes));
            IDictionary<string, object> value = raw as IDictionary<string, object>;
            if (value == null) throw new InvalidDataException("WINDOWS_FRAME_INVALID");
            return value;
        }

        public static void Write(Stream output, object value)
        {
            byte[] payload = Encoding.UTF8.GetBytes(Json.Serialize(value));
            if (payload.Length == 0 || payload.Length > MaxFrameBytes)
                throw new InvalidDataException("WINDOWS_FRAME_TOO_LARGE");
            byte[] header = new byte[]
            {
                (byte)(payload.Length & 0xff),
                (byte)((payload.Length >> 8) & 0xff),
                (byte)((payload.Length >> 16) & 0xff),
                (byte)((payload.Length >> 24) & 0xff)
            };
            lock (WriteLock)
            {
                output.Write(header, 0, 4);
                output.Write(payload, 0, payload.Length);
                output.Flush();
            }
        }
    }

    internal sealed partial class WindowsAgent
    {
        private readonly object sync = new object();
        private readonly Stream input;
        private readonly Stream output;
        private readonly Dictionary<string, WindowTarget> targets = new Dictionary<string, WindowTarget>();
        private readonly uint mainThreadId;
        private ScreenSession active;
        private int tokenSerial;
        private bool closing;
        private IntPtr mouseHook;
        private IntPtr keyboardHook;
        private Native.HookProc mouseProc;
        private Native.HookProc keyboardProc;
        private int parentPid;

        private static readonly Regex SensitivePattern = new Regex(
            @"password|passwd|passcode|one[-_\s]?time|\botp\b|2fa|verification[-_\s]?code|security[-_\s]?code|cvv|cvc|credit[-_\s]?card|card[-_\s]?number|银行卡|信用卡|身份证|验证码|密码|密钥|secret|api[-_\s]?key|access[-_\s]?token",
            RegexOptions.IgnoreCase | RegexOptions.Compiled
        );

        public WindowsAgent(Stream input, Stream output, int parentPid)
        {
            this.input = input;
            this.output = output;
            this.parentPid = parentPid;
            mainThreadId = Native.GetCurrentThreadId();
        }

        public void Start()
        {
            mouseProc = MouseHook;
            keyboardProc = KeyboardHook;
            IntPtr module = Native.GetModuleHandle(null);
            keyboardHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, keyboardProc, module, 0);
            mouseHook = Native.SetWindowsHookEx(Native.WH_MOUSE_LL, mouseProc, module, 0);
            if (keyboardHook == IntPtr.Zero || mouseHook == IntPtr.Zero)
                throw new InvalidOperationException("HOOK_UNAVAILABLE");
            Thread reader = new Thread(ReadLoop);
            reader.IsBackground = true;
            reader.Name = "windows-agent-protocol";
            reader.Start();
            if (parentPid > 0)
            {
                Thread watchdog = new Thread(ParentWatchdog);
                watchdog.IsBackground = true;
                watchdog.Name = "windows-agent-parent";
                watchdog.Start();
            }
        }

        public void RunMessageLoop()
        {
            Native.MSG message;
            while (!closing)
            {
                int result = Native.GetMessage(out message, IntPtr.Zero, 0, 0);
                if (result <= 0) break;
                Native.TranslateMessage(ref message);
                Native.DispatchMessage(ref message);
            }
            Cleanup();
        }

        private void ParentWatchdog()
        {
            while (!closing)
            {
                try
                {
                    Process parent = Process.GetProcessById(parentPid);
                    if (parent.HasExited) break;
                }
                catch
                {
                    break;
                }
                Thread.Sleep(500);
            }
            if (!closing) RequestClose("PARENT_EXITED");
        }

        private void ReadLoop()
        {
            try
            {
                while (!closing)
                {
                    byte[] bytes = FrameIo.ReadFrame(input);
                    if (bytes == null) break;
                    IDictionary<string, object> request = FrameIo.Decode(bytes);
                    object id;
                    request.TryGetValue("id", out id);
                    try
                    {
                        IDictionary<string, object> response = Handle(request);
                        response["id"] = id;
                        FrameIo.Write(output, response);
                    }
                    catch (Exception error)
                    {
                        FrameIo.Write(output, Error(id, error.Message));
                    }
                }
            }
            catch (Exception error)
            {
                try
                {
                    FrameIo.Write(output, Error(null, error.Message));
                }
                catch { }
            }
            RequestClose("PROTOCOL_CLOSED");
        }

        private static Dictionary<string, object> Error(object id, string code)
        {
            return new Dictionary<string, object>
            {
                { "id", id },
                { "ok", false },
                { "error", string.IsNullOrEmpty(code) ? "WINDOWS_ERROR" : code }
            };
        }

        private IDictionary<string, object> Handle(IDictionary<string, object> request)
        {
            string op = GetString(request, "op");
            if (op == "hello")
            {
                return Ok(new Dictionary<string, object>
                {
                    { "version", 1 },
                    { "capabilities", new string[] { "pick", "observe", "resolve", "act", "cancel", "release" } },
                    { "dpiAwareness", DpiAwarenessLabel() }
                });
            }
            if (op == "pick") return Pick();
            if (op == "observe") return Observe(request);
            if (op == "resolve") return Resolve(request);
            if (op == "act") return Act(request);
            if (op == "cancel")
            {
                Revoke("cancelled");
                return Ok(new Dictionary<string, object>());
            }
            if (op == "release")
            {
                ReleaseAll();
                return Ok(new Dictionary<string, object>());
            }
            if (op == "close")
            {
                ReleaseAll();
                RequestClose("closed");
                return Ok(new Dictionary<string, object>());
            }
            throw new InvalidOperationException("WINDOWS_UNKNOWN_OP");
        }

        private static Dictionary<string, object> Ok(Dictionary<string, object> body)
        {
            body["ok"] = true;
            return body;
        }

        private IDictionary<string, object> Pick()
        {
            List<WindowTarget> windows = ListWindows();
            List<object> candidates = new List<object>();
            lock (sync)
            {
                targets.Clear();
                foreach (WindowTarget target in windows)
                {
                    targets[target.Token] = target;
                    candidates.Add(new Dictionary<string, object>
                    {
                        { "id", target.Token },
                        { "label", SafeText(target.ProcessName, 24) + " · " + SafeText(target.Title, 40) },
                        { "process", target.ProcessName },
                        { "title", SafeText(target.Title, 80) },
                        { "width", target.Rect.Right - target.Rect.Left },
                        { "height", target.Rect.Bottom - target.Rect.Top }
                    });
                }
            }
            return Ok(new Dictionary<string, object> { { "windows", candidates } });
        }

        private List<WindowTarget> ListWindows()
        {
            List<WindowTarget> found = new List<WindowTarget>();
            uint ownPid = (uint)Process.GetCurrentProcess().Id;
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                try
                {
                    if (!Native.IsWindowVisible(hwnd) || Native.IsIconic(hwnd)) return true;
                    int exStyle = Native.GetWindowLong(hwnd, Native.GWL_EXSTYLE);
                    if ((exStyle & Native.WS_EX_TOOLWINDOW) != 0) return true;
                    if (Native.GetWindowTextLength(hwnd) <= 0) return true;
                    uint pid;
                    Native.GetWindowThreadProcessId(hwnd, out pid);
                    if (pid == 0 || pid == ownPid || pid == (uint)parentPid) return true;
                    Native.RECT raw;
                    if (!Native.GetWindowRect(hwnd, out raw) || IsCloaked(hwnd)) return true;
                    Native.RECT rect = VisibleWindowRect(hwnd, raw);
                    if (rect.Right - rect.Left < 240 || rect.Bottom - rect.Top < 160) return true;
                    if (rect.Right <= 0 || rect.Bottom <= 0 ||
                        rect.Left >= Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN)) return true;
                    Process process = Process.GetProcessById((int)pid);
                    StringBuilder title = new StringBuilder(256);
                    Native.GetWindowText(hwnd, title, title.Capacity);
                    WindowTarget target = new WindowTarget
                    {
                        Token = "w" + (++tokenSerial).ToString(),
                        Hwnd = hwnd,
                        ProcessId = pid,
                        ProcessBirth = process.StartTime.ToUniversalTime().Ticks,
                        ProcessName = process.ProcessName,
                        Title = title.ToString(),
                        Rect = rect,
                        RawRect = raw
                    };
                    found.Add(target);
                }
                catch { }
                return found.Count < 40;
            }, IntPtr.Zero);
            found.Sort(delegate(WindowTarget a, WindowTarget b)
            {
                int byProcess = string.Compare(a.ProcessName, b.ProcessName, StringComparison.OrdinalIgnoreCase);
                return byProcess != 0 ? byProcess : string.Compare(a.Title, b.Title, StringComparison.OrdinalIgnoreCase);
            });
            if (found.Count > 24) found.RemoveRange(24, found.Count - 24);
            return found;
        }

        private WindowTarget TargetFor(IDictionary<string, object> request)
        {
            string id = GetString(request, "windowId");
            WindowTarget target;
            lock (sync)
            {
                if (!targets.TryGetValue(id, out target)) throw new InvalidOperationException("WINDOW_NOT_FOUND");
            }
            return target;
        }

        private bool ValidateTarget(WindowTarget target)
        {
            if (!ValidateIdentity(target)) return false;
            Native.RECT current;
            Native.RECT raw;
            if (!Native.GetWindowRect(target.Hwnd, out raw)) return false;
            current = VisibleWindowRect(target.Hwnd, raw);
            return SameRect(current, target.Rect);
        }

        private bool ValidateIdentity(WindowTarget target)
        {
            if (target == null || !Native.IsWindow(target.Hwnd) || !Native.IsWindowVisible(target.Hwnd) ||
                Native.IsIconic(target.Hwnd) || IsCloaked(target.Hwnd)) return false;
            uint pid;
            Native.GetWindowThreadProcessId(target.Hwnd, out pid);
            if (pid != target.ProcessId) return false;
            try
            {
                Process process = Process.GetProcessById((int)pid);
                if (process.StartTime.ToUniversalTime().Ticks != target.ProcessBirth) return false;
            }
            catch { return false; }
            return true;
        }

        private void RefreshTargetRect(WindowTarget target)
        {
            if (!ValidateIdentity(target)) throw new InvalidOperationException("WINDOW_CHANGED");
            Native.RECT raw;
            if (!Native.GetWindowRect(target.Hwnd, out raw))
                throw new InvalidOperationException("WINDOW_CHANGED");
            target.RawRect = raw;
            target.Rect = VisibleWindowRect(target.Hwnd, raw);
        }

        private IDictionary<string, object> Observe(IDictionary<string, object> request)
        {
            WindowTarget target = TargetFor(request);
            int epoch = GetInt(request, "epoch", 0);
            if (epoch <= 0) throw new InvalidOperationException("WINDOW_CHANGED");
            RefreshTargetRect(target);
            EnsureVisibleTarget(target);

            if (IsChromiumTarget(target) && !target.AutomationWarmAttempted)
            {
                target.AutomationWarmAttempted = true;
                List<UiaControl> warmControls;
                List<Native.RECT> warmMasks;
                for (int attempt = 0; attempt < 5; attempt++)
                {
                    ReadAutomation(target, out warmControls, out warmMasks);
                    if (!NeedsAutomationWarmup(target, warmControls)) break;
                    if (attempt < 4) Thread.Sleep(70);
                }
            }

            Bitmap raw = CaptureWindow(target);
            List<UiaControl> controls;
            List<Native.RECT> masks;
            bool uiaComplete = ReadAutomation(target, out controls, out masks);
            if (uiaComplete && NeedsAutomationWarmup(target, controls)) uiaComplete = false;
            if (!uiaComplete)
            {
                controls.Clear();
                masks.Clear();
                masks.Add(new Native.RECT { Left = 0, Top = 0, Right = target.Rect.Right - target.Rect.Left, Bottom = target.Rect.Bottom - target.Rect.Top });
            }
            if (!ValidateTarget(target))
            {
                raw.Dispose();
                throw new InvalidOperationException("WINDOW_CHANGED");
            }
            ApplyMasks(raw, masks, target, !uiaComplete);

            int physicalWidth = raw.Width;
            int physicalHeight = raw.Height;
            byte[] jpeg;
            int imageWidth;
            int imageHeight;
            EncodeJpeg(raw, out jpeg, out imageWidth, out imageHeight);
            raw.Dispose();

            ScreenSession session = new ScreenSession();
            session.WindowId = target.Token;
            session.Target = target;
            session.Epoch = epoch;
            session.Rect = target.Rect;
            session.VirtualX = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
            session.VirtualY = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            session.VirtualWidth = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
            session.VirtualHeight = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
            session.Monitors = Native.GetSystemMetrics(Native.SM_CMONITORS);
            session.WatchInput = GetBool(request, "watchInput", true);
            session.Controls.Clear();
            foreach (UiaControl control in controls) session.Controls[control.Ref] = control;
            ReleaseAll();
            lock (sync) active = session;

            List<object> wireControls = new List<object>();
            foreach (UiaControl control in controls)
            {
                wireControls.Add(new Dictionary<string, object>
                {
                    { "ref", control.Ref },
                    { "role", control.Role },
                    { "name", SafeText(control.Name, 80) },
                    { "x", control.X },
                    { "y", control.Y },
                    { "width", control.Width },
                    { "height", control.Height },
                    { "enabled", control.Enabled },
                    { "focused", control.Focused }
                });
            }
            return Ok(new Dictionary<string, object>
            {
                { "windowId", target.Token },
                { "epoch", epoch },
                { "image", Convert.ToBase64String(jpeg) },
                { "width", imageWidth },
                { "height", imageHeight },
                { "physicalWidth", physicalWidth },
                { "physicalHeight", physicalHeight },
                { "rect", RectObject(target.Rect) },
                { "title", SafeText(target.Title, 100) },
                { "processName", target.ProcessName },
                { "processId", target.ProcessId },
                { "processBirth", target.ProcessBirth.ToString(CultureInfo.InvariantCulture) },
                { "topology", unchecked(session.VirtualX * 73856093 ^ session.VirtualY * 19349663 ^ session.VirtualWidth * 83492791 ^ session.VirtualHeight * 297121507 ^ session.Monitors) },
                { "uiaComplete", uiaComplete },
                { "masked", masks.Count > 0 || !uiaComplete },
                { "dpiAwareness", DpiAwarenessLabel() },
                { "controls", wireControls }
            });
        }

        private void EnsureVisibleTarget(WindowTarget target)
        {
            Native.POINT center = new Native.POINT
            {
                X = (target.Rect.Left + target.Rect.Right) / 2,
                Y = (target.Rect.Top + target.Rect.Bottom) / 2
            };
            if (TopInteractiveWindowAt(center) != target.Hwnd)
                throw new InvalidOperationException("WINDOW_NOT_VISIBLE");
        }

        private Bitmap CaptureWindow(WindowTarget target)
        {
            int width = target.Rect.Right - target.Rect.Left;
            int height = target.Rect.Bottom - target.Rect.Top;
            if (width <= 0 || height <= 0 || width > 10000 || height > 10000)
                throw new InvalidOperationException("WINDOW_SIZE");
            Native.RECT rawRect;
            if (!Native.GetWindowRect(target.Hwnd, out rawRect))
                throw new InvalidOperationException("WINDOW_CHANGED");
            int rawWidth = rawRect.Right - rawRect.Left;
            int rawHeight = rawRect.Bottom - rawRect.Top;
            if (rawWidth <= 0 || rawHeight <= 0 || rawWidth > 12000 || rawHeight > 12000)
                throw new InvalidOperationException("WINDOW_SIZE");
            double captureScale = TargetCaptureScale(target.Hwnd);
            int stageWidth = Math.Max(1, (int)Math.Round(rawWidth / captureScale));
            int stageHeight = Math.Max(1, (int)Math.Round(rawHeight / captureScale));
            Bitmap printed = new Bitmap(stageWidth, stageHeight, PixelFormat.Format24bppRgb);
            using (Graphics graphics = Graphics.FromImage(printed))
            {
                graphics.Clear(Color.FromArgb(17, 24, 39));
                IntPtr hdc = graphics.GetHdc();
                bool ok;
                try
                {
                    ok = Native.PrintWindow(target.Hwnd, hdc, 2);
                }
                finally
                {
                    graphics.ReleaseHdc(hdc);
                }
                if (!ok)
                {
                    printed.Dispose();
                    return CaptureScreenRect(target);
                }
            }
            if (MostlyBlack(printed))
            {
                printed.Dispose();
                if (Native.GetAncestor(Native.GetForegroundWindow(), Native.GA_ROOT) != target.Hwnd)
                    throw new InvalidOperationException("CAPTURE_BLACK");
                return CaptureScreenRect(target);
            }
            Bitmap raw;
            if (printed.Width == rawWidth && printed.Height == rawHeight)
            {
                raw = printed;
            }
            else
            {
                raw = new Bitmap(rawWidth, rawHeight, PixelFormat.Format24bppRgb);
                using (Graphics graphics = Graphics.FromImage(raw))
                {
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.SmoothingMode = SmoothingMode.HighQuality;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.DrawImage(printed, 0, 0, rawWidth, rawHeight);
                }
                printed.Dispose();
            }
            int offsetX = target.Rect.Left - rawRect.Left;
            int offsetY = target.Rect.Top - rawRect.Top;
            if (offsetX < 0 || offsetY < 0 || offsetX + width > raw.Width || offsetY + height > raw.Height)
            {
                raw.Dispose();
                return CaptureScreenRect(target);
            }
            try
            {
                Bitmap visible = raw.Clone(
                    new Rectangle(offsetX, offsetY, width, height),
                    PixelFormat.Format24bppRgb
                );
                raw.Dispose();
                return visible;
            }
            catch
            {
                raw.Dispose();
                return CaptureScreenRect(target);
            }
        }

        private Bitmap CaptureScreenRect(WindowTarget target)
        {
            if (Native.GetAncestor(Native.GetForegroundWindow(), Native.GA_ROOT) != target.Hwnd)
                throw new InvalidOperationException("CAPTURE_FAILED");
            int width = target.Rect.Right - target.Rect.Left;
            int height = target.Rect.Bottom - target.Rect.Top;
            Bitmap copy = new Bitmap(width, height, PixelFormat.Format24bppRgb);
            using (Graphics graphics = Graphics.FromImage(copy))
            {
                graphics.CopyFromScreen(
                    target.Rect.Left,
                    target.Rect.Top,
                    0,
                    0,
                    new Size(width, height),
                    CopyPixelOperation.SourceCopy
                );
            }
            return copy;
        }

        private static bool MostlyBlack(Bitmap bitmap)
        {
            long total = 0;
            int count = 0;
            int stepX = Math.Max(1, bitmap.Width / 12);
            int stepY = Math.Max(1, bitmap.Height / 8);
            for (int y = stepY / 2; y < bitmap.Height; y += stepY)
            {
                for (int x = stepX / 2; x < bitmap.Width; x += stepX)
                {
                    Color color = bitmap.GetPixel(x, y);
                    total += color.R + color.G + color.B;
                    count++;
                }
            }
            return count == 0 || total / (count * 3) < 6;
        }

        private bool ReadAutomation(WindowTarget target, out List<UiaControl> controls, out List<Native.RECT> masks)
        {
            controls = new List<UiaControl>();
            masks = new List<Native.RECT>();
            int refSerial = 0;
            try
            {
                AutomationElement root = AutomationElement.FromHandle(target.Hwnd);
                if (root == null) return false;
                Queue<KeyValuePair<AutomationElement, int>> queue = new Queue<KeyValuePair<AutomationElement, int>>();
                queue.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));
                int visited = 0;
                while (queue.Count > 0 && visited < 320 && controls.Count < 100)
                {
                    KeyValuePair<AutomationElement, int> current = queue.Dequeue();
                    visited++;
                    try
                    {
                        AutomationElement element = current.Key;
                        AutomationElement.AutomationElementInformation info = element.Current;
                        System.Windows.Rect bounds = info.BoundingRectangle;
                        bool password = info.IsPassword;
                        string descriptor = (info.Name ?? "") + " " + (info.AutomationId ?? "") + " " + info.ControlType.ProgrammaticName;
                        bool sensitive = password || SensitivePattern.IsMatch(descriptor);
                        if (sensitive && !bounds.IsEmpty)
                        {
                            Native.RECT mask = LocalRect(bounds, target.Rect);
                            if (mask.Right <= mask.Left || mask.Bottom <= mask.Top) return false;
                            masks.Add(mask);
                        }
                        else if (!bounds.IsEmpty && !info.IsOffscreen && bounds.Width >= 1 && bounds.Height >= 1)
                        {
                            Native.RECT local = LocalRect(bounds, target.Rect);
                            if (local.Right > local.Left && local.Bottom > local.Top)
                            {
                                int x = Math.Max(0, Math.Min(target.Rect.Right - target.Rect.Left, local.Left));
                                int y = Math.Max(0, Math.Min(target.Rect.Bottom - target.Rect.Top, local.Top));
                                int right = Math.Max(x, Math.Min(target.Rect.Right - target.Rect.Left, local.Right));
                                int bottom = Math.Max(y, Math.Min(target.Rect.Bottom - target.Rect.Top, local.Bottom));
                                if (right > x && bottom > y && controls.Count < 80)
                                {
                                    refSerial++;
                                    controls.Add(new UiaControl
                                    {
                                        Ref = "#w" + refSerial,
                                        Element = element,
                                        Role = RoleName(info.ControlType),
                                        Name = SafeText(info.Name, 80),
                                        X = x,
                                        Y = y,
                                        Width = right - x,
                                        Height = bottom - y,
                                        Enabled = info.IsEnabled,
                                        Focused = info.HasKeyboardFocus,
                                        Password = password,
                                        AutomationId = SafeText(info.AutomationId, 80),
                                        Identity = ElementIdentity(element, info)
                                    });
                                }
                            }
                        }
                        if (current.Value < 12)
                        {
                            TreeWalker walker = TreeWalker.ControlViewWalker;
                            AutomationElement child = walker.GetFirstChild(element);
                            int childCount = 0;
                            while (child != null && childCount < 70 && visited + queue.Count < 420)
                            {
                                queue.Enqueue(new KeyValuePair<AutomationElement, int>(child, current.Value + 1));
                                child = walker.GetNextSibling(child);
                                childCount++;
                            }
                        }
                    }
                    catch { }
                }
                return true;
            }
            catch
            {
                return false;
            }
        }

        private bool IsChromiumTarget(WindowTarget target)
        {
            StringBuilder className = new StringBuilder(128);
            if (Native.GetClassName(target.Hwnd, className, className.Capacity) <= 0 ||
                !className.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal))
                return false;
            return true;
        }

        private bool NeedsAutomationWarmup(WindowTarget target, List<UiaControl> controls)
        {
            if (!IsChromiumTarget(target)) return false;
            foreach (UiaControl control in controls)
            {
                if (control.Role == "document") return false;
            }
            return true;
        }

        private static Native.RECT LocalRect(System.Windows.Rect bounds, Native.RECT window)
        {
            return new Native.RECT
            {
                Left = (int)Math.Floor(bounds.Left - window.Left),
                Top = (int)Math.Floor(bounds.Top - window.Top),
                Right = (int)Math.Ceiling(bounds.Right - window.Left),
                Bottom = (int)Math.Ceiling(bounds.Bottom - window.Top)
            };
        }

        private static string RoleName(ControlType type)
        {
            string name = (type == null ? "" : type.ProgrammaticName) ?? "";
            if (name.StartsWith("ControlType.")) name = name.Substring("ControlType.".Length);
            return name.ToLowerInvariant();
        }

        private void ApplyMasks(Bitmap bitmap, List<Native.RECT> masks, WindowTarget target, bool full)
        {
            using (Graphics graphics = Graphics.FromImage(bitmap))
            using (SolidBrush brush = new SolidBrush(Color.FromArgb(17, 24, 39)))
            {
                if (full)
                {
                    graphics.FillRectangle(brush, 0, 0, bitmap.Width, bitmap.Height);
                    return;
                }
                foreach (Native.RECT mask in masks)
                {
                    Rectangle rect = new Rectangle(
                        Math.Max(0, mask.Left - 2),
                        Math.Max(0, mask.Top - 2),
                        Math.Max(1, mask.Right - mask.Left + 4),
                        Math.Max(1, mask.Bottom - mask.Top + 4)
                    );
                    graphics.FillRectangle(brush, rect);
                }
            }
        }

        private void EncodeJpeg(Bitmap source, out byte[] bytes, out int width, out int height)
        {
            int maxSide = Math.Max(source.Width, source.Height);
            double scale = maxSide > 1280 ? 1280.0 / maxSide : 1.0;
            width = Math.Max(1, (int)Math.Round(source.Width * scale));
            height = Math.Max(1, (int)Math.Round(source.Height * scale));
            Bitmap output = source;
            if (scale < 1.0)
            {
                output = new Bitmap(width, height, PixelFormat.Format24bppRgb);
                using (Graphics graphics = Graphics.FromImage(output))
                {
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.SmoothingMode = SmoothingMode.HighQuality;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.DrawImage(source, 0, 0, width, height);
                }
            }
            try
            {
                long quality = 60;
                MemoryStream stream;
                do
                {
                    stream = new MemoryStream();
                    ImageCodecInfo encoder = null;
                    foreach (ImageCodecInfo item in ImageCodecInfo.GetImageEncoders())
                        if (item.FormatID == ImageFormat.Jpeg.Guid) encoder = item;
                    EncoderParameters parameters = new EncoderParameters(1);
                    parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                    output.Save(stream, encoder, parameters);
                    if (stream.Length <= 6000000) break;
                    stream.Dispose();
                    quality -= 15;
                    if (quality >= 20) continue;
                    width = Math.Max(1, width * 3 / 4);
                    height = Math.Max(1, height * 3 / 4);
                    Bitmap resized = new Bitmap(width, height, PixelFormat.Format24bppRgb);
                    using (Graphics graphics = Graphics.FromImage(resized))
                        graphics.DrawImage(output, 0, 0, width, height);
                    if (!ReferenceEquals(output, source)) output.Dispose();
                    output = resized;
                    quality = 45;
                } while (true);
                bytes = stream.ToArray();
                stream.Dispose();
            }
            finally
            {
                if (!ReferenceEquals(output, source)) output.Dispose();
            }
        }

        private IDictionary<string, object> Resolve(IDictionary<string, object> request)
        {
            ScreenSession session = RequireSession(request);
            Dictionary<string, object> target = GetDictionary(request, "target");
            if (target == null) throw new InvalidOperationException("TARGET_INVALID");
            string reference = GetString(target, "ref");
            if (!string.IsNullOrEmpty(reference))
            {
                UiaControl control;
                if (!session.Controls.TryGetValue(reference, out control))
                    throw new InvalidOperationException("STALE_REF");
                return Ok(ResolveControl(session, control).ToWire());
            }
            int x = GetInt(target, "x", -1);
            int y = GetInt(target, "y", -1);
            return Ok(ResolveCoordinate(session, x, y).ToWire());
        }

        private IDictionary<string, object> Act(IDictionary<string, object> request)
        {
            ScreenSession session = RequireSession(request);
            string actionId = GetString(request, "actionId");
            if (string.IsNullOrEmpty(actionId)) throw new InvalidOperationException("ACTION_ID");
            lock (sync)
            {
                if (!session.ActionIds.Add(actionId))
                    throw new InvalidOperationException("DUPLICATE_ACTION");
            }
            Dictionary<string, object> action = GetDictionary(request, "action");
            if (action == null) throw new InvalidOperationException("ACTION_INVALID");
            string op = GetString(action, "op");
            string targetRef = GetString(request, "targetRef");
            Dictionary<string, object> evidence = GetDictionary(request, "targets");

            if (op == "move" || op == "hover")
            {
                ResolvedTarget target = VerifyEndpoint(
                    session, evidence, "target", targetRef,
                    GetInt(action, "x", -1), GetInt(action, "y", -1)
                );
                if (target == null) throw new InvalidOperationException("TARGET_UNAVAILABLE");
                IntPtr hwnd;
                Native.POINT point;
                TargetHandle(session, target.X, target.Y, out hwnd, out point);
                bool posted = Native.PostMessage(hwnd, Native.WM_MOUSEMOVE, UIntPtr.Zero, MakeLParam(point.X, point.Y));
                return Ok(Delivery(posted ? 1 : 0, 1, null));
            }
            if (op == "click" || op == "double" || op == "right")
            {
                ResolvedTarget target = VerifyEndpoint(
                    session, evidence, "target", targetRef,
                    GetInt(action, "x", -1), GetInt(action, "y", -1)
                );
                if (target == null) throw new InvalidOperationException("TARGET_UNAVAILABLE");
                UiaControl control = target.Control;
                if (op != "right" && control != null)
                {
                    bool patternFound;
                    bool uncertain;
                    int invoked = TryInvokeControl(
                        control,
                        op == "double" ? 2 : 1,
                        out patternFound,
                        out uncertain
                    );
                    if (invoked > 0) return Ok(Delivery(invoked, op == "double" ? 2 : 1, null));
                    if (patternFound || uncertain)
                        return Ok(Delivery(0, op == "double" ? 2 : 1, null, "partial_unknown"));
                }
                IntPtr hwnd;
                Native.POINT point;
                TargetHandle(session, target.X, target.Y, out hwnd, out point);
                bool right = op == "right";
                int count = op == "double" ? 2 : 1;
                int sent = 0;
                for (int index = 0; index < count; index++)
                {
                    if (!StillValid(session)) return Ok(Delivery(sent, 2 * count, null, "partial_unknown"));
                    if (Native.PostMessage(
                        hwnd,
                        right ? (uint)Native.WM_RBUTTONDOWN : (uint)Native.WM_LBUTTONDOWN,
                        new UIntPtr(right ? (uint)Native.MK_RBUTTON : (uint)Native.MK_LBUTTON),
                        MakeLParam(point.X, point.Y)
                    )) sent++;
                    if (Native.PostMessage(
                        hwnd,
                        right ? (uint)Native.WM_RBUTTONUP : (uint)Native.WM_LBUTTONUP,
                        UIntPtr.Zero,
                        MakeLParam(point.X, point.Y)
                    )) sent++;
                    if (index + 1 < count) Thread.Sleep((int)Math.Min(80, Native.GetDoubleClickTime() / 4));
                }
                session.LastInputHandle = hwnd;
                return Ok(Delivery(sent, 2 * count, null));
            }
            if (op == "drag")
            {
                Dictionary<string, object> from = GetDictionary(action, "from");
                Dictionary<string, object> to = GetDictionary(action, "to");
                if (from == null || to == null) throw new InvalidOperationException("ACTION_INVALID");
                int fx = GetInt(from, "x", -1);
                int fy = GetInt(from, "y", -1);
                int tx = GetInt(to, "x", -1);
                int ty = GetInt(to, "y", -1);
                ResolvedTarget fromTarget = VerifyEndpoint(session, evidence, "from", "", fx, fy);
                ResolvedTarget toTarget = VerifyEndpoint(session, evidence, "to", "", tx, ty);
                if (fromTarget == null || toTarget == null)
                    throw new InvalidOperationException("TARGET_UNAVAILABLE");
                if (!ValidateDragPath(session, fromTarget.X, fromTarget.Y, toTarget.X, toTarget.Y))
                    throw new InvalidOperationException("TARGET_OCCLUDED");
                fx = fromTarget.X;
                fy = fromTarget.Y;
                tx = toTarget.X;
                ty = toTarget.Y;
                IntPtr downHwnd;
                Native.POINT downPoint;
                TargetHandle(session, fx, fy, out downHwnd, out downPoint);
                IntPtr upHwnd;
                Native.POINT upPoint;
                TargetHandle(session, tx, ty, out upHwnd, out upPoint);
                int sent = Native.PostMessage(
                    downHwnd,
                    Native.WM_LBUTTONDOWN,
                    new UIntPtr((uint)Native.MK_LBUTTON),
                    MakeLParam(downPoint.X, downPoint.Y)
                ) ? 1 : 0;
                for (int step = 1; step <= 8; step++)
                {
                    if (!StillValid(session)) return Ok(Delivery(sent, 10, null, "partial_unknown"));
                    int x = fx + (tx - fx) * step / 8;
                    int y = fy + (ty - fy) * step / 8;
                    if (!PointUnoccluded(session, x, y))
                        return Ok(Delivery(sent, 10, null, "partial_unknown"));
                    Native.POINT local;
                    ClientPoint(session, downHwnd, x, y, out local);
                    if (Native.PostMessage(
                        downHwnd,
                        Native.WM_MOUSEMOVE,
                        new UIntPtr((uint)Native.MK_LBUTTON),
                        MakeLParam(local.X, local.Y)
                    )) sent++;
                }
                if (Native.PostMessage(
                    upHwnd,
                    Native.WM_LBUTTONUP,
                    UIntPtr.Zero,
                    MakeLParam(upPoint.X, upPoint.Y)
                )) sent++;
                session.LastInputHandle = upHwnd;
                return Ok(Delivery(sent, 10, null));
            }
            if (op == "scroll")
            {
                int x = GetInt(action, "x", -1);
                int y = GetInt(action, "y", -1);
                int dx = GetInt(action, "dx", 0);
                int dy = GetInt(action, "dy", 0);
                ResolvedTarget target = VerifyEndpoint(session, evidence, "target", targetRef, x, y);
                if (target == null) throw new InvalidOperationException("TARGET_UNAVAILABLE");
                x = target.X;
                y = target.Y;
                IntPtr hwnd;
                Native.POINT point;
                TargetHandle(session, x, y, out hwnd, out point);
                int ticks = Math.Min(5, Math.Max(Math.Abs(dx), Math.Abs(dy)));
                int sent = 0;
                for (int index = 0; index < ticks; index++)
                {
                    if (!StillValid(session)) return Ok(Delivery(sent, ticks, null, "partial_unknown"));
                    uint message;
                    long wParam;
                    if (dy != 0)
                    {
                        message = (uint)Native.WM_MOUSEWHEEL;
                        wParam = ((long)(ushort)(short)(-Math.Sign(dy) * 120)) << 16;
                    }
                    else
                    {
                        message = (uint)Native.WM_MOUSEHWHEEL;
                        wParam = ((long)(ushort)(short)(Math.Sign(dx) * 120)) << 16;
                    }
                    int screenX = session.Rect.Left + x;
                    int screenY = session.Rect.Top + y;
                    if (Native.PostMessage(
                        hwnd,
                        message,
                        new UIntPtr((uint)wParam),
                        MakeLParam(screenX, screenY)
                    )) sent++;
                }
                session.LastInputHandle = hwnd;
                return Ok(Delivery(sent, ticks, null));
            }
            if (op == "type")
            {
                string text = GetString(action, "text");
                string mode = GetString(action, "mode");
                int x = GetInt(action, "x", -1);
                int y = GetInt(action, "y", -1);
                if (string.IsNullOrEmpty(text) || (mode != "append" && mode != "replace"))
                    throw new InvalidOperationException("ACTION_INVALID");
                ResolvedTarget target = VerifyEndpoint(session, evidence, "target", targetRef, x, y);
                if (target == null) throw new InvalidOperationException("TARGET_UNAVAILABLE");
                UiaControl control = target.Control;
                if (control == null && target.Element != null)
                {
                    control = new UiaControl
                    {
                        Ref = target.Ref,
                        Element = target.Element,
                        Role = target.Role,
                        Name = target.Name,
                        X = target.X,
                        Y = target.Y,
                        Width = target.Box.Right - target.Box.Left,
                        Height = target.Box.Bottom - target.Box.Top,
                        Enabled = target.Enabled,
                        Focused = target.Focused,
                        Password = false,
                        Identity = target.Identity
                    };
                }
                x = target.X;
                y = target.Y;
                string before = ReadValue(control);
                IntPtr textHwnd = IntPtr.Zero;
                if (before == null && x >= 0 && y >= 0)
                {
                    Native.POINT ignored;
                    TargetHandle(session, x, y, out textHwnd, out ignored);
                    before = ReadHandleText(textHwnd);
                }
                string expected = mode == "replace" ? text : (before ?? "") + text;
                bool set = false;
                if (control != null)
                {
                    try
                    {
                        object rawPattern;
                        if (control.Element.TryGetCurrentPattern(ValuePattern.Pattern, out rawPattern))
                        {
                            ValuePattern value = rawPattern as ValuePattern;
                            if (value != null)
                            {
                                if (value.Current.IsReadOnly) throw new InvalidOperationException("NOT_EDITABLE");
                                value.SetValue(expected);
                                set = true;
                                try
                                {
                                    textHwnd = new IntPtr(control.Element.Current.NativeWindowHandle);
                                }
                                catch { textHwnd = IntPtr.Zero; }
                                if (textHwnd == IntPtr.Zero)
                                    ControlHandle(target, session, out textHwnd);
                            }
                        }
                    }
                    catch (InvalidOperationException) { throw; }
                    catch { set = false; }
                }
                if (!set)
                {
                    if (textHwnd == IntPtr.Zero && x >= 0 && y >= 0)
                    {
                        Native.POINT ignored;
                        TargetHandle(session, x, y, out textHwnd, out ignored);
                    }
                    if (textHwnd == IntPtr.Zero) throw new InvalidOperationException("TARGET_UNAVAILABLE");
                    Native.SendMessage(textHwnd, (uint)Native.WM_SETTEXT, UIntPtr.Zero, expected);
                    set = true;
                }
                session.LastInputHandle = textHwnd;
                Thread.Sleep(50);
                bool? readback = null;
                string after = control != null ? ReadValue(control) : ReadHandleText(textHwnd);
                if (after != null)
                    readback = string.Equals(after.Replace("\r\n", "\n"), expected.Replace("\r\n", "\n"), StringComparison.Ordinal);
                return Ok(Delivery(set ? 1 : 0, 1, readback));
            }
            if (op == "press")
            {
                List<int> keys = ParseKeys(action);
                IntPtr hwnd = IntPtr.Zero;
                int x = GetInt(action, "x", -1);
                int y = GetInt(action, "y", -1);
                ResolvedTarget target = VerifyEndpoint(session, evidence, "target", targetRef, x, y);
                if (target != null)
                {
                    Native.POINT ignored;
                    TargetHandle(session, target.X, target.Y, out hwnd, out ignored);
                }
                if (hwnd == IntPtr.Zero)
                    hwnd = session.LastInputHandle != IntPtr.Zero ? session.LastInputHandle : session.Target.Hwnd;
                int sent = 0;
                foreach (int key in keys)
                {
                    if (!StillValid(session)) return Ok(Delivery(sent, keys.Count * 2, null, "partial_unknown"));
                    if (Native.PostMessage(hwnd, (uint)Native.WM_KEYDOWN, new UIntPtr((uint)key), IntPtr.Zero)) sent++;
                    if (Native.PostMessage(hwnd, (uint)Native.WM_KEYUP, new UIntPtr((uint)key), IntPtr.Zero)) sent++;
                }
                session.LastInputHandle = hwnd;
                return Ok(Delivery(sent, keys.Count * 2, null));
            }
            throw new InvalidOperationException("WINDOWS_ACTION_UNKNOWN");
        }

        private static IntPtr MakeLParam(int x, int y)
        {
            return new IntPtr((y << 16) | (x & 0xffff));
        }

        private void TargetHandle(ScreenSession session, int localX, int localY, out IntPtr hwnd, out Native.POINT clientPoint)
        {
            if (!PointInTarget(session, localX, localY)) throw new InvalidOperationException("WINDOW_NOT_HIT");
            Native.POINT screenPoint = new Native.POINT
            {
                X = session.Rect.Left + localX,
                Y = session.Rect.Top + localY
            };
            if (!PointUnoccluded(session, localX, localY))
                throw new InvalidOperationException("WINDOW_NOT_HIT");
            hwnd = ChildWindowAt(session.Target.Hwnd, screenPoint);
            if (hwnd == IntPtr.Zero) hwnd = session.Target.Hwnd;
            clientPoint = screenPoint;
            if (!Native.ScreenToClient(hwnd, ref clientPoint))
                throw new InvalidOperationException("WINDOW_NOT_HIT");
        }

        private void ClientPoint(ScreenSession session, IntPtr hwnd, int localX, int localY, out Native.POINT point)
        {
            point = new Native.POINT
            {
                X = session.Rect.Left + localX,
                Y = session.Rect.Top + localY
            };
            if (!Native.ScreenToClient(hwnd, ref point))
                throw new InvalidOperationException("WINDOW_NOT_HIT");
        }

        private int TryInvokeControl(
            UiaControl control,
            int count,
            out bool patternFound,
            out bool uncertain
        )
        {
            patternFound = false;
            uncertain = false;
            int invoked = 0;
            try
            {
                object raw;
                if (control.Element.TryGetCurrentPattern(InvokePattern.Pattern, out raw))
                {
                    patternFound = true;
                    InvokePattern pattern = raw as InvokePattern;
                    if (pattern != null)
                    {
                        for (int index = 0; index < count; index++)
                        {
                            pattern.Invoke();
                            invoked++;
                        }
                        return invoked;
                    }
                    uncertain = true;
                }
                if (count == 1 && control.Element.TryGetCurrentPattern(TogglePattern.Pattern, out raw))
                {
                    patternFound = true;
                    TogglePattern pattern = raw as TogglePattern;
                    if (pattern != null)
                    {
                        pattern.Toggle();
                        return 1;
                    }
                    uncertain = true;
                }
                if (count == 1 && control.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out raw))
                {
                    patternFound = true;
                    SelectionItemPattern pattern = raw as SelectionItemPattern;
                    if (pattern != null)
                    {
                        pattern.Select();
                        return 1;
                    }
                    uncertain = true;
                }
                if (count == 1 && control.Element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out raw))
                {
                    patternFound = true;
                    ExpandCollapsePattern pattern = raw as ExpandCollapsePattern;
                    if (pattern != null)
                    {
                        pattern.Expand();
                        return 1;
                    }
                    uncertain = true;
                }
            }
            catch { uncertain = true; }
            return invoked;
        }

        private IntPtr ControlHandle(UiaControl control, ScreenSession session)
        {
            try
            {
                IntPtr handle = new IntPtr(control.Element.Current.NativeWindowHandle);
                if (handle != IntPtr.Zero) return handle;
            }
            catch { }
            Native.POINT ignored;
            IntPtr hwnd;
            TargetHandle(
                session,
                control.X + Math.Max(0, control.Width / 2),
                control.Y + Math.Max(0, control.Height / 2),
                out hwnd,
                out ignored
            );
            return hwnd;
        }

        private static string ReadHandleText(IntPtr hwnd)
        {
            try
            {
                StringBuilder text = new StringBuilder(4096);
                int length = Native.GetWindowText(hwnd, text, text.Capacity);
                return length >= 0 ? text.ToString() : null;
            }
            catch { return null; }
        }

        private ScreenSession RequireSession(IDictionary<string, object> request)
        {
            string windowId = GetString(request, "windowId");
            int epoch = GetInt(request, "epoch", 0);
            ScreenSession session;
            lock (sync)
            {
                if (active == null || active.Revoked || active.WindowId != windowId || active.Epoch != epoch)
                    throw new InvalidOperationException("STALE_SESSION");
                session = active;
            }
            if (!ValidateTopology(session) || !ValidateTarget(session.Target))
                throw new InvalidOperationException("WINDOW_CHANGED");
            return session;
        }

        private bool StillValid(ScreenSession session)
        {
            lock (sync)
            {
                return !session.Revoked && active == session && ValidateTopology(session) &&
                       ValidateTarget(session.Target);
            }
        }

        private bool ForegroundTarget(ScreenSession session)
        {
            return Native.GetAncestor(Native.GetForegroundWindow(), Native.GA_ROOT) == session.Target.Hwnd;
        }

        private bool ValidateTopology(ScreenSession session)
        {
            return Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN) == session.VirtualX &&
                   Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN) == session.VirtualY &&
                   Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN) == session.VirtualWidth &&
                   Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN) == session.VirtualHeight &&
                   Native.GetSystemMetrics(Native.SM_CMONITORS) == session.Monitors;
        }

        private bool PointInTarget(ScreenSession session, int localX, int localY)
        {
            int width = session.Rect.Right - session.Rect.Left;
            int height = session.Rect.Bottom - session.Rect.Top;
            if (localX < 0 || localY < 0 || localX >= width || localY >= height) return false;
            return PointUnoccluded(session, localX, localY);
        }

        private static List<int> ParseKeys(IDictionary<string, object> action)
        {
            object raw;
            if (!action.TryGetValue("keys", out raw)) throw new InvalidOperationException("KEYS");
            object[] values = raw as object[];
            if (values == null)
            {
                System.Collections.ArrayList list = raw as System.Collections.ArrayList;
                if (list == null) throw new InvalidOperationException("KEYS");
                values = list.ToArray();
            }
            List<int> keys = new List<int>();
            foreach (object item in values)
            {
                string name = Convert.ToString(item);
                keys.Add(VirtualKey(name));
            }
            if (keys.Count == 0 || keys.Count > 4) throw new InvalidOperationException("KEYS");
            return keys;
        }

        private static int VirtualKey(string name)
        {
            switch (name)
            {
                case "Ctrl": return 0x11;
                case "Alt": return 0x12;
                case "Shift": return 0x10;
                case "Meta": return 0x5B;
                case "Enter": return 0x0D;
                case "Escape": return 0x1B;
                case "Tab": return 0x09;
                case "Backspace": return 0x08;
                case "Delete": return 0x2E;
                case "ArrowUp": return 0x26;
                case "ArrowDown": return 0x28;
                case "ArrowLeft": return 0x25;
                case "ArrowRight": return 0x27;
                case "Home": return 0x24;
                case "End": return 0x23;
                case "PageUp": return 0x21;
                case "PageDown": return 0x22;
                case "Space": return 0x20;
            }
            if (name.Length == 1)
            {
                char value = char.ToUpperInvariant(name[0]);
                if (value >= 'A' && value <= 'Z') return value;
            }
            throw new InvalidOperationException("KEY_UNSUPPORTED");
        }

        private static string ReadValue(UiaControl control)
        {
            if (control == null || control.Password) return null;
            try
            {
                object pattern;
                if (control.Element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                {
                    ValuePattern value = pattern as ValuePattern;
                    if (value != null) return value.Current.Value;
                }
            }
            catch { }
            return null;
        }

        private static Dictionary<string, object> Delivery(int sent, int expected, bool? readback)
        {
            return Delivery(sent, expected, readback, sent == expected && expected >= 0 ? "delivered_unverified" : "partial_unknown");
        }

        private static Dictionary<string, object> Delivery(int sent, int expected, bool? readback, string phase)
        {
            Dictionary<string, object> value = new Dictionary<string, object>
            {
                { "sent", sent },
                { "expected", expected },
                { "phase", phase }
            };
            if (readback.HasValue) value["readback"] = readback.Value;
            return value;
        }

        private void Revoke(string reason)
        {
            ScreenSession session;
            lock (sync)
            {
                session = active;
                if (session != null) session.Revoked = true;
            }
            ReleaseAll();
            if (session != null && reason != "cancelled")
            {
                try
                {
                    FrameIo.Write(output, new Dictionary<string, object>
                    {
                        { "event", "takeover" },
                        { "reason", reason },
                        { "windowId", session.WindowId }
                    });
                }
                catch { }
            }
        }

        private void ReleaseAll()
        {
            // 桌面输入只通过 UIA/定向窗口消息投递，不持有系统级按键或鼠标按钮。
        }

        private IntPtr MouseHook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code >= 0)
            {
                Native.MSLLHOOKSTRUCT info = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
                if ((info.flags & Native.LLMHF_INJECTED) == 0)
                {
                    int message = wParam.ToInt32();
                    if (message == Native.WM_LBUTTONDOWN || message == Native.WM_RBUTTONDOWN ||
                        message == Native.WM_MBUTTONDOWN || message == Native.WM_MOUSEWHEEL ||
                        message == Native.WM_MOUSEHWHEEL)
                        OnPhysical("mouse");
                }
            }
            return Native.CallNextHookEx(mouseHook, code, wParam, lParam);
        }

        private IntPtr KeyboardHook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code >= 0)
            {
                Native.KBDLLHOOKSTRUCT info = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.KBDLLHOOKSTRUCT));
                if ((info.flags & Native.LLKHF_INJECTED) == 0)
                {
                    int message = wParam.ToInt32();
                    if (message == Native.WM_KEYDOWN || message == Native.WM_SYSKEYDOWN) OnPhysical("keyboard");
                }
            }
            return Native.CallNextHookEx(keyboardHook, code, wParam, lParam);
        }

        private void OnPhysical(string kind)
        {
            ScreenSession session;
            lock (sync)
            {
                session = active;
                if (session == null || session.Revoked || !session.WatchInput) return;
                session.Revoked = true;
            }
            ReleaseAll();
            try
            {
                FrameIo.Write(output, new Dictionary<string, object>
                {
                    { "event", "takeover" },
                    { "reason", kind },
                    { "windowId", session.WindowId }
                });
            }
            catch { }
        }

        private void RequestClose(string reason)
        {
            if (closing) return;
            closing = true;
            ReleaseAll();
            Native.PostThreadMessage(mainThreadId, Native.WM_QUIT, UIntPtr.Zero, IntPtr.Zero);
        }

        private void Cleanup()
        {
            ReleaseAll();
            if (keyboardHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyboardHook);
            if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
            keyboardHook = IntPtr.Zero;
            mouseHook = IntPtr.Zero;
        }

        private static Dictionary<string, object> RectObject(Native.RECT rect)
        {
            return new Dictionary<string, object>
            {
                { "x", rect.Left },
                { "y", rect.Top },
                { "width", rect.Right - rect.Left },
                { "height", rect.Bottom - rect.Top }
            };
        }

        private static string SafeText(string value, int max)
        {
            if (string.IsNullOrEmpty(value)) return "";
            string clean = Regex.Replace(value, @"[\u0000-\u001f\u007f]+", " ");
            clean = Regex.Replace(clean, @"\s+", " ").Trim();
            return clean.Length <= max ? clean : clean.Substring(0, max);
        }

        private static string GetString(IDictionary<string, object> value, string key)
        {
            object raw;
            return value.TryGetValue(key, out raw) && raw != null ? Convert.ToString(raw) : "";
        }

        private static int GetInt(IDictionary<string, object> value, string key, int fallback)
        {
            object raw;
            if (!value.TryGetValue(key, out raw) || raw == null) return fallback;
            try { return Convert.ToInt32(raw); } catch { return fallback; }
        }

        private static bool GetBool(IDictionary<string, object> value, string key, bool fallback)
        {
            object raw;
            if (!value.TryGetValue(key, out raw) || raw == null) return fallback;
            try { return Convert.ToBoolean(raw); } catch { return fallback; }
        }

        private static Dictionary<string, object> GetDictionary(IDictionary<string, object> value, string key)
        {
            object raw;
            if (!value.TryGetValue(key, out raw)) return null;
            return raw as Dictionary<string, object>;
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            if (!NativeDpi.Enable()) return 2;
            if (Array.IndexOf(args, "--self-test") >= 0)
                return NativeDpi.Label() == "per-monitor-v2" ? 0 : 3;
            int parentPid = 0;
            for (int index = 0; index + 1 < args.Length; index++)
                if (args[index] == "--parent-pid") int.TryParse(args[index + 1], out parentPid);
            WindowsAgent agent = new WindowsAgent(Console.OpenStandardInput(), Console.OpenStandardOutput(), parentPid);
            try
            {
                agent.Start();
                agent.RunMessageLoop();
                return 0;
            }
            catch (Exception error)
            {
                try
                {
                    FrameIo.Write(Console.OpenStandardOutput(), new Dictionary<string, object>
                    {
                        { "event", "fatal" },
                        { "error", error.Message }
                    });
                }
                catch { }
                return 1;
            }
        }
    }
}
