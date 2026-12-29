import * as React from "react";
import { Icon } from "./Icon.js";
import { fileIconForPath } from "./fileIcons.js";

export default function FileTypeIcon({
  path,
  size = 15,
  style,
}: {
  path: string;
  size?: number;
  style?: React.CSSProperties;
}): React.ReactElement {
  const spec = fileIconForPath(path);
  return (
    <span
      data-file-kind={spec.kind}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", flex: "none", ...style }}
    >
      <Icon name={spec.icon} size={size} style={{ color: spec.color }} />
    </span>
  );
}
