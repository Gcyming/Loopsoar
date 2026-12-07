/**
 * 原生「选目录」桥：调用系统文件管理器（ACTION_OPEN_DOCUMENT_TREE）选一个目录，
 * 拿到它在设备上的真实路径，交给宿主 POST /api/workspace/add 登记。
 *
 * 为什么走原生桥而不是 <input type="file" webkitdirectory>：
 * WebView 的文件选择器只能给文件（onShowFileChooser 的 ValueCallback<Uri[]>），
 * 拿不到目录树，也拿不到文件系统路径；只有原生侧能用 DocumentsContract 把
 * tree URI 还原成 /storage/emulated/0/... 这样的真实路径。
 *
 * 协议（与 MainActivity.FolderBridge 约定）：
 *   1. JS 调 window.LoopsoarPickFolder.pickFolder()；
 *   2. 原生在 onActivityResult 后调用 window.__loopsoarFolderPicked(path | null)；
 *   3. 用户取消或原生解析失败时给 null。
 *
 * 注意点是「一次性回调」：原生只会回一次，所以这里必须
 *   · 把回调挂在 window 上（evaluateJavascript 只能看到全局符号）；
 *   · 超时兜底（用户切到别的 App 一直不回来时，Promise 不能永远挂着）；
 *   · 结算后立刻删掉全局回调，避免上一次的残留被下一次的结果误触发。
 */

/** 原生桥对象；非 Android 壳（桌面浏览器、开发环境）里不存在。 */
interface LoopsoarPickFolderBridge {
  pickFolder: () => void;
  /** 选单个文件，回传真实路径（见 native/filePicker.ts）。 */
  pickFile?: () => void;
  /** 选多个文件。 */
  pickFiles?: () => void;
}

declare global {
  interface Window {
    LoopsoarPickFolder?: LoopsoarPickFolderBridge;
    __loopsoarFolderPicked?: (path: string | null) => void;
    /** 选文件的原生回调（见 native/filePicker.ts）。 */
    __loopsoarFilesPicked?: (paths: string[]) => void;
  }
}

/** 等待用户在选择器里点完的上限：60 秒足够翻几层目录，超时即视为放弃。 */
const PICK_TIMEOUT_MS = 60_000;

/**
 * 打开系统目录选择器。
 *
 * 返回选中的绝对路径；没有原生桥（普通浏览器）时返回 null，
 * 用户取消也返回 null——两者对调用方的含义一样：「没选到目录」。
 * 只有超时才 reject，因为那说明桥接坏了，跟用户选择无关，调用方该看到原因。
 */
export function pickFolder(): Promise<string | null> {
  const bridge = typeof window === "undefined" ? undefined : window.LoopsoarPickFolder;
  if (!bridge || typeof bridge.pickFolder !== "function") return Promise.resolve(null);

  return new Promise<string | null>((resolve, reject) => {
    let settled = false;
    let timer = 0;

    const cleanup = (): void => {
      if (timer !== 0) window.clearTimeout(timer);
      timer = 0;
      if (window.__loopsoarFolderPicked === onPicked) delete window.__loopsoarFolderPicked;
    };

    const onPicked = (path: string | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(typeof path === "string" && path.length > 0 ? path : null);
    };

    timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("选择目录超时（60 秒未返回）"));
    }, PICK_TIMEOUT_MS);

    window.__loopsoarFolderPicked = onPicked;
    try {
      bridge.pickFolder();
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}
