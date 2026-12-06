# Loopsoar Android APK 构建笔记（Windows 原生工具链）

> 2026-12-06 / 由 android-packager 落地。目标：在没有 WSL、没有 Gradle、没有新 npm 依赖的 Windows 机器上，
> 把「runtime 目录 + android 工程源码」打成可安装、已签名（v1+v2）的 APK。

## 0. 结论速览

| 项 | 值 |
| --- | --- |
| 脚本 | `_mobile-build/loopsoar-mobile/scripts/build-apk.mjs`（纯 Node，只用 node:child_process / fs / path / crypto / zlib） |
| 工程 | `_mobile-build/loopsoar-mobile/android/`（由 `.../08-构建环境/loopsoar-apk-src` 原样拷入，ASCII 路径） |
| 测试包 | `_mobile-build/out/Loopsoar-pipeline-test.apk`，**34,490,412 字节**，sha256 `ea82ce069ce45d3a83b297ab5086058f7e89a93404ee1c49ae85f8d6db34e38a` |
| 签名 | v1 = true，v2 = true（v3/v3.1/v4 关闭）；证书 SHA-256 `1c4ccd99df118d98d3cc12c143720373719499c3835f81c8b5b8e9c568943d0a` |
| 包/版本 | `com.loopsoar.mobile` / versionCode 4 / versionName 0.3.0 / minSdk 23 / targetSdk 28 |
| 工具链 | build-tools 36.0.0（aapt2/zipalign/d8.jar/apksigner.jar）、platforms/android-36、JDK 21 |

## 1. 一条命令

```bash
cd D:/tool/AI/real-project/Loopsoar
node _mobile-build/loopsoar-mobile/scripts/build-apk.mjs \
  --runtime "_mobile-build/zipx/Loopsoar-PC-交付包-2026-12-06/08-构建环境/android-runtime" \
  --android "_mobile-build/loopsoar-mobile/android" \
  --out     "_mobile-build/out/Loopsoar-0.3.0.apk" \
  --version-name 0.3.0 --version-code 4
```

全部参数见 `node scripts/build-apk.mjs --help`。常用开关：

- `--force-assets`：强制重拷 runtime（默认按 size+mtime 增量跳过）
- `--clean`：连 `.build/apk/assets` 缓存一起删（默认保留，第二次构建省 93MB 复制）
- `--platform android-35`：换 android.jar（已实测同样可行）
- `--keystore/--ks-pass/--ks-key-alias/--ks-key-pass`：换签名；缺省自动生成 `android/keystore/loopsoar-release.jks`
- `SOURCE_DATE_EPOCH=...`：覆盖 dex 条目时间戳（默认取源码最新 mtime，见 §3.12）

产物旁会写一份 `<apk>.build.json`（bytes / sha256 / badging 关键行 / 签名方案 / 证书指纹 / 工具链版本），给 CI 和发布脚本吃。

## 2. 流水线（脚本内部固定 10 步）

```
[1] 同步 runtime -> <work>/assets/runtime      （增量，保留 mtime）
[2] 生成带版本号的 Manifest 副本               （不改原文件）
[3] javac -source 8 -target 8 -encoding UTF-8  -> classes/
[4] aapt2 compile --dir res -o res.zip
[5] aapt2 link -I android.jar -A assets ...    -> unsigned.apk（assets/runtime/** 已在里面）
[6] java -cp d8.jar com.android.tools.r8.D8 --min-api 23 -> dex/classes.dex
[7] 纯 Node 重打包：把 classes.dex 追加进 apk（顺手修 Windows 反斜杠条目名）
[8] zipalign -f -p 4
[9] keytool（缺 keystore 时）+ apksigner sign（v1+v2）
[10] apksigner verify --print-certs + aapt dump badging
```

## 3. 踩到的坑（按血泪程度排序）

### 3.1 ★★★ Windows 版 aapt2 用反斜杠写 assets 条目名（本仓库最大的坑）

`aapt2 link -A assets` 在 Windows 上会把 zip 条目名写成：

```
assets/runtime\bin\node
assets/runtime\lib\libicuuc.so.79
```

APK 规范里条目名只能有 `/`。后果不是「装不上」，而是**运行时静默残废**：
`AssetManager.list("runtime")` 只按前缀匹配，拿到的是一堆含反斜杠的怪名字，
`MainActivity.copyAssetDir()` 递归时会找不到子目录、直接把文件当流打开失败，
最终表现为首次启动卡在「正在解压内核与界面」或抛 `IOException: 运行时缺少 bin/node.real`。

