/**
 * 本轮主要产物（对齐 PC 的 ArtifactPanels.ProductPanel）。
 *
 * 只显示**主要的**几个（用户明确要求）：
 * 依赖目录、构建产物、日志、备份、临时文件都不算产物；同一文件被改多次只留最终状态；
 * 按改动量排序取前三，其余聚合成一行「还有 N 个」。
 *
 * 为什么值得单独一屏：一轮工作最重要的结果通常是"改了哪几个文件、各改了多少"，
 * 埋在思考历程第 20 步的工具卡里等于没展示。
 */
import { useState } from "react";
import { Icon } from "../icons/index.js";
import { diffLines } from "loopsoar-ui/artifacts";
import type { ProductFile } from "loopsoar-ui/artifacts";
import type { PrimaryProducts } from "../state/products.js";

export interface ProductPanelProps {
  products: PrimaryProducts;
  /** 点卡片 → 打开该文件（App 侧负责切到文件页并定位）。 */
  onOpen?: (path: string) => void;
}

/** 只渲染前若干行改动：长文件的完整 diff 会把面板撑成几屏。 */
const PREVIEW_LINES = 60;

export function ProductPanel({ products, onOpen }: ProductPanelProps) {
  const [openPath, setOpenPath] = useState<string | null>(null);
  if (products.items.length === 0) return null;

  return (
    <section className="product-panel">
      <div className="product-panel-head">
        <Icon name="file" size={13} />
        <span>本轮产物</span>
        <span className="product-panel-count">
          {products.items.length + products.hidden > 0 ? products.items.length + products.hidden : 0}
        </span>
        {products.hidden > 0 ? <span className="product-panel-more">还有 {products.hidden} 个未显示</span> : null}
      </div>

      <ul className="product-list">
        {products.items.map((product) => {
          const open = openPath === product.path;
          const lines = open ? diffLines(product.oldText, product.newText).slice(0, PREVIEW_LINES) : [];
          return (
            <li key={product.path} className={"product-card" + (open ? " is-open" : "")}>
              <button
                type="button"
                className="product-card-head"
                onClick={() => setOpenPath(open ? null : product.path)}
                title={open ? "收起改动" : "展开改动"}
              >
                <Icon name="file" size={13} />
                <span className="product-card-name">{product.label}</span>
                <span className="product-card-stat">
                  <span className="product-add">+{product.add}</span>
                  <span className="product-del">−{product.del}</span>
                </span>
              </button>
              <div className="product-card-path">{product.path}</div>
              {open ? (
                <div className="product-diff">
                  {lines.map((line, index) => (
                    <div
                      key={index}
                      className={"product-diff-line" + (line.op === "+" ? " is-add" : line.op === "-" ? " is-del" : "")}
                    >
                      <span className="product-diff-mark">{line.op === "+" ? "+" : line.op === "-" ? "−" : " "}</span>
                      <span className="product-diff-text">{line.text || " "}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {onOpen ? (
                <button type="button" className="product-card-open" onClick={() => onOpen(product.path)}>
                  打开文件
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
