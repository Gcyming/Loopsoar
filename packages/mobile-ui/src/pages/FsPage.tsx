/**
 * 文件页：面包屑 + 目录列表 + 文件预览（等宽字体、超长截断提示）。
 * 路径是相对工作区根，"" = 根；所有请求失败都落到可读占位，不白屏。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import type { FsApi } from "../api/fsApi.js";
import type { FsEntry, FsReadResult } from "../api/types.js";
import { formatBytes, relativeTime } from "../state/format.js";

export interface FsPageProps {
  api: FsApi;
  /** 工作区根路径（health.workspace / settings.workspaceRoot）。 */
  rootPath: string;
}

interface Crumb {
  label: string;
  path: string;
}

function crumbsOf(path: string): Crumb[] {
  const parts = path.split("/").filter((part) => part.length > 0);
  const crumbs: Crumb[] = [{ label: "工作区", path: "" }];
  parts.forEach((part, index) => {
    crumbs.push({ label: part, path: parts.slice(0, index + 1).join("/") });
  });
  return crumbs;
}

function parentOf(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  parts.pop();
  return parts.join("/");
}

function sortEntries(entries: FsEntry[]): FsEntry[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function FsPage({ api, rootPath }: FsPageProps) {
  const [path, setPath] = useState("");
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<FsReadResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const load = useCallback(
    async (target: string) => {
      setLoading(true);
      setError(null);
      try {
        const result = await api.list(target);
        setPath(result.path);
        setEntries(sortEntries(result.entries));
      } catch (err) {
        setError(err instanceof Error ? err.message : "目录读取失败");
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void load("");
  }, [load]);

  const navigate = (target: string) => {
    setPreview(null);
    setPreviewError(null);
    void load(target);
  };

  const openFile = async (entry: FsEntry) => {
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      setPreview(await api.read(entry.path));
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "文件读取失败");
    } finally {
      setPreviewLoading(false);
    }
  };

  const crumbs = crumbsOf(path);

  return (
    <div className="fs-page">
      <div className="fs-root" title={rootPath}>
        <Icon name="folder" size={12} />
        {rootPath || "工作区根目录"}
      </div>

      <div className="fs-crumbs">
        {path ? (
          <button type="button" className="fs-up" onClick={() => navigate(parentOf(path))}>
            <Icon name="back" size={13} />
            上一级
          </button>
        ) : null}
        <div className="fs-crumb-list">
          {crumbs.map((crumb, index) => (
            <span key={crumb.path + index} className="fs-crumb-item">
              {index > 0 ? <span className="fs-crumb-sep">/</span> : null}
              <button
                type="button"
                className={`fs-crumb ${index === crumbs.length - 1 ? "fs-crumb-current" : ""}`}
                onClick={() => navigate(crumb.path)}
              >
                {crumb.label}
              </button>
            </span>
          ))}
        </div>
      </div>

      {preview || previewLoading || previewError ? (
        <div className="fs-preview">
          <div className="fs-preview-head">
            <button type="button" className="fs-up" onClick={() => setPreview(null)}>
              <Icon name="back" size={13} />
              列表
            </button>
            <span className="fs-preview-path">{preview?.path ?? "读取中…"}</span>
            {preview ? (
              <span className="fs-meta">
                {formatBytes(preview.bytes)}
                {preview.truncated ? " · 已截断（仅显示前 256KB）" : ""}
              </span>
            ) : null}
          </div>
          {previewLoading ? <div className="fs-muted">读取中…</div> : null}
          {previewError ? <div className="fs-error">{previewError}</div> : null}
          {preview ? <pre className="fs-preview-body">{preview.text}</pre> : null}
        </div>
      ) : (
        <div className="fs-list">
          {loading ? <div className="fs-muted">加载中…</div> : null}
          {error ? (
            <div className="fs-error">
              {error}
              <button type="button" className="fs-up" onClick={() => void load(path)}>
                重试
              </button>
            </div>
          ) : null}
          {!loading && !error && entries.length === 0 ? (
            <div className="fs-empty">空目录</div>
          ) : null}
          {entries.map((entry) => (
            <button
              key={entry.path}
              type="button"
              className={`fs-row fs-row-${entry.kind}`}
              onClick={() => (entry.kind === "dir" ? navigate(entry.path) : void openFile(entry))}
            >
              <span className="fs-row-icon">
                <Icon name={entry.kind === "dir" ? "folder" : "file"} size={17} />
              </span>
              <span className="fs-row-name">{entry.name}</span>
              <span className="fs-row-meta">
                {entry.kind === "file" ? formatBytes(entry.size) : ""}
                {entry.modified ? " " + relativeTime(entry.modified) : ""}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
