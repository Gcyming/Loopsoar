/**
 * 原生「选文件」桥：返回文件在设备上的**真实路径**（不是 content:// URI）。
 *
 * 为什么需要它：技能 / 规则 / 扩展 / 记忆导入都要"读这个文件的字节"。
 * WebView 的 onShowFileChooser 只能把文件作为 URI 交给网页，网页拿不到路径，
 * 内核也就打不开——所以走原生 DocumentsProvider 把它还原成 /storage/... 路径。
 *
 * 协议（与 MainActivity.FolderBridge 约定）：
 *   1. JS 调 window.LoopsoarPickFolder.pickFile() / pickFiles()；
 *   2. 原生在 onActivityResult 后调用 window.__loopsoarFilesPicked(paths)；
 *   3. 用户取消给空数组（不是 null：多选时"没选"和"选了 0 个"是同一件事）。
 */
// 桥对象与全局回调的类型声明在 folderPicker.ts（同一个 window.LoopsoarPickFolder 对象，
// 两个文件各声明一次会让 TS 报「重复属性类型不一致」）。

const PICK_TIMEOUT_MS = 120_000;

/**
 * 选文件。
 *
 * @param multiple true = 多选（批量导入记忆），false = 单选
 * @returns 选中的绝对路径；没有原生桥（桌面浏览器）或用户取消返回空数组
 */
export function pickFiles(multiple = false): Promise<string[]> {
  const bridge = typeof window === "undefined" ? undefined : window.LoopsoarPickFolder;
  if (!bridge) return Promise.resolve([]);
  const invoke = multiple ? bridge.pickFiles : bridge.pickFile;
  if (typeof invoke !== "function") return Promise.resolve([]);

  return new Promise<string[]>((resolve, reject) => {
    let settled = false;
    let timer = 0;

    const cleanup = (): void => {
      if (timer !== 0) window.clearTimeout(timer);
      timer = 0;
      if (window.__loopsoarFilesPicked === onPicked) delete window.__loopsoarFilesPicked;
    };

    const onPicked = (paths: string[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string" && path.length > 0) : []);
    };

    timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("选择文件超时（120 秒未返回）"));
    }, PICK_TIMEOUT_MS);

    window.__loopsoarFilesPicked = onPicked;
    try {
      invoke.call(bridge);
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/** 选单个文件（返回路径或 null）。 */
export async function pickFile(): Promise<string | null> {
  const paths = await pickFiles(false);
  return paths.length > 0 ? paths[0] : null;
}
