import { z } from "zod";
import { PasswordEntryIdSchema, PasswordUpdateSchema } from "../validators.js";
import type { ChannelBinding } from "../validators.js";

/** passwords 域仅由应用受信渲染器使用；密码明文不进入任何响应或事件。 */
export const passwordsChannels: Record<string, ChannelBinding> = {
  "passwords:list": {
    domain: "passwords",
    method: "list",
    request: null,
    sensitive: true,
  },
  "passwords:update": {
    domain: "passwords",
    method: "update",
    request: PasswordUpdateSchema,
    sensitive: true,
  },
  "passwords:remove": {
    domain: "passwords",
    method: "remove",
    request: PasswordEntryIdSchema,
    sensitive: true,
  },
};
