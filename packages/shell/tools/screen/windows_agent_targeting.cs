using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Automation;

namespace Loopsoar.Screen
{
    internal static class NativeDpi
    {
        private static readonly IntPtr PerMonitorV2 = new IntPtr(-4);
        private static readonly IntPtr PerMonitor = new IntPtr(-3);

        public static bool Enable()
        {
            try
            {
                if (Native.SetProcessDpiAwarenessContext(PerMonitorV2)) return true;
            }
            catch { }
            try
            {
                if (Native.SetProcessDpiAwareness(2) == 0) return true;
            }
            catch { }
            try
            {
                if (Native.SetProcessDPIAware()) return true;
                return !Label().StartsWith("unaware", StringComparison.Ordinal);
            }
            catch
            {
                return false;
            }
        }

        public static string Label()
        {
            try
            {
                IntPtr context = Native.GetThreadDpiAwarenessContext();
                if (Native.AreDpiAwarenessContextsEqual(context, PerMonitorV2)) return "per-monitor-v2";
                if (Native.AreDpiAwarenessContextsEqual(context, PerMonitor)) return "per-monitor";
                int awareness = Native.GetAwarenessFromDpiAwarenessContext(context);
                if (awareness == 2) return "per-monitor";
                if (awareness == 1) return "system";
                return "unaware";
            }
            catch
            {
                return "unknown";
            }
        }
    }

    internal sealed class ResolvedTarget
    {
        public string Ref;
        public string Role;
        public string Name;
        public int X;
        public int Y;
        public Native.RECT Box;
        public bool Enabled;
        public bool Focused;
        public bool Password;
        public string Identity;
        public string Confidence;
        public string ConfidenceReason;
        public UiaControl Control;
        public AutomationElement Element;

        public Dictionary<string, object> ToWire()
        {
            Dictionary<string, object> box = new Dictionary<string, object>
            {
                { "left", Box.Left },
                { "top", Box.Top },
                { "width", Box.Right - Box.Left },
                { "height", Box.Bottom - Box.Top }
            };
            Dictionary<string, object> value = new Dictionary<string, object>
            {
                { "role", Role },
                { "name", Name },
                { "x", X },
                { "y", Y },
                { "point", new Dictionary<string, object> { { "x", X }, { "y", Y } } },
                { "box", box },
                { "identity", Identity },
                { "confidence", Confidence },
                { "enabled", Enabled },
                { "focused", Focused },
                { "password", Password }
            };
            if (!string.IsNullOrEmpty(Ref)) value["ref"] = Ref;
            if (!string.IsNullOrEmpty(ConfidenceReason)) value["confidenceReason"] = ConfidenceReason;
            return value;
        }
    }

    internal sealed partial class WindowsAgent
    {
        private const int TargetBoxTolerance = 2;
        private const int EvidenceTolerance = 1;

        private string DpiAwarenessLabel()
        {
            return NativeDpi.Label();
        }

        private static bool ValidRect(Native.RECT rect)
        {
            return rect.Right > rect.Left && rect.Bottom > rect.Top;
        }

        private static bool SameRect(Native.RECT left, Native.RECT right)
        {
            return left.Left == right.Left && left.Top == right.Top &&
                   left.Right == right.Right && left.Bottom == right.Bottom;
        }

        private static bool PointInRect(Native.RECT rect, Native.POINT point)
        {
            return point.X >= rect.Left && point.Y >= rect.Top &&
                   point.X < rect.Right && point.Y < rect.Bottom;
        }

        private static bool BoxesClose(Native.RECT left, Native.RECT right, int tolerance)
        {
            return Math.Abs(left.Left - right.Left) <= tolerance &&
                   Math.Abs(left.Top - right.Top) <= tolerance &&
                   Math.Abs(left.Right - right.Right) <= tolerance &&
                   Math.Abs(left.Bottom - right.Bottom) <= tolerance;
        }

