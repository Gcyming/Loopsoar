/**
 * 浮层压住原生网页时的静态底图与网页列基础样式。
 *
 * 侧栏拖拽不再走这里：页面保持实时，不被截图冻结。只有确实覆盖网页的短时菜单
 * 才使用截图底图，避免 WebContentsView 把 DOM 菜单盖住。
 */
import type * as React from "react";
import { styles } from "./appStyles.js";

export function pageColumnInnerStyle(): React.CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    flex: "1 1 auto",
    width: "100%",
    minWidth: 0,
    minHeight: 0,
    position: "relative",
  };
}

export function PageFreezeOverlays(props: {
  popoverOverPage: boolean;
  browserPreview: string | null;
}): React.JSX.Element {
  const { popoverOverPage, browserPreview } = props;
  return popoverOverPage && browserPreview ? (
    <div data-testid="browser-popover-preview" style={styles.browserFreeze} aria-hidden="true">
      <img src={browserPreview} alt="" style={styles.browserFreezeImage} />
    </div>
  ) : (
    <></>
  );
}
