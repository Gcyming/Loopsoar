/**
 * 会话级产物与引用面板（对齐 slime 的 ProductPanel / RefPanel / UrlPanel）：
 *   · ProductPanel：回合结束后的核心改动汇总（文件类型图标 + 延迟悬浮聚焦 diff + 点击详情页 + 撤销）；
 *   · RefPanel：读过的本地文件；
 *   · UrlPanel：访问过的网址（点击在 Loopsoar 内新标签打开）。
 * 数据全部来自时间线（collectReferences / collectProducts），不引入第二份状态。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { BRAND, MOTION, RADIUS } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import { FocusedDiffPreview } from "./ArtifactDetail.js";
import FileTypeIcon from "./FileTypeIcon.js";
import { MODAL_Z_INDEX } from "./layers.js";
import { summarizeProducts, type ProductFile, type ReferenceGroups } from "./artifacts.js";
import { useLoopsoarApi } from "./useLoopsoarApi.js";

const ARTIFACT_HOVER_DELAY_MS = 500;
const ARTIFACT_ROW_LEAVE_GRACE_MS = 420;
const ARTIFACT_PREVIEW_LEAVE_DELAY_MS = 140;
const ARTIFACT_PREVIEW_MAX_HEIGHT = 420;
const ARTIFACT_PREVIEW_OVERLAP = 2;

interface HoverPreviewState {
  product: ProductFile;
  rect: { left: number; top: number; bottom: number };
}

function hoverPreviewStyle(rect: HoverPreviewState["rect"]): React.CSSProperties {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(720, Math.max(160, viewportWidth - 16));
  const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8));
  const availableBelow = Math.max(0, viewportHeight - rect.bottom + ARTIFACT_PREVIEW_OVERLAP - 8);
  const availableAbove = Math.max(0, rect.top + ARTIFACT_PREVIEW_OVERLAP - 8);
  const placeBelow = availableBelow >= 260 || availableBelow >= availableAbove;
  const available = placeBelow ? availableBelow : availableAbove;
  const maxHeight = Math.max(64, Math.min(ARTIFACT_PREVIEW_MAX_HEIGHT, available));
  if (placeBelow) {
    return {
      left,
      top: rect.bottom - ARTIFACT_PREVIEW_OVERLAP,
      width,
      maxHeight,
      zIndex: MODAL_Z_INDEX,
    };
  }
  return {
    left,
    bottom: Math.max(8, viewportHeight - rect.top - ARTIFACT_PREVIEW_OVERLAP),
    width,
    maxHeight,
    zIndex: MODAL_Z_INDEX,
  };
}

function Chevron({ open }: { open: boolean }): React.ReactElement {
  return (
    <span
      aria-hidden
      style={{
        display: "inline-flex",
        flexShrink: 0,
        color: BRAND.linenFaint,
        fontSize: 11,
        transform: open ? "rotate(90deg)" : "rotate(0deg)",
        transition: `transform 140ms ${MOTION.ease}`,
      }}
    >
      ›
    </span>
  );
}

function Collapse({ open, children }: { open: boolean; children: React.ReactNode }): React.ReactElement {
  return (
    <div className={`collapse${open ? " is-open" : ""}`}>
      <div>{children}</div>
    </div>
  );
}

export function UrlPanel({ urls, onOpenUrl }: { urls: ReferenceGroups["urls"]; onOpenUrl?: (url: string) => void }): React.ReactElement | null {
  const tr = useT();
  if (urls.length === 0) return null;
  return (
    <div className="ref-panel">
      <div className="ref-panel-head"><Icon name="globe" size={12} /> {tr("artifacts.sources")} <span className="ref-panel-count">{urls.length}</span></div>
      <div className="ref-panel-list">
        {urls.map((item) => (
          <a
            key={item.url}
            href={item.url}
            className="ref-chip"
            title={item.url}
            onClick={(event) => {
              event.preventDefault();
              onOpenUrl?.(item.url);
            }}
          >
            {item.label}
          </a>
        ))}
      </div>
    </div>
  );
}

export function RefPanel({ files }: { files: ReferenceGroups["files"] }): React.ReactElement | null {
  const tr = useT();
  // 钩子必须在提前 return 之前调用：files 从 0 变非 0 时多出一个 useState，
  // React 会报 #310「Rendered more hooks than during the previous render」→ 整树卸载（黑屏）。
  const [open, setOpen] = React.useState(false);
  if (files.length === 0) return null;
  return (
    <div className="ref-panel">
      <button type="button" className="ref-panel-head is-button" onClick={() => setOpen((value) => !value)} title={open ? "收起参考文件" : "展开参考文件"}>
        <Chevron open={open} />
        <Icon name="file" size={12} />
        <span>{tr("artifacts.references")}</span>
        <span className="ref-panel-count">{files.length}</span>
      </button>
      <Collapse open={open}>
        <div className="ref-panel-list">
          {files.map((file) => (
            <span key={file.path} className="ref-chip" title={file.path}>{file.label}</span>
          ))}
        </div>
      </Collapse>
    </div>
  );
}

export interface ProductPanelProps {
  products: ProductFile[];
  defaultOpen?: boolean;
  onOpenDetail?: (products: ProductFile[], activePath: string) => void;
}

export function ProductPanel({
  products,
  defaultOpen = false,
  onOpenDetail,
}: ProductPanelProps): React.ReactElement | null {
  const tr = useT();
  const api = useLoopsoarApi();
  const summary = React.useMemo(() => summarizeProducts(products, 3), [products]);
  const [showAll, setShowAll] = React.useState(defaultOpen);
  const [hoverPreview, setHoverPreview] = React.useState<HoverPreviewState | null>(null);
  const showTimerRef = React.useRef<number | null>(null);
  const hideTimerRef = React.useRef<number | null>(null);
  const previewHoveredRef = React.useRef(false);
  const previewVisibleRef = React.useRef(false);
  const autoOpenedRef = React.useRef(false);
  previewVisibleRef.current = hoverPreview !== null;
  const [undoState, setUndoState] = React.useState<"idle" | "working" | "done" | "error">("idle");
  const [undoError, setUndoError] = React.useState("");
  const checkpointId = products.find((item) => item.checkpointId)?.checkpointId;
  const shown = showAll ? summary.ordered : summary.featured;
  const clearHover = React.useCallback((): void => {
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    showTimerRef.current = null;
    hideTimerRef.current = null;
    previewHoveredRef.current = false;
    setHoverPreview(null);
  }, []);
  const scheduleHide = React.useCallback((delayMs: number): void => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (!previewHoveredRef.current) setHoverPreview(null);
    }, Math.max(0, delayMs));
  }, []);
  const scheduleHover = React.useCallback((product: ProductFile, element: HTMLElement): void => {
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    showTimerRef.current = null;
    hideTimerRef.current = null;
    previewHoveredRef.current = false;
    setHoverPreview((current) => (current && current.product.path !== product.path ? null : current));
    const box = element.getBoundingClientRect();
    const rect = { left: box.left, top: box.top, bottom: box.bottom };
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      setHoverPreview({ product, rect });
    }, ARTIFACT_HOVER_DELAY_MS);
  }, []);
  const handlePreviewEnter = React.useCallback((): void => {
    previewHoveredRef.current = true;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);
  const handleRowLeave = React.useCallback((): void => {
    if (!previewVisibleRef.current) {
      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }
      return;
    }
    scheduleHide(ARTIFACT_ROW_LEAVE_GRACE_MS);
  }, [scheduleHide]);
  const handlePreviewLeave = React.useCallback((): void => {
    previewHoveredRef.current = false;
    scheduleHide(ARTIFACT_PREVIEW_LEAVE_DELAY_MS);
  }, [scheduleHide]);
  React.useEffect(() => () => {
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
  }, []);
  const firstProduct = summary.featured[0] ?? summary.ordered[0] ?? null;
  React.useEffect(() => {
    if (!defaultOpen || autoOpenedRef.current || !onOpenDetail || !firstProduct) return;
    autoOpenedRef.current = true;
    onOpenDetail(summary.ordered, firstProduct.path);
  }, [defaultOpen, firstProduct, onOpenDetail, summary.ordered]);
  const openDetail = React.useCallback((path: string): void => {
    clearHover();
    onOpenDetail?.(summary.ordered, path);
  }, [clearHover, onOpenDetail, summary.ordered]);
  const undo = React.useCallback((): void => {
    if (!checkpointId || undoState === "working" || undoState === "done") return;
    if (!api?.chat.restoreFiles) {
      setUndoState("error");
      setUndoError(tr("artifacts.undoUnavailable"));
      return;
    }
    setUndoState("working");
    setUndoError("");
    void api.chat
      .restoreFiles({ checkpointId })
      .then((result) => {
        if (!result.ok) {
          setUndoState("error");
          setUndoError(result.error ?? tr("artifacts.undoFailed"));
          return;
        }
        setUndoState("done");
      })
      .catch((err: unknown) => {
        setUndoState("error");
        setUndoError(err instanceof Error ? err.message : String(err));
      });
  }, [api, checkpointId, tr, undoState]);

  if (products.length === 0) return null;
  const undoLabel = undoState === "working"
    ? tr("artifacts.undoWorking")
    : undoState === "done"
      ? tr("artifacts.undone")
      : tr("artifacts.undo");
  return (
    <>
      <div className="artifact-panel" style={styles.productPanel} data-testid="product-panel">
        <div style={styles.productSummary}>
          <span style={styles.productSummaryIcon} aria-hidden><Icon name="edit" size={15} /></span>
          <span style={styles.productSummaryText}>
            <span style={styles.productSummaryTitle}>{tr("artifacts.editedFiles", { count: products.length })}</span>
            <span style={styles.productSummaryStat}>
              <span className="think-diff-add">+{summary.totalAdd}</span>
              <span className="think-diff-del">-{summary.totalDel}</span>
            </span>
          </span>
          <span style={styles.productActions}>
            {checkpointId ? (
              <button
                type="button"
                className="artifact-action"
                style={{ ...styles.productAction, ...(undoState === "done" ? styles.productActionDone : null) }}
                disabled={undoState === "working" || undoState === "done" || !api}
                onClick={undo}
                title={tr("artifacts.undoTitle")}
              >
                <Icon name={undoState === "done" ? "check" : "reload"} size={11} />
                {undoLabel}
              </button>
            ) : null}
            <button
              type="button"
              className="artifact-action"
              style={styles.productAction}
              disabled={!firstProduct || !onOpenDetail}
              onClick={() => {
                if (firstProduct) openDetail(firstProduct.path);
              }}
              title={tr("artifacts.reviewTitle")}
            >
              {tr("artifacts.viewChanges")}
            </button>
          </span>
        </div>
        {undoError ? <div role="alert" style={styles.productError}>{undoError}</div> : null}
        <div style={styles.productList}>
          {shown.map((product) => (
            <div key={product.path} className="artifact-file-item" style={styles.productRow}>
              <button
                type="button"
                className="artifact-file-head"
                style={styles.productRowHead}
                onClick={() => openDetail(product.path)}
                onMouseEnter={(event) => scheduleHover(product, event.currentTarget)}
                onMouseLeave={handleRowLeave}
                title={product.path}
              >
                <FileTypeIcon path={product.path} size={15} />
                <span style={styles.productRowName}>{product.label}</span>
                <span style={styles.productRowStat}>
                  <span className="think-diff-add">+{product.add}</span>
                  <span className="think-diff-del">-{product.del}</span>
                </span>
              </button>
            </div>
          ))}
        </div>
        {summary.hiddenCount > 0 ? (
          <button
            type="button"
            className="artifact-more"
            style={styles.productMore}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll
              ? tr("artifacts.showLessFiles")
              : tr("artifacts.showMoreFiles", { count: summary.hiddenCount })}
            <Chevron open={showAll} />
          </button>
        ) : null}
      </div>
      {hoverPreview
        ? createPortal(
            <FocusedDiffPreview
              key={hoverPreview.product.path}
              product={hoverPreview.product}
              style={hoverPreviewStyle(hoverPreview.rect)}
              onMouseEnter={handlePreviewEnter}
              onMouseLeave={handlePreviewLeave}
            />,
            document.body,
          )
        : null}
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  productPanel: {
    margin: "10px 0 4px",
    border: `1px solid ${BRAND.borderStrong}`,
    borderRadius: RADIUS.md,
    background: BRAND.inkPanel,
    overflow: "hidden",
  },
  productSummary: { display: "flex", alignItems: "center", gap: 10, padding: "10px 12px" },
  productSummaryIcon: {
    width: 32,
    height: 32,
    borderRadius: 9,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "none",
    border: `1px solid ${BRAND.border}`,
    background: BRAND.inkRaised,
    color: BRAND.linen,
  },
  productSummaryText: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 },
  productSummaryTitle: { fontSize: 13, fontWeight: 650, color: BRAND.linen, lineHeight: 1.4 },
  productSummaryStat: { display: "inline-flex", gap: 7, fontSize: 12, fontVariantNumeric: "tabular-nums" },
  productActions: { display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 },
  productAction: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 26,
    padding: "0 9px",
    borderRadius: 8,
    border: `1px solid ${BRAND.borderStrong}`,
    background: "rgba(255,255,255,0.035)",
    color: BRAND.linenMuted,
    fontSize: 12,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  productActionDone: { color: BRAND.teal, borderColor: BRAND.tealSoft },
  productError: { padding: "0 12px 8px", color: BRAND.danger, fontSize: 11 },
  productList: { borderTop: `1px solid ${BRAND.borderStrong}`, padding: 0 },
  productRow: { minWidth: 0 },
  productRowHead: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    width: "100%",
    minHeight: 40,
    padding: "0 12px",
    border: "none",
    background: "transparent",
    color: BRAND.linenMuted,
    textAlign: "left",
    cursor: "pointer",
    fontSize: 12,
  },
  productRowName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: BRAND.linen,
    fontWeight: 600,
    flex: 1,
  },
  productRowStat: { display: "inline-flex", gap: 5, flexShrink: 0, fontSize: 11, fontVariantNumeric: "tabular-nums" },
  productMore: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "100%",
    padding: "9px 12px",
    border: "none",
    borderTop: `1px solid ${BRAND.borderStrong}`,
    background: "transparent",
    color: BRAND.linenMuted,
    fontSize: 12,
    textAlign: "left",
    cursor: "pointer",
  },
};
