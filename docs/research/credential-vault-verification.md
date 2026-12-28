# 浏览器登录凭据弹窗修复与验收（2026-12-28）

## 根因

1. **登录密码框被误判成注册/改密**
   - 不少站点（包括截图中的统一身份认证页使用的 Ant Design 组件）会在登录密码框上写
     `autocomplete="new-password"`，用来抑制浏览器原生自动填充。
   - 旧 preload 无条件跳过所有带 `new-password` 的密码框，导致整页不被识别为登录表单：
     既不提示填入已保存账号，也不截取登录提交供保存。
2. **跨站 SSO 登录后待保存快照被丢弃**
   - 登录页与登录成功后的应用页经常不同 origin。旧 `pending-take` 只允许同 origin，
     跨站跳转后主进程里的待保存密码无法取回。
3. **两步登录没有账号提示**
   - 很多站点第一页只有账号输入框和“下一步”，没有密码框。旧识别逻辑只找密码框，
     因此两个步骤都容易错过提示。

## 修复

- 登录识别不再因 `new-password` 直接跳过；仍通过单一密码框、按钮语义和
  “注册/改密”文案排除真正的注册与改密表单。
- 主进程监听浏览器标签页的 `did-navigate` 主帧跳转，并允许新文档用原登录页
  `document.referrer` 作为兜底；只有在同一标签页、目标 origin 被观测到且处于跳转宽限期时，
  才可取回待保存快照。
- 跨站取回后会记录一次性的保存授权：保存卡片只能写回原登录站点的 origin，不能写入跳转后的站点；
  保存成功或用户关闭卡片后立即清理授权。
- 支持两步登录的“仅账号”提示：只填用户名、不解密密码；进入密码步骤后再提示完整账号密码。
- 保存卡片文案展示原登录站点 host，而不是登录成功后跳转页面的 host。

## 真实 Electron 验收

脚本：`node scripts/e2e-credentials.mjs`

覆盖并通过：

1. 登录密码框带 `autocomplete="new-password"`，点击真实登录按钮；
2. 登录成功后跨端口/跨 origin 跳转，弹出“保存密码？”卡片；
3. 点击保存后凭据文件落盘，包含账号摘要但不含明文密码；
4. 返回登录页自动出现“是否填入已保存的账号密码？”；
5. 点击填入后用户名和密码写入真实输入框；
6. 两步登录页出现“是否填入已保存的账号？”，只填账号且不填充密码。

验收截图（本机 `tmp/`）：

- `credential-e2e-save.png`
- `credential-e2e-fill.png`
- `credential-e2e-two-step.png`

主进程单测 `tests/shell/credentialStore.spec.ts` 新增覆盖：

- 同标签页主帧跨站跳转授权；
- referrer 兜底与宽限期；
- 跨站保存只能写回原登录 origin，错误 origin / 无授权保存被拒绝；
- 保存完成或关闭后授权失效。

## 追加修复：同源 iframe 与旧式登录表单（2026-12-28）

### 根因

截图中的校园网自助服务页还有三类旧式结构，前一轮现代登录页验收没有覆盖：

1. 顶层 `/selfservice/` 只放一个同源 iframe；真正登录页经 `entry.jsp` 二次跳到
   `login_self.jsf`。旧 preload 只在顶层文档扫描，且 event listener 只挂顶层文档，
   因此 iframe 内的输入与点击完全不可见。
2. 真实密码框 `#password` 初始为 `display:none`，可见的 `#password_text` 只是占位文本；
   聚焦占位框后站点 JS 才显示真实密码框并转移焦点。
3. 登录按钮是无 `value`/文字的 `<input type="button" class="loginButtonHK" onclick="selfLogin()">`
   并用图片作背景；`selfLogin()` 还直接调用 `form.submit()`（不触发 `submit` 事件），
   且在提交前把密码字段原地替换为 RSA 密文。

### 修复

- 凭据 preload 现在递归扫描同源 `iframe/frame` 文档，事件监听、MutationObserver、
  iframe load 与坐标换算全部按同源文档同步；跨域 iframe 仍跳过，安全边界不变。
- 识别 `realId` 与 `realId + "_text"` 的隐藏真实字段/可见占位框对；填入前先通过聚焦占位框
  触发站点自己的显示逻辑，再写回真实账号密码字段并派发页面事件。
- 登录动作识别兼容无文字按钮（结合 `id/name/class/onclick`）、非 `submit` 控件与
  `form.submit()` 路径；在点击捕获阶段、站点加密之前读取明文密码，只发送到主进程内存待保存区。
- 登录成功判定要求登录界面连续消失 1.5 秒；登录失败回到隐藏密码框页面时不会误弹保存，
  已误弹出的保存卡片也会在登录界面重新出现时自动撤掉并清理待保存快照。

### 验收

- 新增真实 Electron 脚本 `scripts/e2e-credentials-legacy.mjs`，覆盖：
  1. 错误密码返回旧式登录页，1.8 秒内不得出现保存密码卡片；
  2. 正确登录后 iframe 跳到 `/home`，顶层页面弹出“保存密码？”；
  3. 保存后的凭据文件不含明文密码；
  4. 重载后点击可见密码占位框，弹出填入卡片；点击填入后真实账号与密码字段均写回；
- 原有 `scripts/e2e-credentials.mjs`（现代登录页、跨站 SSO、两步登录）继续通过；
- `tests/shell/credentialPreloadGuards.spec.ts` 钉住 iframe 遍历、占位框配对、脚本按钮与失败登录保护。
