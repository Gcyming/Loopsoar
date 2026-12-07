/**
 * 规则页：展示当前生效的 AGENTS.md 与编译出的守卫数量。
 *
 * 守卫数量是关键信息：只显示文本会让人以为"规则生效了"，
 * 而实际可能是语法没被识别（比如写在代码块里）。守卫为 0 就说明它只是提示词。
 */
import { useCallback, useEffect, useState } from "react";
import type { ContentApi, RulesView } from "../api/contentApi.js";

export interface RulesPageProps {
  api: ContentApi;
  /** 从设备选一个 .md 导入为 AGENTS.md（已存在会备份）。 */
  onImport?: () => void;
  importing?: boolean;
}

export function RulesPage({ api, onImport, importing }: RulesPageProps) {
  const [rules, setRules] = useState<RulesView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRules(await api.rules());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <div className="settings-page"><div className="settings-err">{error}</div></div>;
  if (!rules) return <div className="settings-page"><div className="settings-muted">读取中…</div></div>;
  const importButton = onImport ? (
    <div className="settings-actions">
      <button type="button" className="settings-btn settings-btn-primary" disabled={importing} onClick={onImport}>
        {importing ? "导入中…" : "从文件导入 AGENTS.md"}
      </button>
      <button type="button" className="settings-btn settings-btn-ghost" onClick={() => void load()}>
        刷新
      </button>
    </div>
  ) : null;

  if (rules.sources.length === 0) {
    return (
      <div className="settings-page">
        {importButton}
        <div className="settings-muted">
          当前工作区没有规则文件。在工作区根目录放一个 <code>AGENTS.md</code>，
          里面写的约束会同时进提示词和工具守卫。
        </div>
      </div>
    );
  }

  return (
    <div className="settings-page">
      {importButton}
      <div className="settings-muted">
        生效中：{rules.guards} 条工具守卫、{rules.commandGuards} 条命令守卫。
        守卫为 0 说明规则只是提示词，没有被识别成硬约束（检查语法：守卫要求特定写法）。
      </div>
      {rules.sources.map((source) => (
        <section key={source.id} className="settings-section">
          <h2 className="settings-title">{source.id}</h2>
          <div className="settings-muted">{source.chars} 字符</div>
          <pre className="content-item-body">{source.text}</pre>
        </section>
      ))}
    </div>
  );
}
