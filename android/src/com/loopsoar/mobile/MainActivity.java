package com.loopsoar.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.net.URLEncoder;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.json.JSONObject;

/**
 * Loopsoar 移动端原生壳（0.3.0）。
 *
 * 设计与 0.2.1 的差别：壳变薄、功能变厚。
 *   · 0.2.1 把「配模型」做在原生设置页，改一次配置就要重启整个 Node 内核；
 *   · 0.3.0 的宿主有设置页（PUT /api/settings）且 LLM 客户端是惰性构建的，
 *     改模型下一轮就生效——原生壳不再需要承担配置 UI，只负责：
 *       解压运行时 → 拉起演示上游 → 拉起宿主 → 用带 token 的地址打开 WebView。
 *   · 保留的能力：模型配置（在 Web 设置页里）、日志、重启内核、清除数据、文件选择（附件）。
 *
 * 安全边界不变：Node 只监听 127.0.0.1；token 只通过 URL hash 注入；日志不打印密钥与 token。
 */
public class MainActivity extends Activity {
    private static final String TAG = "Loopsoar";
    private static final String PREFS = "loopsoar";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_PAIR_CODE = "pair_code";
    /** 运行时内容版本：改了 assets/runtime 就 +1，APP 升级后自动重新解压。 */
    private static final String ASSET_VERSION = "33";
    private static final int HOST_PORT = 8787;
    private static final int DEMO_PORT = 4322;

    // 与 app icon 精确对齐的色板（取色自 icon-1024.png），Web 端 app.css 用的是同一组值。
    private static final int COLOR_INK = Color.rgb(0, 0, 0);
    private static final int COLOR_INK_RAISED = Color.rgb(10, 10, 10);
    private static final int COLOR_INK_LINE = Color.rgb(28, 28, 28);
    private static final int COLOR_EMBER = Color.rgb(252, 151, 45);
    private static final int COLOR_EMBER_SOFT = Color.rgb(247, 155, 69);
    private static final int COLOR_PAPER = Color.rgb(245, 242, 236);
    private static final int COLOR_PAPER_DIM = Color.rgb(138, 128, 113);
    private static final int COLOR_DANGER = Color.rgb(255, 107, 107);

    private static final int REQ_FILE_CHOOSER = 4201;
    /** 选文件并回传**真实路径**（与 REQ_FILE_CHOOSER 不同：那条路只回 content URI 给网页）。 */
    private static final int REQ_FILE_PATH = 4202;
    private static final int REQ_FILES_PATH = 4203;
    /** 目录选择器（ACTION_OPEN_DOCUMENT_TREE）的请求码。 */
    private static final int REQ_FOLDER_PICKER = 4202;

    private SharedPreferences prefs;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView webView;
    private TextView splashText;
    private ProgressBar splashBar;
    private TextView statusChip;

    private Process hostProcess;
    private Process demoProcess;
    private volatile boolean engineReady = false;
    private volatile boolean starting = false;
    private int hostPort = HOST_PORT;
    private String token;
    private String pairCode;
    private ValueCallback<Uri[]> fileCallback;

    private final Object logLock = new Object();
    private final StringBuilder logs = new StringBuilder();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        token = prefs.getString(KEY_TOKEN, null);
        if (token == null || token.length() < 32) {
            token = randomToken();
            prefs.edit().putString(KEY_TOKEN, token).apply();
        }
        pairCode = prefs.getString(KEY_PAIR_CODE, null);
        if (pairCode == null || pairCode.length() != 6) {
            pairCode = String.format("%06d", new SecureRandom().nextInt(1000000));
            prefs.edit().putString(KEY_PAIR_CODE, pairCode).apply();
        }

        // 状态栏/导航栏与品牌底色一致：系统栏和 App 是同一块黑，不出现蓝色描边。
        getWindow().setStatusBarColor(COLOR_INK);
        getWindow().setNavigationBarColor(COLOR_INK);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        root = new FrameLayout(this);
        root.setBackgroundColor(COLOR_INK);
        setContentView(root);

