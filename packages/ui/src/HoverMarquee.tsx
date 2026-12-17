/**
 * 长文本单元格：未悬停时单行省略号；悬停整行且确实溢出时，按阅读顺序循环滚动。
 *
 * 为什么抽成独立文件：浏览器浮层（标签页 / 最近关闭）和模型菜单（供应商名 / 模型名）
 * 需要同一套行为，复制两份必然漂移。这里只做 transform，不改变布局宽度，
 * 因此不会出现横向滚动条，也不会把相邻徽标挤到下一行。
 *
 * 触发范围由 `triggerSelector` 决定（默认浮层整行 `.chrome-pop-item`）：
 * 用户在整行上悬停即开始滚动，而不是必须把鼠标压在文字上。
 */
import * as React from "react";

export interface HoverMarqueeProps {
  text: string;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
  /** 从文本节点向上 closest 的悬停容器选择器；找不到时退化为自身。 */
  triggerSelector?: string;
}

export default function HoverMarquee({
  text,
  className,
  title,
  style,
  triggerSelector = ".chrome-pop-item",
}: HoverMarqueeProps): React.ReactElement {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const [run, setRun] = React.useState<{ active: boolean; distance: number }>({ active: false, distance: 0 });
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const row = el.closest<HTMLElement>(triggerSelector) ?? el;
    const enter = (): void => {
      // 每次悬停都重新测量：面板宽度/字号/文本都可能在上次悬停之后变过。
      const distance = Math.max(0, el.scrollWidth - el.clientWidth);
      if (distance > 1) setRun({ active: true, distance });
    };
    const leave = (): void => setRun((prev) => (prev.active ? { active: false, distance: 0 } : prev));
    row.addEventListener("mouseenter", enter);
    row.addEventListener("mouseleave", leave);
    return () => {
      row.removeEventListener("mouseenter", enter);
      row.removeEventListener("mouseleave", leave);
    };
  }, [text, triggerSelector]);
  // 速度按像素折算：长文本不会被拖成十几秒，短文本也不会一闪而过。
  const duration = Math.max(2.6, run.distance / 26);
  return (
    <span
      ref={ref}
      className={`ls-marquee${className ? ` ${className}` : ""}${run.active ? " is-running" : ""}`}
      title={title}
      style={{
        ...(run.active
          ? ({
              "--ls-marquee-distance": `${run.distance}px`,
              "--ls-marquee-duration": `${duration}s`,
            } as React.CSSProperties)
          : undefined),
        ...style,
      }}
    >
      {run.active ? <span className="ls-marquee-run">{text}</span> : text}
    </span>
  );
}
