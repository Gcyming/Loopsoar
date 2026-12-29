#include "activity.h"

#include <windows.h>

#include <iostream>
#include <string>
#include <thread>

namespace {
DWORD ParentPidFromArgs(int argc, wchar_t** argv) {
  for (int i = 1; i + 1 < argc; i += 1) {
    if (std::wstring(argv[i]) == L"--parent-pid") {
      try {
        return static_cast<DWORD>(std::stoul(argv[i + 1]));
      } catch (...) {
        return 0;
      }
    }
  }
  return 0;
}
}  // namespace

int wmain(int argc, wchar_t** argv) {
  const DWORD parent_pid = ParentPidFromArgs(argc, argv);
  if (parent_pid == 0) return 2;

  ActivityProbe probe(parent_pid);
  if (!probe.Start([](const char*) {})) return 3;

  std::thread watchdog([parent_pid]() {
    HANDLE parent = OpenProcess(SYNCHRONIZE, FALSE, parent_pid);
    if (!parent) {
      std::exit(0);
      return;
    }
    while (WaitForSingleObject(parent, 1000) == WAIT_TIMEOUT) {
      // Parent still owns the probe.
    }
    CloseHandle(parent);
    std::exit(0);
  });
  watchdog.detach();

  MSG message;
  while (GetMessageW(&message, nullptr, 0, 0) > 0) {
    TranslateMessage(&message);
    DispatchMessageW(&message);
  }
  probe.Stop();
  return 0;
}