        showSplash("正在启动内置内核…");
        startEngine();
    }

    // ------------------------------------------------------------------ 启动画面

    /**
     * 把 WebView 从它的父容器里摘下来。
     *
     * 为什么必须有这一步：重启内核时 showSplash() 会 root.removeAllViews()，
     * 被摘掉的是装着 WebView 的那个 column——但 WebView 本身仍是 column 的孩子。
     * 随后 showWeb() 新建一个 column 再 addView(webView)，Android 直接抛
     * "The specified child already has a parent. You must call removeView() on the
     * child's parent first."，而这句发生在 UI 线程的 Runnable 里 → 未捕获异常 → 进程退出。
     * 用户看到的就是"点重启内核，App 直接没了"。
     */
    private void detachWebView() {
        if (webView == null) return;
        android.view.ViewParent parent = webView.getParent();
        if (parent instanceof ViewGroup) {
            ((ViewGroup) parent).removeView(webView);
        }
    }

    private void showSplash(String text) {
        engineReady = false;
        detachWebView();
        root.removeAllViews();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(COLOR_INK);
        box.setPadding(dp(28), dp(28), dp(28), dp(28));

        // 启动页直接显示 App 图标本身（用户设计的那个字母标），而不是打一行字。
        // 这样从点击图标到进入 App，视觉是连续的：同一个标志从小到大。
        android.widget.ImageView mark = new android.widget.ImageView(this);
        mark.setImageResource(iconRes());
        mark.setAdjustViewBounds(true);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(dp(96), dp(96));
        box.addView(mark, mlp);

        TextView title = new TextView(this);
        title.setText("Loopsoar");
        title.setTextColor(COLOR_PAPER);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        title.setLetterSpacing(0.02f);
        title.setPadding(0, dp(14), 0, 0);
        box.addView(title);

        TextView sub = new TextView(this);
        sub.setText("内核与工具链都在本机运行");
        sub.setTextColor(COLOR_PAPER_DIM);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, dp(6), 0, 0);
        box.addView(sub);

        splashBar = new ProgressBar(this);
        // 进度圈染成橙色：黑底上的默认蓝圈与品牌完全不搭。
        try {
            splashBar.getIndeterminateDrawable().setColorFilter(COLOR_EMBER, android.graphics.PorterDuff.Mode.SRC_IN);
        } catch (Exception ignored) {
            // 某些 ROM 的自定义 progress drawable 不支持染色，退化为默认色即可
        }
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(dp(38), dp(38));
        blp.topMargin = dp(24);
        box.addView(splashBar, blp);

        splashText = new TextView(this);
        splashText.setText(text);
        splashText.setTextColor(COLOR_PAPER_DIM);
        splashText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        splashText.setGravity(Gravity.CENTER);
        splashText.setPadding(0, dp(16), 0, 0);
        box.addView(splashText);

        Button logsBtn = secondaryButton("查看日志");
        logsBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showLogs();
            }
        });
        LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(dp(140), dp(42));
        llp.topMargin = dp(20);
        llp.gravity = Gravity.CENTER_HORIZONTAL;
        box.addView(logsBtn, llp);

        root.addView(box, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void setSplashText(final String text) {
        appendLog(text);
        ui.post(new Runnable() {
            @Override
            public void run() {
                if (splashText != null && !engineReady) splashText.setText(text);
            }
        });
    }

    private void showFatal(final String message) {
        ui.post(new Runnable() {
            @Override
            public void run() {
                engineReady = false;
                // 与 showSplash 同理：不先摘掉 WebView，恢复时 addView 会因"已有父容器"崩掉。
                detachWebView();
                root.removeAllViews();
                ScrollView scroll = new ScrollView(MainActivity.this);
                LinearLayout box = new LinearLayout(MainActivity.this);
                box.setOrientation(LinearLayout.VERTICAL);
                box.setBackgroundColor(COLOR_INK);
                box.setPadding(dp(22), dp(40), dp(22), dp(22));

                TextView title = new TextView(MainActivity.this);
                title.setText("内核启动失败");
                title.setTextColor(COLOR_DANGER);
                title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
                title.setTypeface(Typeface.DEFAULT_BOLD);
                box.addView(title);

                TextView detail = new TextView(MainActivity.this);
                detail.setText(message + "\n\n" + tailLog(4000));
                detail.setTextColor(COLOR_PAPER);
                detail.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                detail.setTypeface(Typeface.MONOSPACE);
                detail.setTextIsSelectable(true);
                detail.setPadding(0, dp(12), 0, 0);
                box.addView(detail);

                Button retry = secondaryButton("重试启动");
                retry.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        showSplash("正在重新启动…");
                        startEngine();
                    }
                });
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(150), dp(44));
                lp.topMargin = dp(18);
                box.addView(retry, lp);

                scroll.addView(box);
                root.addView(scroll, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }
        });
    }

    // ------------------------------------------------------------------ 引擎

    private void startEngine() {
        if (starting) return;
        starting = true;
        engineReady = false;
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    doStartEngine();
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            starting = false;
                            engineReady = true;
                            showWeb();
                        }
                    });
                } catch (final Throwable err) {
                    Log.e(TAG, "engine start failed", err);
                    appendLog("[启动失败] " + err.getMessage());
                    showFatal(err.getMessage() == null ? err.toString() : err.getMessage());
                    starting = false;
                }
            }
        }, "loopsoar-start");
        thread.start();
    }

    private void doStartEngine() throws Exception {
        stopEngine();
        File runtime = new File(getFilesDir(), "runtime");
        setSplashText("正在准备运行环境…");
        ensureRuntime(runtime);
        // 架构自检：安装包的 node 与设备 ABI 不匹配时，进程会以 139（SIGSEGV）或 126 退出，
        // 日志里只有一行 "exit=139"，用户完全无从判断。这里提前读 ELF 头比对，
        // 直接给出「你装的是 x 版，设备是 y」的可读结论。
        requireAbiMatch(runtime);
        setSplashText("正在启动 Node 内核…");
        hostPort = choosePort(HOST_PORT);

        // 演示上游常驻：它是「没配模型也能先跑通」的兜底，代价是一个 ~40MB 的 Node 进程。
        // 在 Web 设置页里把模式改成 OpenAI/Anthropic 后，宿主会立刻改用真实端点（惰性取客户端），
        // 不需要重启内核——这正是 0.3.0 相对 0.2.1「改配置要重启」的改进。
        int demoPort = choosePort(DEMO_PORT);
        startDemoUpstream(runtime, demoPort);

        File data = new File(getFilesDir(), "engine/data");
        File workspace = new File(getFilesDir(), "engine/workspace");
        mkdirs(data);
        mkdirs(workspace);
        seedWorkspace(workspace);

        List<String> cmd = new ArrayList<String>();
        cmd.add(new File(runtime, "bin/node").getAbsolutePath());
        cmd.add(new File(runtime, "boot.js").getAbsolutePath());
        cmd.add("--port=" + hostPort);
        cmd.add("--host=127.0.0.1");
        cmd.add("--data-dir=" + data.getAbsolutePath());
        cmd.add("--workspace=" + workspace.getAbsolutePath());
        cmd.add("--static-dir=" + new File(runtime, "web").getAbsolutePath());
        cmd.add("--token=" + token);
        cmd.add("--pairing-code=" + pairCode);
        cmd.add("--perm-timeout-ms=300000");
        // 只在「首次启动、还没有 settings.json」时生效：之后以 Web 设置页为准。
        cmd.add("--llm-base=http://127.0.0.1:" + demoPort + "/v1");
        cmd.add("--llm-model=demo-model");

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(runtime);
        pb.redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        // Android 7+ 的 linker 只在默认命名空间里解析 DT_NEEDED，而默认命名空间只含
        // nativeLibraryDir 与系统目录。所以 .so 必须来自 APK 的 lib/<abi>/（安装后由系统解压到
        // nativeLibraryDir）；私有目录里的 lib/ 只作为 desktop / proot 场景的兜底。
        String nativeLib = getApplicationInfo().nativeLibraryDir;
        String privateLib = new File(runtime, "lib").getAbsolutePath();
        // 只把私有 lib 目录放进 LD_LIBRARY_PATH（desktop/proot 兜底）。
        // nativeLibraryDir **不能**加进来：它包含本 ABI 的 .so，混进 LD_LIBRARY_PATH 会让
        // 系统里的 x86_64 辅助程序（dirname、翻译层 runner）尝试加载 arm64 库而崩掉；
        // 而且 nativeLibraryDir 本来就在 linker 的默认搜索路径里，不需要手动指。
        // 把 nativeLibraryDir 落盘：终端里的 node 包装脚本拿不到 ApplicationInfo，
        // 而 ExecEngine 的环境变量白名单会过滤未知键，只能从文件读。
        try {
            writeFile(new File(runtime, ".native-lib-dir"), nativeLib == null ? "" : nativeLib);
        } catch (IOException ignored) {
            // 写不了就退回私有目录 lib
        }
        String bin = new File(runtime, "bin").getAbsolutePath();
        String oldLib = env.get("LD_LIBRARY_PATH");
        env.put("LD_LIBRARY_PATH", oldLib == null || oldLib.length() == 0 ? privateLib : privateLib + ":" + oldLib);
        String oldPath = env.get("PATH");
        env.put("PATH", bin + ":" + (oldPath == null ? "/system/bin:/system/xbin" : oldPath));
        env.put("HOME", getFilesDir().getAbsolutePath());
        env.put("TMPDIR", getCacheDir().getAbsolutePath());
        env.put("SHELL", "/system/bin/sh");
        env.put("TERM", "xterm-256color");
        env.put("LANG", "C.UTF-8");
        env.put("LC_ALL", "C.UTF-8");
        env.put("SSL_CERT_FILE", new File(runtime, "cert.pem").getAbsolutePath());
        env.put("NODE_EXTRA_CA_CERTS", new File(runtime, "cert.pem").getAbsolutePath());
        env.put("NODE_OPTIONS", "--use-openssl-ca");
        env.put("LOOPSOAR_DNS_SERVERS", "223.5.5.5,119.29.29.29");
        env.put("NO_COLOR", "1");

        hostProcess = pb.start();
        pump(hostProcess, "engine");
        // 内核已起：声明"我在干活"，否则切出界面后系统会在几十秒内回收整个进程，
        // 正在跑的那一轮直接消失（用户看到的是"切出去回来，回复没了"）。
        EngineService.start(this);
        appendLog("[engine] port=" + hostPort + " runtime=" + runtime);

        if (!waitForHost(hostPort, 120000)) {
            throw new IOException("内核没有在 120 秒内就绪。最后日志：\n" + tailLog(1800));
        }
    }

    private void startDemoUpstream(File runtime, int port) {
        try {
            List<String> cmd = new ArrayList<String>();
            cmd.add(new File(runtime, "bin/node").getAbsolutePath());
            cmd.add(new File(runtime, "demo-upstream.js").getAbsolutePath());
            cmd.add(String.valueOf(port));
            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.directory(runtime);
            pb.redirectErrorStream(true);
            Map<String, String> env = pb.environment();
            env.put("LD_LIBRARY_PATH", new File(runtime, "lib").getAbsolutePath());
            env.put("TMPDIR", getCacheDir().getAbsolutePath());
            demoProcess = pb.start();
            pump(demoProcess, "demo");
            appendLog("[demo] upstream on 127.0.0.1:" + port);
        } catch (Exception err) {
            // 演示上游起不来不影响真实模型：只在日志里留痕
            appendLog("[demo] 启动失败：" + err.getMessage());
        }
    }

    private boolean waitForHost(int port, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            if (hostProcess != null) {
                try {
                    int exit = hostProcess.exitValue();
                    appendLog("[engine] 进程提前退出，exit=" + exit);
                    return false;
                } catch (IllegalThreadStateException alive) {
                    // 还在跑
                }
            }
            if (healthOk(port) && authorizedOk(port)) return true;
            try {
                Thread.sleep(300);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return false;
    }

    private boolean healthOk(int port) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/health").openConnection();
            c.setConnectTimeout(900);
            c.setReadTimeout(900);
            c.setRequestMethod("GET");
            if (c.getResponseCode() != 200) return false;
            String body = readSmall(c.getInputStream(), 4096);
            return body.contains("\"ok\":true");
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private boolean authorizedOk(int port) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/api/sessions").openConnection();
            c.setConnectTimeout(900);
            c.setReadTimeout(1500);
            c.setRequestProperty("Authorization", "Bearer " + token);
            return c.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private void stopEngine() {
        EngineService.stop(this);
        kill(demoProcess);
        demoProcess = null;
        kill(hostProcess);
        hostProcess = null;
    }

    private void kill(Process p) {
        if (p == null) return;
        try {
            p.destroy();
            for (int i = 0; i < 20; i++) {
                try {
                    p.exitValue();
                    return;
                } catch (IllegalThreadStateException alive) {
                    try {
                        Thread.sleep(50);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            }
            p.destroy();
        } catch (Exception ignored) {
            // 已退出
        }
    }

    // ------------------------------------------------------------------ assets

    private void ensureRuntime(File runtime) throws IOException {
        String version = ASSET_VERSION;
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            version = info.versionCode + "-" + ASSET_VERSION;
        } catch (Exception ignored) {
            // 用默认版本号
        }
        File stamp = new File(runtime, ".asset-version");
        boolean ok = stamp.isFile() && version.equals(readSmallFile(stamp))
                && new File(runtime, "bin/node.real").isFile()
                && new File(runtime, "cli.js").isFile()
                && new File(runtime, "web/index.html").isFile()
                // Python 是后加的：旧包解压过一次就会命中 stamp 而不重解，
                // 所以必须把它的存在也算进"运行时完整"的判据，否则升级后 python3 永远缺。
                && new File(runtime, "python/bin/python3.14").isFile();
        if (!ok) {
            setSplashText("首次启动，正在解压内核与界面（约 100MB）…");
            deleteRecursive(runtime);
            mkdirs(runtime);
            copyAssetDir("runtime", runtime);
            writeFile(stamp, version);
        }
        File node = new File(runtime, "bin/node.real");
        File nodeSh = new File(runtime, "bin/node");
        if (!node.setExecutable(true, false)) chmod(node);
        if (!nodeSh.setExecutable(true, false)) chmod(nodeSh);
        // Python：assets 不保留执行位，包装脚本与真身都要补。
        // 真身漏掉时终端里表现成 "Permission denied"，而日志里看不出是哪个文件。
        for (String py : new String[]{"python3", "python3.14"}) {
            File sh = new File(runtime, "bin/" + py);
            File real = new File(runtime, "python/bin/" + py);
            if (sh.isFile() && !sh.setExecutable(true, false)) chmod(sh);
            if (real.isFile() && !real.setExecutable(true, false)) chmod(real);
        }
        if (!node.isFile()) throw new IOException("运行时缺少 bin/node.real");
        if (!new File(runtime, "web/index.html").isFile()) throw new IOException("运行时缺少 web/index.html");

        // 自检：把每个运行时文件的实际字节数写进日志。
        // 为什么必须做：assets 解压是「静默失败」的重灾区——大文件被截断时既不抛异常也不报错，
        // 下一跳只看到动态链接器说「library not found」，根因被埋掉。
        File[] libFiles = new File(runtime, "lib").listFiles();
        if (libFiles != null) {
            for (File lib : libFiles) appendLog("[assets] lib/" + lib.getName() + " " + lib.length() + " B");
        }
        appendLog("[assets] bin/node.real " + node.length() + " B, web/index.html " +
                new File(runtime, "web/index.html").length() + " B");
    }

    /**
     * 令牌桥：把本机宿主令牌暴露给同源页面。
     *
     * 安全边界：接口只挂在 127.0.0.1 这个 WebView 里，页面本身是本机宿主的静态资源，
     * 外部站点进不来（allowFileAccess=false、shouldOverrideUrlLoading 把外链丢给系统浏览器）。
     * 令牌本来就是喂给这个页面的，桥只是换了条不依赖 URL 的通道。
     */
    private class AuthBridge {
        @JavascriptInterface
        public String authToken() {
            return token == null ? "" : token;
        }

        @JavascriptInterface
        public String hostPort() {
            return String.valueOf(hostPort);
        }

        @JavascriptInterface
        public String versionName() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception err) {
                return "";
            }
        }

        // 下面四个就是原来原生顶栏 ••• 菜单里的动作。
        // 全部 post 到主线程：@JavascriptInterface 的回调跑在 WebView 的 JavaBridge 线程，
        // 直接碰 View / Activity 会抛 "Only the original thread that created a view hierarchy can touch its views"。
        @JavascriptInterface
        public void reloadUi() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) webView.reload();
                }
            });
        }

        @JavascriptInterface
        public void showLogs() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    MainActivity.this.showLogs();
                }
            });
        }

        @JavascriptInterface
        public void restartEngine() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    showSplash("正在重启内核…");
                    startEngine();
                }
            });
        }

        @JavascriptInterface
        public void wipeData() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    confirmWipe();
                }
            });
        }
    }

    /** 读 bin/node.real 的 ELF e_machine，与 Build.SUPPORTED_ABIS 比对；不匹配抛可读异常。 */
    private void requireAbiMatch(File runtime) throws IOException {
        File node = new File(runtime, "bin/node.real");
        int machine = readElfMachine(node);
        if (machine == 0) return; // 读不出就交给运行时自己报错，不阻断启动
        String wanted = machine == 183 ? "arm64-v8a" : machine == 62 ? "x86_64" : "unknown-" + machine;
        boolean ok = false;
        for (String abi : Build.SUPPORTED_ABIS) {
            if (wanted.equals(abi)) { ok = true; break; }
        }
        if (!ok) {
            String device = Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "未知";
            appendLog("[abi] 安装包=" + wanted + " 设备=" + device);
            throw new IOException("安装包架构不匹配：本包是 " + wanted + " 版，设备是 " + device
                    + "。请换装对应架构的安装包（arm64 真机 / x86_64 模拟器）。");
        }
        appendLog("[abi] " + wanted + " ✓");
    }

    /** ELF e_machine（小端）；不是 ELF 返回 0。183=EM_AARCH64，62=EM_X86_64。 */
    private int readElfMachine(File file) {
        java.io.InputStream in = null;
        try {
            in = new java.io.FileInputStream(file);
            byte[] head = new byte[20];
            int n = in.read(head);
            if (n < 20) return 0;
            if (head[0] != 0x7f || head[1] != 'E' || head[2] != 'L' || head[3] != 'F') return 0;
            return (head[18] & 0xff) | ((head[19] & 0xff) << 8);
        } catch (Exception ignored) {
            return 0;
        } finally {
            closeQuietly(in);
        }
    }

    private void copyAssetDir(String assetPath, File dest) throws IOException {
        String[] children = getAssets().list(assetPath);
        if (children == null || children.length == 0) {
            mkdirs(dest.getParentFile());
            InputStream in = getAssets().open(assetPath);
            OutputStream out = new FileOutputStream(dest);
            try {
                copy(in, out);
            } finally {
                closeQuietly(in);
                closeQuietly(out);
            }
            return;
        }
        mkdirs(dest);
        for (String child : children) {
            copyAssetDir(assetPath + "/" + child, new File(dest, child));
        }
    }

    private void chmod(File file) {
        try {
            Process p = Runtime.getRuntime().exec(new String[]{"/system/bin/chmod", "700", file.getAbsolutePath()});
            p.waitFor();
        } catch (Exception ignored) {
            // 某些设备没有 chmod；setExecutable 已尽力
        }
    }

    private void seedWorkspace(File workspace) {
        File readme = new File(workspace, "README.md");
        if (readme.isFile()) return;
        try {
            writeFile(readme, "# Loopsoar 工作区\n\n"
                    + "Agent 在这个目录里读写文件、跑命令。\n"
                    + "所有数据只保存在本机应用私有目录。\n\n"
                    + "## 让它按你的规矩干活\n\n"
                    + "在本文件里写规则（例如「不要修改 dist/ 下的文件」「只能用 pnpm」），"
                    + "下一轮就会作为硬约束生效——它们会被编译成执行前的拒绝，而不只是提示。\n");
        } catch (IOException ignored) {
            // 工作区不可写不影响启动
        }
    }

    // ------------------------------------------------------------------ WebView

    private void showWeb() {
        if (!engineReady) return;
        root.removeAllViews();
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setBackgroundColor(COLOR_INK);

        // 原生顶栏已移除：它的三个按钮（Logo/状态/•••）与 Web 端顶栏重复，
        // 两行叠在一起白吃掉 42dp。••• 里的功能搬到设置 → 关于（走下面的 JS 桥）。
        if (webView == null) {
            webView = new WebView(this);
            webView.setBackgroundColor(COLOR_INK);
            configureWebView(webView);
        } else {
            // 防御：正常路径已经在 showSplash 里摘过了，这里再兜一次，
            // 免得以后有人加一条"不经过 showSplash 的 showWeb"又踩同一个坑。
            detachWebView();
        }
        column.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        root.addView(column, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        String url = "http://127.0.0.1:" + hostPort + "/#token=" + urlEncode(token);
        appendLog("[ui] load http://127.0.0.1:" + hostPort + "/ （token 已隐藏）");
        webView.loadUrl(url);
    }

    private LinearLayout buildBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(12), 0, dp(6), 0);
        bar.setBackgroundColor(COLOR_INK);

        // 顶栏保留极小号 logo：12dp 的圆角方标，配合文字构成品牌锚点。
        android.widget.ImageView dot = new android.widget.ImageView(this);
        dot.setImageResource(iconRes());
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(18), dp(18));
        dotLp.rightMargin = dp(8);
        bar.addView(dot, dotLp);

        TextView brand = new TextView(this);
        brand.setText("Loopsoar");
        brand.setTextColor(COLOR_PAPER);
        brand.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        brand.setTypeface(Typeface.DEFAULT_BOLD);
        brand.setLetterSpacing(0.01f);
        bar.addView(brand, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        statusChip = new TextView(this);
        statusChip.setText("本机内核");
        statusChip.setTextColor(COLOR_PAPER_DIM);
        statusChip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        bar.addView(statusChip);

        Button menu = barButton("•••");
        menu.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        menu.setLetterSpacing(0.15f);
        menu.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showMenu();
            }
        });
        bar.addView(menu);
        return bar;
    }

    private void showMenu() {
        final String[] items = new String[]{"刷新界面", "查看内核日志", "重启内核", "在当前浏览器打开", "清除全部数据"};
        new AlertDialog.Builder(this)
                .setItems(items, new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        switch (which) {
                            case 0:
                                if (webView != null) webView.reload();
                                break;
                            case 1:
                                showLogs();
                                break;
                            case 2:
                                showSplash("正在重启内核…");
                                startEngine();
                                break;
                            case 3:
                                try {
                                    startActivity(new Intent(Intent.ACTION_VIEW,
                                            Uri.parse("http://127.0.0.1:" + hostPort + "/#token=" + urlEncode(token))));
                                } catch (Exception err) {
                                    toast("没有可用的浏览器");
                                }
                                break;
                            default:
                                confirmWipe();
                                break;
                        }
                    }
                })
                .show();
    }

    private void confirmWipe() {
        new AlertDialog.Builder(this)
                .setTitle("清除全部数据？")
                .setMessage("聊天记录、工作区文件、模型配置与本机记忆都会删除，无法恢复。")
                .setNegativeButton("取消", null)
                .setPositiveButton("删除", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        stopEngine();
                        deleteRecursive(new File(getFilesDir(), "engine"));
                        deleteRecursive(new File(getFilesDir(), "runtime/.asset-version"));
                        toast("已清除，正在重启");
                        showSplash("正在重启…");
                        startEngine();
                    }
                })
                .show();
    }

    // lint 默认会为 addJavascriptInterface 报安全告警：这里是有意为之，
    // 桥只暴露一个无参 pickFolder()，拿不到任何 Java 对象引用。
    @SuppressLint("AddJavascriptInterface")
    private void configureWebView(WebView view) {
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }
        // 目录选择桥：Web 端 window.LoopsoarPickFolder.pickFolder() → 系统目录选择器。
        // 放在 setWebChromeClient 之前：接口在 loadUrl 之前挂好即可生效。
        view.addJavascriptInterface(new FolderBridge(), "LoopsoarPickFolder");
        // 令牌桥：URL hash 是「一次性」的（App 读到就 replaceState 抹掉），
        // 而 WebView 恢复页面、或 fragment 在文档加载后才被应用时，hash 可能已经不在。
        // 那时页面只剩 localStorage；新装用户 localStorage 还是空的 → 落到配对页。
        // 这个桥让 Web 端总能问到本机令牌，与 hash 是否还在无关。
        view.addJavascriptInterface(new AuthBridge(), "LoopsoarNative");
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                if (msg != null) appendLog("[web] " + msg.message());
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    startActivityForResult(Intent.createChooser(intent, "选择要发送的文件"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception err) {
                    fileCallback = null;
                    return false;
                }
            }
        });
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                if (url == null) return false;
                if (url.startsWith("http://127.0.0.1:" + hostPort)) return false;
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {
                        // 外部浏览器不可用就留在应用内
                    }
                    return true;
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                // 兜底：主页加载完成后主动把 hash 补回去一次。
                // 有些 WebView 在恢复页面时把 fragment 丢掉，而 JS 已经跑过（读到空 hash → 配对页）。
                // 补之后页面监听的 hashchange 会把它再吸收一次，用户不会看到配对页。
                if (url == null || !url.contains("127.0.0.1:" + hostPort)) return;
                if (url.contains("token=")) return;
                v.post(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            v.evaluateJavascript(
                                    "if(!location.hash)location.hash='token='+" + jsString(token) + ";", null);
                        } catch (Exception ignored) {
                            // 页面已销毁：无需处理
                        }
                    }
                });
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    appendLog("[web] load error " + error.getDescription());
                }
            }

            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                handler.cancel();
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
            if (fileCallback != null) {
                fileCallback.onReceiveValue(result);
                fileCallback = null;
            }
            return;
        }
        if (requestCode == REQ_FILE_PATH || requestCode == REQ_FILES_PATH) {
            java.util.List<String> picked = new java.util.ArrayList<String>();
            if (resultCode == RESULT_OK && data != null) {
                // 多选走 ClipData，单选走 getData()——两者都要处理：
                // 有些 ROM 在多选时只填 ClipData，单选时只填 Data。
                android.content.ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        String path = pathFromUri(clip.getItemAt(i).getUri());
                        if (path != null) picked.add(path);
                    }
                }
                if (picked.isEmpty() && data.getData() != null) {
                    String path = pathFromUri(data.getData());
                    if (path != null) picked.add(path);
                }
            }
            deliverPickedPaths(picked.toArray(new String[0]));
            return;
        }
        if (requestCode == REQ_FOLDER_PICKER) {
            String path = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri tree = data.getData();
                path = folderPathFromTree(tree);
                if (path == null) appendLog("[picker] 所选目录无法解析为本地路径");
                // 持久化授权：尽力而为。内核走的是文件路径而不是 content URI，
                // 授权失败不影响登记，只是以后再次选同一目录时可能再弹一次确认。
                try {
                    getContentResolver().takePersistableUriPermission(tree,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                } catch (Exception ignored) {
                    // 没有授予 persistable 权限
                }
            }
            deliverPickedFolder(path);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ------------------------------------------------------------------ 目录选择

    /**
     * JS 桥：window.LoopsoarPickFolder.pickFolder()。
     *
     * 为什么需要它：WebView 的 onShowFileChooser 只能选文件（ValueCallback&lt;Uri[]&gt;），
     * 选不了目录树；而「把某个目录登记成工作区」要的正是 ACTION_OPEN_DOCUMENT_TREE 的 tree URI。
     *
     * 线程：@JavascriptInterface 方法跑在 WebView 的 JavaBridge 线程上，
     * 而 startActivityForResult 必须在 UI 线程，所以统一 post 到 ui Handler。
     * 只暴露这一个无参方法：不返回任何 Java 对象引用，结果异步走 __loopsoarFolderPicked 回传。
     */
    private class FolderBridge {
        @JavascriptInterface
        public void pickFolder() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    openFolderPicker();
                }
            });
        }

        /**
         * 选**单个文件**并返回它在设备上的真实路径。
         *
         * 为什么不复用 WebView 的 onShowFileChooser：那条路只能把文件作为
         * content:// URI 交给网页，网页拿不到路径，也就没法让内核去读它
         * （技能/规则/扩展的导入都要「读这个文件的字节」）。
         */
        @JavascriptInterface
        public void pickFile() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    openFilePickerForPath();
                }
            });
        }

        /** 选多个文件（批量导入记忆）。逐个回传路径数组。 */
        @JavascriptInterface
        public void pickFiles() {
            ui.post(new Runnable() {
                @Override
                public void run() {
                    openFilePickerForPaths(true);
                }
            });
        }
    }

    /**
     * 打开系统文件选择器，结果在 onActivityResult 里按 URI 还原成真实路径。
     *
     * 为什么 ACTION_GET_CONTENT 而不是 ACTION_OPEN_DOCUMENT：前者在所有 ROM 上都有
     * （包括没有 DocumentsUI 的裁剪系统），后者在个别 ROM 上会直接抛 ActivityNotFound。
     * 代价是拿不到持久授权——但我们只要"读一次字节"，不需要长期持有。
     */
    private void openFilePickerForPath() {
        openFilePickerForPaths(false);
    }

    private void openFilePickerForPaths(boolean multiple) {
        try {
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.setType("*/*");
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(Intent.createChooser(intent, "选择文件"), multiple ? REQ_FILES_PATH : REQ_FILE_PATH);
        } catch (Exception err) {
            appendLog("[picker] 打开文件选择器失败：" + err.getMessage());
            deliverPickedPaths(new String[0]);
        }
    }

    /**
     * content:// URI → 设备真实路径。
     *
     * 两条路都试：
     *   1) MediaStore / Download 这类 provider 的 `_data` 列（绝大多数文件管理器会给）；
     *   2) 兜底：把内容复制到应用缓存目录，返回那个副本的路径。
     * 第二条是必要的——Android 10+ 的分区存储下很多 provider 不再暴露 _data，
     * 而没有路径内核就读不到文件。复制一份的代价（几 KB~几 MB）远小于"选了但用不了"。
     */
    private String pathFromUri(Uri uri) {
        if (uri == null) return null;
        String scheme = uri.getScheme();
        if (scheme == null || "file".equals(scheme)) return uri.getPath();
        // ① 查 _data 列
        android.database.Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri, new String[]{"_data"}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex("_data");
                if (index >= 0) {
                    String data = cursor.getString(index);
                    if (data != null && data.length() > 0) return data;
                }
            }
        } catch (Exception ignored) {
            // provider 不支持 _data：走复制
        } finally {
            if (cursor != null) cursor.close();
        }
        // ② 复制到缓存目录
        InputStream in = null;
        OutputStream out = null;
        try {
            String name = queryDisplayName(uri);
            File dir = new File(getCacheDir(), "picked");
            mkdirs(dir);
            File target = new File(dir, System.currentTimeMillis() + "-" + name);
            in = getContentResolver().openInputStream(uri);
            if (in == null) return null;
            out = new FileOutputStream(target);
            copy(in, out);
            return target.getAbsolutePath();
        } catch (Exception err) {
            appendLog("[picker] 无法解析文件路径：" + err.getMessage());
            return null;
        } finally {
            closeQuietly(in);
            closeQuietly(out);
        }
    }

    /** provider 里的显示名（复制到缓存时用来保留扩展名）。 */
    private String queryDisplayName(Uri uri) {
        android.database.Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri, null, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String name = cursor.getString(index);
                    if (name != null && name.length() > 0) return name.replaceAll("[^A-Za-z0-9._-]", "_");
                }
            }
        } catch (Exception ignored) {
            // 拿不到就用时间戳命名
        } finally {
            if (cursor != null) cursor.close();
        }
        return "picked.bin";
    }

    /** 把选中的路径回给网页（一次性全局回调，与目录选择同一套约定）。 */
    private void deliverPickedPaths(String[] paths) {
        StringBuilder json = new StringBuilder("[");
        for (int i = 0; i < paths.length; i++) {
            if (i > 0) json.append(",");
            json.append(paths[i] == null ? "null" : "\"" + paths[i].replace("\\", "\\\\").replace("\"", "\\\"") + "\"");
        }
        json.append("]");
        final String script = "(function(){ var cb=window.__loopsoarFilesPicked; if(cb) cb(" + json + "); })()";
        ui.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) webView.evaluateJavascript(script, null);
            }
        });
    }

    private void openFolderPicker() {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            // 读写都申请：登记成工作区之后，内核要在里面建目录、写文件。
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(intent, REQ_FOLDER_PICKER);
        } catch (Exception err) {
            // 裁剪 ROM 可能没有 DocumentsUI：按「取消」回 null，前端不会一直挂着等
            appendLog("[picker] 打开目录选择器失败：" + err.getMessage());
            deliverPickedFolder(null);
        }
    }

    /**
     * tree URI → 设备真实路径。
     *
     * DocumentsContract 的 tree id 形如 "primary:Projects/foo" 或 "1234-5678:bar"：
     *   · 冒号前是 volumeId，"primary" 是应用可见的主外部存储（内部共享存储的 /sdcard）；
     *   · 其它 volumeId（SD 卡、U 盘）挂在 /storage/&lt;volumeId&gt;；
     *   · 冒号后是相对该卷根的路径，选的就是卷根时为空串。
     * 解析不出来（第三方 DocumentsProvider、异常）返回 null，由调用方回「取消」。
     */
    private String folderPathFromTree(Uri tree) {
        if (tree == null) return null;
        String volumeId;
        String relative;
        try {
            String documentId = DocumentsContract.getTreeDocumentId(tree);
            if (documentId == null) return null;
            int colon = documentId.indexOf(':');
            if (colon < 0) {
                // 少数第三方 DocumentsProvider 直接给绝对路径
                return documentId.startsWith("/") ? documentId : null;
            }
            volumeId = documentId.substring(0, colon);
            relative = documentId.substring(colon + 1);
        } catch (Exception err) {
            appendLog("[picker] 解析 tree URI 失败：" + err.getMessage());
            return null;
        }
        if (volumeId.length() == 0) return null;
        File base;
        if ("primary".equalsIgnoreCase(volumeId)) {
            base = Environment.getExternalStorageDirectory();
        } else {
            base = new File("/storage/" + volumeId);
        }
        if (base == null) return null;
        File target = relative.length() == 0 ? base : new File(base, relative);
        // 这里不拿 isDirectory() 当门槛：Android 11+ 的分区存储会让未授权的路径探测返回 false，
        // 但目录其实存在。存在性/是否目录交给宿主 workspaces.add() 判，失败时能给出可读原因。
        return target.getAbsolutePath();
    }

    /** 把选择结果回传给 Web 端；path 为 null 表示取消/解析失败。 */
    private void deliverPickedFolder(final String path) {
        if (path != null) appendLog("[picker] 已选择目录：" + path);
        final WebView view = webView;
        if (view == null) return;
        final String literal = path == null ? "null" : JSONObject.quote(path);
        view.post(new Runnable() {
            @Override
            public void run() {
                try {
                    // && 短路：页面还没挂上回调（例如 WebView 刚重建）时什么也不做
                    view.evaluateJavascript(
                            "window.__loopsoarFolderPicked&&window.__loopsoarFolderPicked(" + literal + ")", null);
                } catch (Exception err) {
                    appendLog("[picker] 回传失败：" + err.getMessage());
                }
            }
        });
    }

    // ------------------------------------------------------------------ 日志

    private void showLogs() {
        final String text = tailLog(12000);
        TextView tv = new TextView(this);
        tv.setText(text.length() == 0 ? "（暂无日志）" : text);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        tv.setTypeface(Typeface.MONOSPACE);
        tv.setTextColor(COLOR_PAPER);
        tv.setBackgroundColor(Color.rgb(8, 10, 14));
        tv.setTextIsSelectable(true);
        tv.setPadding(dp(12), dp(12), dp(12), dp(12));
        ScrollView sv = new ScrollView(this);
        sv.addView(tv);
        new AlertDialog.Builder(this)
                .setTitle("内核日志（不含密钥与 token）")
                .setView(sv)
                .setPositiveButton("关闭", null)
                .setNeutralButton("复制", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        try {
                            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                            cm.setPrimaryClip(ClipData.newPlainText("Loopsoar 日志", text));
                            toast("日志已复制");
                        } catch (Exception ignored) {
                            // 剪贴板不可用不影响
                        }
                    }
                })
                .show();
    }

    // ------------------------------------------------------------------ 生命周期

    @Override
    protected void onResume() {
        super.onResume();
        // 回到前台：若内核还在跑，确保前台服务也活着（服务可能被系统杀过）。
        if (engineReady) EngineService.start(this);
    }

    @Override
    protected void onDestroy() {
        if (isFinishing()) {
            stopEngine();
            if (webView != null) {
                webView.destroy();
                webView = null;
            }
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && engineReady && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    // ------------------------------------------------------------------ UI 小工具

    private Button secondaryButton(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(COLOR_PAPER);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        b.setBackground(rounded(COLOR_INK_RAISED, dp(10)));
        return b;
    }

    /**
     * 取启动图标资源 id。
     *
     * 为什么不用 R.mipmap.ic_launcher：这套打包流水线是 javac → aapt2 link → d8，
     * R.java 由 aapt2 生成、晚于 javac，直接引 R 会「找不到符号」。
     * 用 getIdentifier 在运行时查，既避免依赖生成顺序，也能在图标改名时优雅退化。
     */
    private int iconRes() {
        int res = getResources().getIdentifier("ic_launcher", "mipmap", getPackageName());
        if (res != 0) return res;
        res = getResources().getIdentifier("ic_launcher", "drawable", getPackageName());
        if (res != 0) return res;
        return android.R.drawable.sym_def_app_icon;
    }

    private Button barButton(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(COLOR_EMBER);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        b.setBackgroundColor(Color.TRANSPARENT);
        b.setPadding(dp(8), 0, dp(8), 0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        return b;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(radius);
        return d;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    private void toast(String msg) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
    }

    private void appendLog(String line) {
        if (line == null) return;
        Log.i(TAG, line);
        synchronized (logLock) {
            if (logs.length() > 120000) logs.delete(0, logs.length() - 80000);
            logs.append(line).append('\n');
        }
    }

    private String tailLog(int max) {
        synchronized (logLock) {
            String s = logs.toString();
            return s.length() <= max ? s : s.substring(s.length() - max);
        }
    }

    private void pump(final Process process, final String tag) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                BufferedReader reader = null;
                try {
                    reader = new BufferedReader(new InputStreamReader(process.getInputStream(), "UTF-8"));
                    String line;
                    while ((line = reader.readLine()) != null) appendLog("[" + tag + "] " + line);
                } catch (Exception ignored) {
                    // 进程退出
                } finally {
                    closeQuietly(reader);
                }
            }
        }, "loopsoar-log-" + tag);
        t.setDaemon(true);
        t.start();
    }

    private int choosePort(int start) {
        for (int p = start; p < start + 40; p++) {
            ServerSocket socket = null;
            try {
                socket = new ServerSocket(p, 1, InetAddress.getByName("127.0.0.1"));
                return p;
            } catch (Exception ignored) {
                // 被占用，试下一个
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                        // ignore
                    }
                }
            }
        }
        return start;
    }

    private String randomToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder();
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    /** 生成 JS 字符串字面量（带引号）；令牌只含十六进制，这里仍做转义以防未来改动。 */
    private String jsString(String value) {
        if (value == null) return "''";
        return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    private String urlEncode(String value) {
        try {
            return URLEncoder.encode(value, "UTF-8");
        } catch (Exception err) {
            return value;
        }
    }

    private String readSmall(InputStream in, int max) throws IOException {
        byte[] buffer = new byte[max];
        int read = in.read(buffer);
        if (read <= 0) return "";
        return new String(buffer, 0, read, "UTF-8");
    }

    private String readSmallFile(File file) {
        InputStream in = null;
        try {
            in = new java.io.FileInputStream(file);
            return readSmall(in, 256).trim();
        } catch (Exception err) {
            return "";
        } finally {
            closeQuietly(in);
        }
    }

    private void writeFile(File file, String text) throws IOException {
        mkdirs(file.getParentFile());
        FileOutputStream out = new FileOutputStream(file);
        try {
            out.write(text.getBytes("UTF-8"));
            out.flush();
        } finally {
            closeQuietly(out);
        }
    }

    private void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[32768];
        int read;
        while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
    }

    private void mkdirs(File dir) {
        if (dir != null && !dir.isDirectory()) dir.mkdirs();
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursive(child);
            }
        }
        target.delete();
    }

    private void closeQuietly(java.io.Closeable c) {
        if (c == null) return;
        try {
            c.close();
        } catch (IOException ignored) {
            // ignore
        }
    }
}