        private static Native.RECT VisibleWindowRect(IntPtr hwnd, Native.RECT raw)
        {
            try
            {
                Native.RECT extended;
                int result = Native.DwmGetWindowAttributeRect(
                    hwnd,
                    Native.DWMWA_EXTENDED_FRAME_BOUNDS,
                    out extended,
                    Marshal.SizeOf(typeof(Native.RECT))
                );
                if (result == 0 && ValidRect(extended))
                {
                    long rawArea = (long)(raw.Right - raw.Left) * (raw.Bottom - raw.Top);
                    long visibleArea = (long)(extended.Right - extended.Left) * (extended.Bottom - extended.Top);
                    if (rawArea > 0 && visibleArea > 0 && visibleArea * 10 >= rawArea * 7)
                        return extended;
                }
            }
            catch { }
            return raw;
        }

        private static bool IsCloaked(IntPtr hwnd)
        {
            try
            {
                int cloaked;
                return Native.DwmGetWindowAttributeInt(
                    hwnd,
                    Native.DWMWA_CLOAKED,
                    out cloaked,
                    sizeof(int)
                ) == 0 && cloaked != 0;
            }
            catch
            {
                return false;
            }
        }

        private static double TargetCaptureScale(IntPtr hwnd)
        {
            try
            {
                int awareness = Native.GetAwarenessFromDpiAwarenessContext(
                    Native.GetWindowDpiAwarenessContext(hwnd)
                );
                uint monitorDpiX;
                uint monitorDpiY;
                IntPtr monitor = Native.MonitorFromWindow(hwnd, 2);
                if (monitor == IntPtr.Zero ||
                    Native.GetDpiForMonitor(monitor, 0, out monitorDpiX, out monitorDpiY) != 0 ||
                    monitorDpiX == 0)
                    monitorDpiX = Native.GetDpiForSystem();
                if (monitorDpiX == 0) monitorDpiX = 96;
                int targetDpi;
                if (awareness == 0) targetDpi = 96;
                else if (awareness == 1) targetDpi = (int)Math.Max(1, Native.GetDpiForSystem());
                else targetDpi = (int)monitorDpiX;
                return Math.Max(0.25, Math.Min(4.0, monitorDpiX / (double)targetDpi));
            }
            catch
            {
                return 1.0;
            }
        }

        private string ElementIdentity(AutomationElement element, AutomationElement.AutomationElementInformation info)
        {
            try
            {
                int[] runtime = element.GetRuntimeId();
                if (runtime != null && runtime.Length > 0)
                {
                    string[] parts = new string[runtime.Length];
                    for (int index = 0; index < runtime.Length; index++)
                        parts[index] = runtime[index].ToString();
                    return "rid:" + string.Join(".", parts);
                }
            }
            catch { }
            return "sig:" +
                SafeText(info.ControlType == null ? "" : info.ControlType.ProgrammaticName, 48) + "|" +
                SafeText(info.AutomationId, 80) + "|" +
                SafeText(info.Name, 80) + "|" +
                SafeText(info.ClassName, 80) + "|" +
                info.ProcessId.ToString();
        }

        private Native.RECT ClippedLocalRect(System.Windows.Rect bounds, Native.RECT window)
        {
            if (bounds.IsEmpty || bounds.Width <= 0 || bounds.Height <= 0)
                return new Native.RECT();
            Native.RECT local = LocalRect(bounds, window);
            int width = window.Right - window.Left;
            int height = window.Bottom - window.Top;
            local.Left = Math.Max(0, Math.Min(width, local.Left));
            local.Top = Math.Max(0, Math.Min(height, local.Top));
            local.Right = Math.Max(local.Left, Math.Min(width, local.Right));
            local.Bottom = Math.Max(local.Top, Math.Min(height, local.Bottom));
            return local;
        }

