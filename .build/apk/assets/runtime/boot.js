/* Android 宿主引导：补 DNS / 临时目录，再加载真正的 mobile-host bundle。 */
"use strict";
const path = require("node:path");
const dns = require("node:dns");
const servers = (process.env.LOOPSOAR_DNS_SERVERS || "223.5.5.5,119.29.29.29")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
try {
  dns.setServers(servers);
} catch (err) {
  console.error("[boot] dns.setServers 失败：", err && err.message);
}
process.argv[1] = path.join(__dirname, "cli.js");
try {
  require(path.join(__dirname, "cli.js"));
} catch (err) {
  console.error("[boot] 宿主启动异常：", err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
}
