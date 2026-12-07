/**
 * 技能页：列出 SKILL.md（名字 / 一句话 / 来源），点开看正文。
 *
 * 只读：技能是工作区里的文件，手机上不做在线编辑——两端同时编辑同一个 md
 * 只会互相覆盖，而且没有 diff 可看。要看/改就去文件页或电脑上改。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import type { ContentApi, SkillView } from "../api/contentApi.js";

export interface SkillsPageProps {
  api: ContentApi;
  /** 从设备选一个 SKILL.md 导入（原生文件选择器 → 宿主落盘）。 */
  onImport?: () => void;
  importing?: boolean;
}

export function SkillsPage({ api, onImport, importing }: SkillsPageProps) {
  const [skills, setSkills] = useState<SkillView[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [body, setBody] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSkills(await api.skills());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSkills([]);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const expand = async (name: string) => {
    if (open === name) {
      setOpen(null);
      return;
    }
    setOpen(name);
    setBody("读取中…");
    try {
      setBody(await api.skillBody(name));
    } catch (err) {
      setBody(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="settings-page">
      {error ? <div className="settings-err">{error}</div> : null}
      {onImport ? (
        <div className="settings-actions">
          <button type="button" className="settings-btn settings-btn-primary" disabled={importing} onClick={onImport}>
            <Icon name="upload" size={15} />
            {importing ? "导入中…" : "从文件导入 SKILL.md"}
          </button>
          <button type="button" className="settings-btn settings-btn-ghost" onClick={() => void load()} aria-label="刷新">
            <Icon name="refresh" size={15} />
          </button>
        </div>
      ) : null}
      <div className="settings-muted">
        技能是给模型看的做法说明（SKILL.md）。系统只在相关时才把名字与一句话放进提示词，
        正文由模型按需读取——所以技能多也不会持续吃 token。
      </div>
      {skills === null ? (
        <div className="settings-muted">读取中…</div>
      ) : skills.length === 0 ? (
        <div className="settings-muted">
          还没有技能。把技能目录放到工作区的 <code>.loopsoar/skills/&lt;名字&gt;/SKILL.md</code> 即可。
        </div>
      ) : (
        <ul className="content-list">
          {skills.map((skill) => (
            <li key={skill.name} className="content-item">
              <button type="button" className="content-item-head" onClick={() => void expand(skill.name)}>
                <span className="content-item-name">{skill.name}</span>
                <span className={"content-item-tag tag-" + skill.source}>{skill.source === "workspace" ? "工作区" : "数据目录"}</span>
                <Icon name={open === skill.name ? "up" : "down"} size={14} />
              </button>
              {skill.description ? <div className="content-item-desc">{skill.description}</div> : null}
              {open === skill.name ? <pre className="content-item-body">{body}</pre> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
