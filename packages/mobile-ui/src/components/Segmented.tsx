/**
 * 分段控件：权限三态、模型模式、搜索引擎共用。
 * 纯按钮组，无依赖；窄屏用 flex-wrap 保证 375px 不横向溢出。
 */
export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedProps<T extends string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export function Segmented<T extends string>(props: SegmentedProps<T>) {
  const { value, options, onChange, disabled, ariaLabel } = props;
  return (
    <div className="segmented" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={`segmented-item ${option.value === value ? "segmented-item-active" : ""}`}
          disabled={disabled}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