**修法**（脚本 [7] 步内建，不需要改 aapt2）：重写 zip 时把每个条目的名字 `\` → `/`，
同时重建 central directory。脚本会打印 `! 修正 21 个含反斜杠的条目名`。

> 顺带一提：交付包里的 0.2.1 原包如果是 Windows 上打的，很可能也带这个 bug。
> 用 `node -e` 读一下 zip 中央目录即可确认（见 §4 的 `ziplist.cjs` 思路）。

### 3.2 ★★ build-tools 里全是 .exe / .bat，不能想当然 spawn

- `aapt2`、`aapt`、`zipalign` → `aapt2.exe` / `aapt.exe` / `zipalign.exe`（必须带扩展名，或 `shell:true`）。
- `d8`、`apksigner` → 只有 `d8.bat` / `apksigner.bat` + `lib/d8.jar` / `lib/apksigner.jar`。
  **不要**通过 `.bat` 调用：cmd 会重新解析 `^`、`%`、引号，密码里的特殊字符会被吃掉。
  统一走 `java -cp lib/d8.jar com.android.tools.r8.D8 ...` 和 `java -jar lib/apksigner.jar ...`。

### 3.3 ★★ 直接执行 `.mjs` 会被当 shell 脚本

在 Git-Bash / MSYS 里 `./scripts/build-apk.mjs` 走 shebang 失败，报
`line 2: /bin: Is a directory`（把 `/**` 注释当通配符展开了）。永远用 `node scripts/build-apk.mjs ...`。

### 3.4 ★★ MSYS 路径 vs Windows 路径

Git-Bash 里 `/d/tool/...` 传给 spawn 出去的原生 exe 是不认的。脚本统一用 `path.resolve()` 产出
Windows 绝对路径再传给子进程；`--runtime` 之类的入参允许写成相对路径或 MSYS 风格（由 shell 先展开）。

### 3.5 ★★ javac 的参数文件（@argfile）与中文路径

`javac @sources.txt` 读的是平台默认编码的文件；路径里带中文（`Loopsoar-PC-交付包-2026-12-06`）
在非 UTF-8 代码页下会被拆坏，报「找不到文件」。
→ 工程整体拷到 ASCII 路径 `_mobile-build/loopsoar-mobile/android`；参数文件里一律写正斜杠 Windows 绝对路径
（`D:/tool/.../MainActivity.java`，javac 认这个），文件本身按 UTF-8 写。

### 3.6 ★ 没有 zip 库怎么往 APK 里塞 classes.dex

Node 内建足够：`zlib.deflateRawSync`（压缩）、`zlib.crc32`（Node 20.15+/22+ 有，脚本带手写 CRC32 兜底）。
手写 local file header / central directory / EOCD 即可。
**关键优化**：已有条目不要解压再重压，直接按「压缩后的字节」搬运（复制 `compSize` 区间），
否则 90MB payload 每次构建要多花十几秒且可能改变压缩字节导致签名前后不一致。

### 3.7 ★ 大文件复制的稳定性

`node.real` 48MB、`libicudata.so.79` 33MB，共 21 个文件 93.7MB。
用 `fs.copyFileSync`（走 OS 的 copyfile，比流式快且不会半截），复制后 `fs.utimesSync` 回写源 mtime，
这样「size + mtime」增量判断第二次就全部命中（实测第二次构建 assets 复制 0 个文件、跳过 21 个，全流程 12 秒）。

### 3.8 ★ targetSdk 28 与 android-35/36 的 android.jar 不冲突

实测：`aapt2 36.0.0` + `platforms/android-35/android.jar` 与 `android-36/android.jar` 都能
`link --min-sdk-version 23 --target-sdk-version 28` 成功，产物 badging 为 `sdkVersion:'23'` / `targetSdkVersion:'28'`。
**所以 Manifest 一个字没改**：包名 `com.loopsoar.mobile`、minSdk 23、targetSdk 28 全部保持原值。
唯一的副作用是 `compileSdkVersion` 被记成 36（`platformBuildVersionName='16'`），不影响安装与运行。

> targetSdk 28 是刻意的：Android 10+ 的 W^X 限制对 targetSdk < 29 的应用私有目录不生效，
> 内置的 Termux bionic Node 才能在 `filesDir/runtime/bin/node.real` 里 `exec`。

### 3.9 ★ apksigner 默认还会产出 `.idsig`（v4）

不加参数时 `apksigner sign` 会额外生成 `xxx.apk.idsig`（v4 签名），对 targetSdk 28 的包毫无用处还污染产物目录。
已固定 `--v3-signing-enabled false --v4-signing-enabled false`，只留 v1+v2（覆盖 Android 7.0 ~ 15 的安装校验）。

### 3.10 ★ 版本号注入但不改原 Manifest

脚本把 Manifest 读出来、正则替换 `android:versionCode` / `android:versionName`，写到 `<work>/AndroidManifest.xml`，
原文件保持 3 / 0.2.1 不变（保留可追溯的「源」）。同时命令行再显式传一次
`--min-sdk-version 23 --target-sdk-version 28`，避免有人手改了 Manifest 后打包结果悄悄漂移。

### 3.11 ★ JDK 21 的 `-source 8`

JDK 21 仍支持 `-source/-target 8`，只是会告警；用 `-Xlint:-options -nowarn` 静音。
真到 JDK 22+ 移除 source 8 的时候，把 `--src-lang` 提到 11 并在真机回归一次即可（MainActivity 没有 Java 8 独有语法）。

### 3.12 ★ 可重复构建

dex 条目的 DOS 时间戳如果取 `new Date()`，两次构建 APK 的 sha256 会不同（只差 4 个条目的时间戳）。
改成取「源码最新 mtime」或 `SOURCE_DATE_EPOCH` 后，同样输入两次构建 **sha256 完全一致**
（实测连跑两次都是 `ea82ce06...`）。发布脚本可以拿 sha256 做幂等判断。

### 3.13 ★ 校验手段（脚本 [10] 步 + 手工）

```bash
java -jar $BT/lib/apksigner.jar verify --verbose --print-certs out.apk
$BT/aapt.exe dump badging out.apk | head
$BT/aapt.exe dump xmltree out.apk AndroidManifest.xml   # 看 minSdk/targetSdk/versionCode 原始二进制值
$BT/zipalign.exe -c -p 4 out.apk && echo ALIGNED_OK     # 对齐自检
$BT/aapt.exe list out.apk                                # 条目名（检查 §3.1 的反斜杠）
```
本次还做了一次「解压回读 → 与源文件比 sha256」：
`assets/runtime/bin/node.real` 48,429,129 字节 `fca4f1e7…`、`cli.js` `99b50a4e…`、`web/index.html` `c4cf70fd…`
与 runtime 目录**逐字节一致**，说明 aapt2 压缩 → 重打包搬运 → zipalign → 签名 这条链路没有损坏 payload。

关于 `native-code` 行：**本包不会有这一行**——bionic Node 放在 `assets/runtime/`，不在 `lib/<abi>/`，
所以 `aapt dump badging` 不输出 `native-code`。这是设计如此（解压到 filesDir 后 chmod 700 再 exec），不是打包失败。

## 4. 目录与缓存

```
_mobile-build/
  loopsoar-mobile/
    android/                 # 工程副本（ASCII 路径）：AndroidManifest.xml, res/, src/, build.sh(仅参考), README.md(原 0.2.1 说明)
      keystore/loopsoar-release.jks   # 自动生成，签名复用，勿删（换了会导致覆盖安装失败）
      BUILD-NOTES.md         # 本文件
    scripts/build-apk.mjs    # 流水线
    .build/apk/              # 中间物：assets/runtime 缓存(93MB)、classes、dex、res.zip、unsigned/aligned.apk
  out/
    Loopsoar-pipeline-test.apk        # 测试产物
    Loopsoar-pipeline-test.build.json # 构建元数据
```

`.build/apk/assets/runtime` 是刻意保留的增量缓存（93.7MB）。要彻底重来：`--clean`（或直接删 `.build`）。
所有产物都在 `_mobile-build/` 下，仓库根没有新增文件；`packages/` 一行没动。

## 5. 未做 / 已知边界

- `adb devices` 当前无设备，**没有做真机安装与首启解压验证**；等有 arm64 设备时：
  `adb install -r out/Loopsoar-pipeline-test.apk`，首启看「正在解压内核与界面」是否走完并进入 WebView。
- 只打 arm64 runtime（`node.real` 是 aarch64 bionic），x86 模拟器跑不了。
- 没有做 ABI split / app bundle；单包 32.9MB（压缩后）。
- `android/build.sh` 是 Linux 参考实现（build-tools 29.0.3 / python3 合 dex），在 Windows 上不要用，用本脚本。
