import * as React from "react";

/**
 * 元素离开视口/被 display:none 隐藏时返回 false，供 Canvas 动画暂停。
 * 不支持 IntersectionObserver 的环境默认可见，保持功能完整。
 */
export function useOnScreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setVisible(Boolean(entry?.isIntersecting && entry.intersectionRatio > 0));
      },
      { threshold: 0.01 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return visible;
}
