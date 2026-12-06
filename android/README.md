# Loopsoar Android — 内置内核版（0.2.1）

原生 Java WebView 壳 + **打包在 APK 内部的 Node 24 与 Loopsoar mobile-host**。
不需要电脑，不需要外部宿主，不需要配对码。

## 目录

- `src/com/loopsoar/mobile/MainActivity.java` — 原生壳：首次配置页、解压 assets/runtime、启动内置 Node 宿主、WebView 加载、日志/模型设置。
- `AndroidManifest.xml` — 包名 com.loopsoar.mobile，versionCode 3 / versionName 0.2.1，minSdk 23 / targetSdk 28。
- `assets/runtime/` — 由 /root/work/android-runtime 复制而来：
  - `bin/node.real` — Termux bionic Node 24.23.0（arm64）；
  - `bin/node` — 设置 LD_LIBRARY_PATH 的 shell 包装（终端/ops_run_code 使用）；
  - `lib/*.so` — Node 依赖的 bionic 库（含 ICU、OpenSSL、libc++_shared）；
  - `boot.js` — 把 argv[1] 指向 cli.js 后启动宿主；
  - `cli.js` — esbuild 打成的 mobile-host 单文件 bundle；
  - `demo-upstream.js` — 演示模式内置假上游（OpenAI 兼容 SSE，不联网）；
  - `web/` — 最新 mobile-ui 构建产物；
  - `cert.pem` — CA bundle。
- `build.sh` — javac → aapt2 → d8 → 合 dex → zipalign → apksigner。
- `loopsoar-release.jks` — 内测签名（alias loopsoar）。

## 构建

依赖：

- JDK 17+
- Android SDK build-tools 29.0.3（aapt2 / zipalign / apksigner）
- android.jar（platform-23）
- d8（build-tools 34 的 jar 可用）

```bash
# 先构建 mobile-ui 与 mobile-host bundle，再同步到 assets/runtime（见仓库 docs/mobile/ARCHITECTURE.md）
bash build.sh
# 输出：out/Loopsoar-0.2.1.apk
```

最终包：34,490,412 字节，sha256 `0ff2b6c30ebfd9b9057cbdd8d5171ba3cc6cf6ae95cd5c91c8b6bd75789270d8`。

## 启动流程

1. 首次启动解压 assets/runtime 到 `filesDir/runtime`（ASSET_VERSION 戳控制是否重解压，当前为 4）；
2. 演示模式额外启动内置假上游；真实模式把 base/model/key 通过环境变量传给宿主；
3. `bin/node boot.js cli.js ...` 启动 mobile-host，监听 127.0.0.1 随机可用端口；
4. 轮询 /api/health 与带 Bearer 的 /api/sessions，确认后 WebView 打开
   `http://127.0.0.1:<port>/#token=<token>`，前端首屏直接进入已配对状态。

## 已知边界

- 只支持 arm64；
- targetSdk 28（为了允许在应用私有目录执行 Termux 二进制；Android 10+ 的 W^X 限制不适用于该 target）；
- 没有后台服务，退出即停；
- browser_* 工具不注册；终端无完整 PTY；
- 真机验证需要用户实际安装，开发机 proot 无法执行 bionic Node。