        private IntPtr TopInteractiveWindowAt(Native.POINT point)
        {
            IntPtr found = IntPtr.Zero;
            Native.EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                try
                {
                    if (!Native.IsWindowVisible(hwnd) || Native.IsIconic(hwnd) || IsCloaked(hwnd))
                        return true;
                    int exStyle = Native.GetWindowLong(hwnd, Native.GWL_EXSTYLE);
                    if ((exStyle & Native.WS_EX_TRANSPARENT) != 0) return true;
                    Native.RECT raw;
                    if (!Native.GetWindowRect(hwnd, out raw)) return true;
                    Native.RECT visible = VisibleWindowRect(hwnd, raw);
                    if (!PointInRect(visible, point)) return true;
                    found = hwnd;
                    return false;
                }
                catch
                {
                    return true;
                }
            }, IntPtr.Zero);
            return found;
        }

        private IntPtr ChildWindowAt(IntPtr root, Native.POINT screenPoint)
        {
            IntPtr current = root;
            for (int depth = 0; depth < 16; depth++)
            {
                Native.POINT client = screenPoint;
                if (!Native.ScreenToClient(current, ref client)) break;
                IntPtr child = Native.ChildWindowFromPointEx(
                    current,
                    client,
                    Native.CWP_SKIPINVISIBLE | Native.CWP_SKIPDISABLED | Native.CWP_SKIPTRANSPARENT
                );
                if (child == IntPtr.Zero || child == current) break;
                current = child;
            }
            return current;
        }

        private bool PointUnoccluded(ScreenSession session, int localX, int localY)
        {
            int width = session.Rect.Right - session.Rect.Left;
            int height = session.Rect.Bottom - session.Rect.Top;
            if (localX < 0 || localY < 0 || localX >= width || localY >= height) return false;
            Native.POINT screenPoint = new Native.POINT
            {
                X = session.Rect.Left + localX,
                Y = session.Rect.Top + localY
            };
            return TopInteractiveWindowAt(screenPoint) == session.Target.Hwnd;
        }

        private bool ValidateDragPath(ScreenSession session, int fromX, int fromY, int toX, int toY)
        {
            for (int step = 0; step <= 12; step++)
            {
                int x = fromX + (toX - fromX) * step / 12;
                int y = fromY + (toY - fromY) * step / 12;
                if (!PointUnoccluded(session, x, y)) return false;
            }
            return true;
        }

        private AutomationElement HitElementAt(ScreenSession session, int localX, int localY)
        {
            Native.POINT screenPoint = new Native.POINT
            {
                X = session.Rect.Left + localX,
                Y = session.Rect.Top + localY
            };
            AutomationElement hit = null;
            try
            {
                hit = AutomationElement.FromPoint(new System.Windows.Point(screenPoint.X, screenPoint.Y));
                if (hit != null && hit.Current.ProcessId == parentPid) hit = null;
            }
            catch
            {
                hit = null;
            }
            if (hit != null) return hit;
            try
            {
                IntPtr child = ChildWindowAt(session.Target.Hwnd, screenPoint);
                if (child == IntPtr.Zero) child = session.Target.Hwnd;
                return AutomationElement.FromHandle(child);
            }
            catch
            {
                return null;
            }
        }

        private bool IsSameOrDescendant(AutomationElement candidate, AutomationElement expected)
        {
            if (candidate == null || expected == null) return false;
            string expectedId = null;
            try { expectedId = ElementIdentity(expected, expected.Current); }
            catch { return false; }
            AutomationElement cursor = candidate;
            for (int depth = 0; depth < 16 && cursor != null; depth++)
            {
                try
                {
                    if (ElementIdentity(cursor, cursor.Current) == expectedId) return true;
                    cursor = TreeWalker.ControlViewWalker.GetParent(cursor);
                }
                catch
                {
                    return false;
                }
            }
            return false;
        }

        private ResolvedTarget ResolveControl(ScreenSession session, UiaControl control)
        {
            if (!StillValid(session))
                throw new InvalidOperationException("WINDOW_CHANGED");
            if (control == null)
                throw new InvalidOperationException("STALE_REF");
            if (control.Password)
                throw new InvalidOperationException("PASSWORD_FIELD");
            AutomationElement.AutomationElementInformation info;
            try
            {
                info = control.Element.Current;
            }
            catch
            {
                throw new InvalidOperationException("STALE_REF");
            }
            if (info.IsPassword) throw new InvalidOperationException("PASSWORD_FIELD");
            string identity = ElementIdentity(control.Element, info);
            if (string.IsNullOrEmpty(identity) || identity != control.Identity ||
                RoleName(info.ControlType) != control.Role ||
                SafeText(info.Name, 80) != control.Name ||
                SafeText(info.AutomationId, 80) != control.AutomationId)
                throw new InvalidOperationException("STALE_REF");
            if (info.IsOffscreen) throw new InvalidOperationException("TARGET_UNAVAILABLE");
            Native.RECT local = ClippedLocalRect(info.BoundingRectangle, session.Rect);
            if (local.Right - local.Left < 2 || local.Bottom - local.Top < 2)
                throw new InvalidOperationException("TARGET_UNAVAILABLE");
            Native.RECT observed = new Native.RECT
            {
                Left = control.X,
                Top = control.Y,
                Right = control.X + control.Width,
                Bottom = control.Y + control.Height
            };
            if (!BoxesClose(local, observed, TargetBoxTolerance))
                throw new InvalidOperationException("TARGET_MOVED");
            int x = local.Left + (local.Right - local.Left) / 2;
            int y = local.Top + (local.Bottom - local.Top) / 2;
            if (!PointUnoccluded(session, x, y))
                throw new InvalidOperationException("TARGET_OCCLUDED");
            AutomationElement hit = HitElementAt(session, x, y);
            if (hit == null) throw new InvalidOperationException("TARGET_AMBIGUOUS");
            if (!IsSameOrDescendant(hit, control.Element))
                throw new InvalidOperationException("TARGET_OCCLUDED");
            string role = control.Role;
            bool container =
                role == "window" || role == "pane" || role == "group" ||
                role == "custom" || role == "titlebar" || role == "menubar";
            return new ResolvedTarget
            {
                Ref = control.Ref,
                Role = role,
                Name = control.Name,
                X = x,
                Y = y,
                Box = local,
                Enabled = info.IsEnabled,
                Focused = info.HasKeyboardFocus,
                Password = false,
                Identity = identity,
                Confidence = container ? "medium" : "high",
                ConfidenceReason = container
                    ? "ref resolves to a broad container instead of a concrete target"
                    : "identity, bounds and hit-test verified",
                Control = control,
                Element = control.Element
            };
        }

        private ResolvedTarget ResolveCoordinate(ScreenSession session, int x, int y)
        {
            if (!StillValid(session))
                throw new InvalidOperationException("WINDOW_CHANGED");
            int width = session.Rect.Right - session.Rect.Left;
            int height = session.Rect.Bottom - session.Rect.Top;
            if (x < 0 || y < 0 || x >= width || y >= height)
                throw new InvalidOperationException("OUTSIDE");
            if (!PointUnoccluded(session, x, y))
                throw new InvalidOperationException("TARGET_OCCLUDED");
            AutomationElement element = HitElementAt(session, x, y);
            if (element == null) throw new InvalidOperationException("TARGET_AMBIGUOUS");
            AutomationElement.AutomationElementInformation info;
            try
            {
                info = element.Current;
            }
            catch
            {
                throw new InvalidOperationException("TARGET_AMBIGUOUS");
            }
            if (info.IsPassword) throw new InvalidOperationException("PASSWORD_FIELD");
            if (info.IsOffscreen) throw new InvalidOperationException("TARGET_AMBIGUOUS");
            Native.RECT box = ClippedLocalRect(info.BoundingRectangle, session.Rect);
            if (box.Right - box.Left < 2 || box.Bottom - box.Top < 2)
                throw new InvalidOperationException("TARGET_AMBIGUOUS");
            if (x < box.Left || y < box.Top || x >= box.Right || y >= box.Bottom)
                throw new InvalidOperationException("TARGET_AMBIGUOUS");
            string identity = ElementIdentity(element, info);
            if (string.IsNullOrEmpty(identity))
                throw new InvalidOperationException("TARGET_AMBIGUOUS");
            string role = RoleName(info.ControlType);
            bool container =
                role == "window" ||
                (role == "pane" && (box.Right - box.Left) * 10 >= width * 7 &&
                 (box.Bottom - box.Top) * 10 >= height * 7);
            return new ResolvedTarget
            {
                Ref = null,
                Role = role,
                Name = SafeText(info.Name, 80),
                X = x,
                Y = y,
                Box = box,
                Enabled = info.IsEnabled,
                Focused = info.HasKeyboardFocus,
                Password = false,
                Identity = identity,
                Confidence = container ? "medium" : "high",
                ConfidenceReason = container
                    ? "point resolved only to the window container"
                    : "point, bounds and hit-test verified",
                Control = null,
                Element = element
            };
        }

        private ResolvedTarget VerifyEvidence(ScreenSession session, Dictionary<string, object> evidence)
        {
            Dictionary<string, object> point = GetDictionary(evidence, "point");
            string reference = GetString(evidence, "ref");
            ResolvedTarget current;
            if (!string.IsNullOrEmpty(reference))
            {
                UiaControl control;
                if (!session.Controls.TryGetValue(reference, out control))
                    throw new InvalidOperationException("STALE_REF");
                current = ResolveControl(session, control);
            }
            else
            {
                int x = point == null ? -1 : GetInt(point, "x", -1);
                int y = point == null ? -1 : GetInt(point, "y", -1);
                if (x < 0 || y < 0) throw new InvalidOperationException("TARGET_INVALID");
                current = ResolveCoordinate(session, x, y);
            }
            string expectedIdentity = GetString(evidence, "identity");
            if (string.IsNullOrEmpty(expectedIdentity) || expectedIdentity != current.Identity)
                throw new InvalidOperationException("TARGET_MOVED");
            Native.RECT expectedBox = ReadBox(evidence);
            if (!BoxesClose(expectedBox, current.Box, EvidenceTolerance))
                throw new InvalidOperationException("TARGET_MOVED");
            Dictionary<string, object> expectedPoint = GetDictionary(evidence, "point");
            if (expectedPoint == null ||
                Math.Abs(GetInt(expectedPoint, "x", -999999) - current.X) > EvidenceTolerance ||
                Math.Abs(GetInt(expectedPoint, "y", -999999) - current.Y) > EvidenceTolerance)
                throw new InvalidOperationException("TARGET_MOVED");
            return current;
        }

        private Native.RECT ReadBox(Dictionary<string, object> value)
        {
            Dictionary<string, object> box = GetDictionary(value, "box");
            if (box == null) throw new InvalidOperationException("TARGET_INVALID");
            int left = GetInt(box, "left", -1);
            int top = GetInt(box, "top", -1);
            int width = GetInt(box, "width", -1);
            int height = GetInt(box, "height", -1);
            if (left < 0 || top < 0 || width <= 0 || height <= 0)
                throw new InvalidOperationException("TARGET_INVALID");
            return new Native.RECT
            {
                Left = left,
                Top = top,
                Right = left + width,
                Bottom = top + height
            };
        }

        private ResolvedTarget VerifyEndpoint(
            ScreenSession session,
            Dictionary<string, object> actionTargets,
            string key,
            string fallbackRef,
            int fallbackX,
            int fallbackY)
        {
            ResolvedTarget target = null;
            if (actionTargets != null)
            {
                object raw;
                if (actionTargets.TryGetValue(key, out raw))
                {
                    Dictionary<string, object> evidence = raw as Dictionary<string, object>;
                    if (evidence != null) target = VerifyEvidence(session, evidence);
                }
            }
            if (target == null && !string.IsNullOrEmpty(fallbackRef))
            {
                UiaControl control;
                if (!session.Controls.TryGetValue(fallbackRef, out control))
                    throw new InvalidOperationException("STALE_REF");
                target = ResolveControl(session, control);
                if (fallbackX >= 0 && fallbackY >= 0 &&
                    (Math.Abs(fallbackX - target.X) > EvidenceTolerance ||
                     Math.Abs(fallbackY - target.Y) > EvidenceTolerance))
                    throw new InvalidOperationException("TARGET_MOVED");
            }
            if (target == null && fallbackX >= 0 && fallbackY >= 0)
                target = ResolveCoordinate(session, fallbackX, fallbackY);
            if (target != null && !target.Enabled)
                throw new InvalidOperationException("TARGET_DISABLED");
            if (target != null && target.Confidence == "low")
                throw new InvalidOperationException("TARGET_AMBIGUOUS");
            return target;
        }

        private void ControlHandle(ResolvedTarget target, ScreenSession session, out IntPtr hwnd)
        {
            hwnd = IntPtr.Zero;
            if (target == null) return;
            try
            {
                hwnd = new IntPtr(target.Element.Current.NativeWindowHandle);
            }
            catch { hwnd = IntPtr.Zero; }
            if (hwnd == IntPtr.Zero)
            {
                Native.POINT ignored;
                TargetHandle(session, target.X, target.Y, out hwnd, out ignored);
            }
        }
    }
}
