#include "activity.h"

#include <cstdio>

ActivityProbe* ActivityProbe::active_ = nullptr;
ActivityProbe::Listener ActivityProbe::listener_;

namespace {
bool IsInjectedKeyboard(const KBDLLHOOKSTRUCT& data) {
  return (data.flags & LLKHF_INJECTED) != 0;
}

bool IsInjectedMouse(const MSLLHOOKSTRUCT& data) {
  return (data.flags & LLMHF_INJECTED) != 0;
}
}  // namespace

ActivityProbe::ActivityProbe(DWORD parent_pid) : parent_pid_(parent_pid) {}

ActivityProbe::~ActivityProbe() {
  Stop();
}

bool ActivityProbe::Start(Listener listener) {
  if (running_.load()) Stop();
  listener_ = std::move(listener);
  active_ = this;
  keyboard_hook_ = SetWindowsHookExW(WH_KEYBOARD_LL, KeyboardProc, GetModuleHandleW(nullptr), 0);
  mouse_hook_ = SetWindowsHookExW(WH_MOUSE_LL, MouseProc, GetModuleHandleW(nullptr), 0);
  if (!keyboard_hook_ || !mouse_hook_) {
    Stop();
    return false;
  }
  running_.store(true);
  return true;
}

void ActivityProbe::Stop() {
  running_.store(false);
  if (keyboard_hook_) UnhookWindowsHookEx(keyboard_hook_);
  if (mouse_hook_) UnhookWindowsHookEx(mouse_hook_);
  keyboard_hook_ = nullptr;
  mouse_hook_ = nullptr;
  if (active_ == this) active_ = nullptr;
  listener_ = nullptr;
}

bool ActivityProbe::ForegroundBelongsTo(DWORD pid) {
  const HWND foreground = GetForegroundWindow();
  if (!foreground) return false;
  DWORD owner = 0;
  GetWindowThreadProcessId(foreground, &owner);
  return owner == pid;
}

void ActivityProbe::Report(const char* kind) {
  if (!active_ || !active_->running_.load() || !ForegroundBelongsTo(active_->parent_pid_)) return;
  if (active_->listener_) active_->listener_(kind);
  std::fputs(kind, stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

LRESULT CALLBACK ActivityProbe::KeyboardProc(int code, WPARAM wparam, LPARAM lparam) {
  if (code >= 0 && active_ && active_->running_.load()) {
    const auto& data = *reinterpret_cast<const KBDLLHOOKSTRUCT*>(lparam);
    if (!IsInjectedKeyboard(data)) Report("keyboard");
  }
  return CallNextHookEx(nullptr, code, wparam, lparam);
}
LRESULT CALLBACK ActivityProbe::MouseProc(int code, WPARAM wparam, LPARAM lparam) {
  if (code >= 0 && active_ && active_->running_.load()) {
    const auto& data = *reinterpret_cast<const MSLLHOOKSTRUCT*>(lparam);
    if (!IsInjectedMouse(data)) {
      if (wparam == WM_MOUSEMOVE) {
        const ULONGLONG now = GetTickCount64();
        if (now - active_->last_motion_ms_ >= 50) {
          active_->last_motion_ms_ = now;
          Report("mouse");
        }
      } else if (wparam == WM_MOUSEWHEEL || wparam == WM_MOUSEHWHEEL) {
        Report("wheel");
      } else {
        Report("mouse");
      }
    }
  }
  return CallNextHookEx(nullptr, code, wparam, lparam);
}
