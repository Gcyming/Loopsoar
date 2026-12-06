/**
 * 图标组件（内联 SVG，零依赖）。
 *
 * 为什么不用 emoji：emoji 的字形与颜色由系统字体决定——同一个 💬 在 Android 是彩色气泡、
 * 在某些 ROM 上是黑白线条、在 Linux 上直接是豆腐块，而且无法跟随主题色。
 * 设计图标是 path，用 currentColor 上色，选中态自动变橙。
 *
 * 为什么用 dangerouslySetInnerHTML 而不是 React 元素树：
 * 图标表是构建期从设计 SVG 生成的**静态字符串**（不是用户输入，也不是网络内容），
 * 解析成 React 元素树要多一层运行时开销，而移动端一屏可能有几十个图标。
 * 安全性边界：ICON_PATHS 只来自仓库内的 svg 文件，构建脚本会剥掉 script/on* 之外的一切。
 */
import type { CSSProperties, ReactNode } from "react";
import { ICON_PATHS, type IconName } from "./paths.js";

export type { IconName };
export { ICON_PATHS };

export interface IconProps {
  name: IconName;
  /** 像素尺寸（正方形）；缺省 20。 */
  size?: number;
  className?: string;
  style?: CSSProperties;
  /** 无障碍标签；省略时视为装饰性图标。 */
  label?: string;
  children?: ReactNode;
}

export function Icon({ name, size = 20, className, style, label, children }: IconProps) {
  const icon = ICON_PATHS[name];
  const merged: CSSProperties = {
    display: "inline-block",
    width: size,
    height: size,
    flex: "none",
    verticalAlign: "-0.15em",
    ...style,
  };
  const a11y = label
    ? { role: "img" as const, "aria-label": label }
    : { "aria-hidden": true as const, focusable: "false" as const };

  return (
    <svg
      viewBox={icon.viewBox}
      // fill 兜底：设计稿里有的图标把 fill 写在 <g> 上、有的干脆不写（默认黑色）。
      // 不写就等于"黑底黑字"，图标直接消失——这是 0.0.3 里"新建会话按钮不见了"的真因。
      fill="currentColor"
      className={className ? "icon " + className : "icon"}
      style={merged}
      {...a11y}
      dangerouslySetInnerHTML={{ __html: icon.body }}
    >
      {children}
    </svg>
  );
}

/** 只取原始片段（供 canvas / 非 React 场景或测试断言用）。 */
export function iconSource(name: IconName) {
  return ICON_PATHS[name];
}
