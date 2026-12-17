/**
 * 守卫：手机端与 PC 端版本必须一致。
 *
 * 为什么单独一条：版本只加在不该加的地方会造成「我明明装了最新包，界面上却看不出区别」——
 * 这次就发生了（只加 versionCode、versionName 一直 0.0.2，用户无法分辨）。
 * 两端报同一个号，用户才能自己对上。
 */
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "../../packages/shell/src/shared/brand.ts";
import { MOBILE_HOST_APP_VERSION } from "../../packages/mobile-host/src/protocol.ts";

describe("跨端版本一致", () => {
  it("手机宿主与桌面端报同一个版本号", () => {
    expect(MOBILE_HOST_APP_VERSION).toBe(APP_VERSION);
  });
});
