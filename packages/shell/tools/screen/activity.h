#pragma once

#include <windows.h>

#include <atomic>
#include <functional>

class ActivityProbe {
 public:
  using Listener = std::function<void(const char* kind)>;

  explicit ActivityProbe(DWORD parent_pid);
  ~ActivityProbe();

  bool Start(Listener listener);
  void Stop();

 private:
  static LRESULT CALLBACK KeyboardProc(int code, WPARAM wparam, LPARAM lparam);
  static LRESULT CALLBACK MouseProc(int code, WPARAM wparam, LPARAM lparam);
  static bool ForegroundBelongsTo(DWORD pid);
  static void Report(const char* kind);

  DWORD parent_pid_;
  HHOOK keyboard_hook_ = nullptr;
  HHOOK mouse_hook_ = nullptr;
  ULONGLONG last_motion_ms_ = 0;
  std::atomic<bool> running_{false};

  static ActivityProbe* active_;
  static Listener listener_;
};
