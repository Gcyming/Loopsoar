import {
  ScreenAnswerSchema,
  ScreenControlSchema,
  ScreenPickSchema,
  ScreenReviseSchema,
  ScreenStartSchema,
} from "../screen.js";
import type { ChannelBinding } from "../validators.js";

/** 屏幕操纵只接收本机 owner 的受控控制请求；不接收 URL、坐标、脚本或原始帧。 */
export const screenChannels: Record<string, ChannelBinding> = {
  "screen:pick": {
    domain: "screen",
    method: "pick",
    request: ScreenPickSchema,
    sensitive: true,
  },
  "screen:start": {
    domain: "screen",
    method: "start",
    request: ScreenStartSchema,
    sensitive: true,
  },
  "screen:control": {
    domain: "screen",
    method: "control",
    request: ScreenControlSchema,
    sensitive: true,
  },
  "screen:revise": {
    domain: "screen",
    method: "revise",
    request: ScreenReviseSchema,
    sensitive: true,
  },
  "screen:answer": {
    domain: "screen",
    method: "answer",
    request: ScreenAnswerSchema,
    sensitive: true,
  },
};
