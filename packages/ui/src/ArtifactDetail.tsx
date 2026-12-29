import * as React from "react";
import { BRAND, MOTION } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import FileTypeIcon from "./FileTypeIcon.js";
import { MODAL_Z_INDEX } from "./layers.js";
import {
  diffLines,
  focusedDiffLines,
  toggleFocusedContext,
  type DiffLine,
  type ProductFile,
} from "./artifacts.js";

export interface FocusedDiffPreviewProps {
  product: ProductFile;
  style?: React.CSSProperties;
  onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
}

export function FocusedDiffPreview({
  product,
  style,
  onMouseEnter,
  onMouseLeave,
}: FocusedDiffPreviewProps): React.ReactElement {
  const tr = useT();
  const focused = React.useMemo(
    () => focusedDiffLines(product.oldText, product.newText, 22),
    [product.oldText, product.newText],
  );
  const [expandedContexts, setExpandedContexts] = React.useState<Set<string>>(() => new Set());

  React.useEffect(() => {
    setExpandedContexts(new Set());
  }, [product.path, product.oldText, product.newText]);

  const toggleContext = (id: string): void => {
    setExpandedContexts((current) => toggleFocusedContext(current, id));
  };

  return (
    <div
      className="artifact-hover-preview"
      data-testid="artifact-hover-preview"
      role="dialog"
      aria-label={tr("artifacts.previewTitle", { name: product.label })}
      style={{ ...styles.preview, ...style }}
      onMouseOver={onMouseEnter}
      onMouseOut={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        onMouseLeave?.(event);
      }}
      onClick={(event) => {
        if (expandedContexts.size === 0) return;
        const target = event.target as { closest?: (selector: string) => Element | null } | null;
        if (target?.closest?.("[data-artifact-context-block]")) return;
        const body = event.currentTarget.querySelector('[data-testid="artifact-hover-body"]') as HTMLElement | null;
        if (body && event.target === body && body.offsetWidth > body.clientWidth) {
          if (event.clientX >= body.getBoundingClientRect().left + body.clientWidth) return;
        }
        setExpandedContexts(new Set());
      }}
    >
      <div style={styles.previewHead}>
        <FileTypeIcon path={product.path} size={14} />
        <span style={styles.previewName}>{product.label}</span>
        <span style={styles.stat}>
          <span className="think-diff-add">+{product.add}</span>
          <span className="think-diff-del">-{product.del}</span>
        </span>
      </div>
      <div
        className="artifact-hover-body"
        data-testid="artifact-hover-body"
        style={styles.previewBody}
      >
        {focused.segments.map((segment) => {
          if (segment.kind === "changed") {
            return segment.lines.map((line, index) => (
              <div
                key={`${segment.id}-${index}`}
                style={{
                  ...styles.focusRow,
                  ...(line.op === "+" ? styles.diffAddRow : styles.diffDelRow),
                }}
              >
                <span style={styles.focusMark}>{line.op}</span>
                <span style={styles.focusText}>{line.text || " "}</span>
              </div>
            ));
          }

          const expanded = expandedContexts.has(segment.id);
          return (
            <div
              key={segment.id}
              data-artifact-context-block="true"
              data-expanded={expanded ? "true" : "false"}
              style={styles.contextBlock}
            >
              <button
                type="button"
                className="artifact-context-toggle"
                data-testid="artifact-context-toggle"
                aria-expanded={expanded}
                title={
                  expanded
                    ? tr("artifacts.collapseUnchanged", { count: segment.count })
                    : tr("artifacts.expandUnchanged", { count: segment.count })
                }
                style={styles.contextToggle}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleContext(segment.id);
                }}
              >
                <Icon name="more" size={12} style={styles.contextMore} />
                <span style={styles.contextLabel}>
                  {expanded
                    ? tr("artifacts.unchangedLinesExpanded", { count: segment.count })
                    : tr("artifacts.unchangedLines", { count: segment.count })}
                </span>
                <Icon
                  name="chevron-down"
                  size={11}
                  style={{
                    ...styles.contextChevron,
                    transform: expanded ? "rotate(0deg)" : "rotate(-90deg)",
                  }}
                />
              </button>
              {expanded ? (
                <div data-testid="artifact-context-lines" style={styles.contextLines}>
                  {segment.lines.map((line, index) => (
                    <div key={`${segment.id}-line-${index}`} style={{ ...styles.focusRow, ...styles.contextRow }}>
                      <span style={styles.focusMark}>{line.op}</span>
                      <span style={{ ...styles.focusText, ...styles.contextText }}>{line.text || " "}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {focused.omitted > 0 ? (
        <div style={styles.previewFoot}>
          {tr("artifacts.changedLinesMore", { count: focused.omitted })}
        </div>
      ) : null}
    </div>
  );
}

function FullDiffRows({ oldText, newText }: { oldText: string; newText: string }): React.ReactElement {
  const lines = React.useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  let oldNo = 1;
  let newNo = 1;
  return (
    <div style={styles.detailCode} className="artifact-detail-code">
      {lines.map((line: DiffLine, index) => {
        const oldLabel = line.op === "+" ? "" : String(oldNo++);
        const newLabel = line.op === "-" ? "" : String(newNo++);
        return (
          <div
            key={index}
            style={{
              ...styles.detailRow,
              ...(line.op === "+" ? styles.diffAddRow : line.op === "-" ? styles.diffDelRow : null),
            }}
          >
            <span style={styles.lineNo}>{oldLabel}</span>
            <span style={styles.lineNo}>{newLabel}</span>
            <span style={styles.detailMark}>{line.op === "=" ? " " : line.op}</span>
            <span style={styles.detailText}>{line.text || " "}</span>
          </div>
        );
      })}
    </div>
  );
}

export interface ArtifactDetailPanelProps {
  products: ProductFile[];
  activePath: string;
  onSelect: (path: string) => void;
}

/** 变更详情页的页面主体；外层标题栏与标签关闭由 ChromePage 承担。 */
export function ArtifactDetailPanel({
  products,
  activePath,
  onSelect,
}: ArtifactDetailPanelProps): React.ReactElement | null {
  const tr = useT();
  const active = products.find((item) => item.path === activePath) ?? products[0] ?? null;
  if (!active) return null;
  return (
    <div style={styles.detailPage} data-testid="artifact-detail-page">
      <aside style={styles.detailFiles} aria-label={tr("artifacts.fileList")}>
        {products.map((product) => {
          const selected = product.path === active.path;
          return (
            <button
              key={product.path}
              type="button"
              aria-pressed={selected}
              style={{ ...styles.detailFile, ...(selected ? styles.detailFileActive : null) }}
              onClick={() => onSelect(product.path)}
              title={product.path}
            >
              <FileTypeIcon path={product.path} size={14} />
              <span style={styles.detailFileName}>{product.label}</span>
              <span style={styles.stat}>
                <span className="think-diff-add">+{product.add}</span>
                <span className="think-diff-del">-{product.del}</span>
              </span>
            </button>
          );
        })}
      </aside>
      <main style={styles.detailMain}>
        <div style={styles.detailFileHead}>
          <FileTypeIcon path={active.path} size={16} />
          <span style={styles.detailPath} title={active.path}>{active.path}</span>
          <span style={styles.stat}>
            <span className="think-diff-add">+{active.add}</span>
            <span className="think-diff-del">-{active.del}</span>
          </span>
        </div>
        <FullDiffRows oldText={active.oldText} newText={active.newText} />
      </main>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  stat: { display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, fontSize: 11, fontVariantNumeric: "tabular-nums" },
  diffAddRow: { background: "rgba(63, 185, 80, 0.14)" },
  diffDelRow: { background: "rgba(248, 81, 73, 0.14)" },
  preview: {
    position: "fixed",
    zIndex: MODAL_Z_INDEX,
    pointerEvents: "auto",
    display: "flex",
    flexDirection: "column",
    border: `1px solid ${BRAND.borderStrong}`,
    borderRadius: 10,
    background: BRAND.inkPanel,
    boxShadow: "0 18px 48px rgba(0,0,0,0.55)",
    overflow: "hidden",
  },
  previewHead: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    minHeight: 32,
    padding: "0 10px",
    borderBottom: `1px solid ${BRAND.borderStrong}`,
    background: BRAND.inkRaised,
    flexShrink: 0,
  },
  previewName: {
    minWidth: 0,
    flex: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: BRAND.linen,
    fontSize: 12,
    fontWeight: 600,
  },
  previewBody: {
    flex: "1 1 auto",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: "5px 0",
  },
  focusRow: {
    display: "grid",
    gridTemplateColumns: "18px minmax(0, 1fr)",
    alignItems: "start",
    padding: "0 8px",
    fontFamily: "ui-monospace, Consolas, monospace",
    fontSize: 12,
    lineHeight: 1.6,
  },
  focusMark: { color: BRAND.linenFaint, fontWeight: 700, userSelect: "none" },
  focusText: { minWidth: 0, whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis", color: BRAND.linen },
  contextBlock: { margin: "2px 0" },
  contextToggle: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    width: "100%",
    minHeight: 24,
    padding: "0 9px",
    border: "none",
    borderTop: `1px dashed ${BRAND.border}`,
    borderBottom: `1px dashed ${BRAND.border}`,
    background: "rgba(255,255,255,0.024)",
    color: BRAND.linenMuted,
    fontSize: 11,
    cursor: "pointer",
    textAlign: "left",
  },
  contextMore: { color: BRAND.linenFaint, flexShrink: 0 },
  contextLabel: { minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  contextChevron: {
    color: BRAND.linenFaint,
    flexShrink: 0,
    transition: `transform 140ms ${MOTION.ease}`,
  },
  contextLines: { background: "rgba(255,255,255,0.012)" },
  contextRow: { background: "transparent" },
  contextText: { color: BRAND.linenMuted },
  previewFoot: {
    padding: "5px 10px",
    borderTop: `1px solid ${BRAND.borderStrong}`,
    color: BRAND.linenFaint,
    fontSize: 11,
    flexShrink: 0,
  },
  detailPage: { display: "flex", flex: 1, minHeight: 0, minWidth: 0, width: "100%" },
  detailFiles: {
    width: 238,
    flexShrink: 0,
    padding: "8px 6px",
    overflowY: "auto",
    borderRight: `1px solid ${BRAND.borderStrong}`,
    background: BRAND.inkPanel,
  },
  detailFile: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    width: "100%",
    minHeight: 34,
    padding: "0 8px",
    border: "none",
    borderRadius: 8,
    background: "transparent",
    color: BRAND.linenMuted,
    textAlign: "left",
    cursor: "pointer",
  },
  detailFileActive: { background: "rgba(var(--ls-accent-rgb), 0.12)", color: BRAND.linen },
  detailFileName: {
    minWidth: 0,
    flex: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: 12,
  },
  detailMain: { display: "flex", flexDirection: "column", flex: "1 1 520px", minWidth: 0, minHeight: 0 },
  detailFileHead: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 42,
    padding: "0 14px",
    borderBottom: `1px solid ${BRAND.borderStrong}`,
    flexShrink: 0,
  },
  detailPath: { minWidth: 0, flex: 1, color: BRAND.linen, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  detailCode: { flex: 1, minHeight: 0, overflow: "auto", padding: "8px 0", background: BRAND.ink },
  detailRow: {
    display: "grid",
    gridTemplateColumns: "42px 42px 18px minmax(0, 1fr)",
    alignItems: "start",
    width: "max-content",
    minWidth: "100%",
    padding: "0 10px 0 0",
    boxSizing: "border-box",
    fontFamily: "ui-monospace, Consolas, monospace",
    fontSize: 12,
    lineHeight: 1.65,
  },
  lineNo: { color: BRAND.linenFaint, textAlign: "right", paddingRight: 8, userSelect: "none", fontSize: 11 },
  detailMark: { color: BRAND.linenFaint, fontWeight: 700, textAlign: "center", userSelect: "none" },
  detailText: { minWidth: 0, color: BRAND.linen, whiteSpace: "pre" },
};
