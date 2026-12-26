import React from 'react';

interface ParameterSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  defaultValue?: number;
  decimals?: number;
  onChange: (value: number) => void;
  variant?: 'dark' | 'light';
  accentFill?: boolean;
}

export const ParameterSlider: React.FC<ParameterSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  defaultValue,
  decimals = 0,
  onChange,
  variant = 'dark',
  accentFill = true,
}) => {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  const formatted = value.toFixed(decimals);

  const handleDoubleClick = () => {
    if (defaultValue !== undefined) {
      onChange(defaultValue);
    }
  };

  const labelColor = variant === 'dark' ? 'text-[#B5B9BF]' : 'text-[#4B4F55]';
  const valColor = variant === 'dark' ? 'text-[#F2F1ED]' : 'text-[#1A1C1E]';
  const unitColor = variant === 'dark' ? 'text-[#7E838B]' : 'text-[#6B6F76]';
  const trackBg = variant === 'dark' ? 'bg-[#3A3E44]' : 'bg-[#CECBC2]';

  return (
    <div className="flex flex-col gap-1 select-none" onDoubleClick={handleDoubleClick}>
      <div className="flex items-baseline justify-between gap-2">
        <span className={`text-[11px] font-medium tracking-[0.02em] ${labelColor}`}>
          {label}
        </span>
        <span className={`font-mono tabular-nums text-[11px] font-medium ${valColor}`}>
          {formatted}
          {unit && <span className={`ml-0.5 text-[10px] ${unitColor}`}>{unit}</span>}
        </span>
      </div>
      <div className="relative flex items-center h-[18px]">
        {/* Precision track fill bar */}
        <div className={`pointer-events-none absolute left-0 right-0 h-[3px] ${trackBg}`}>
          {accentFill && (
            <div
              className="h-full bg-[#D9531E]"
              style={{ width: `${pct}%` }}
            />
          )}
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          aria-label={label}
          title={
            defaultValue !== undefined
              ? `${label}: ${formatted}${unit} (double-click to reset to ${defaultValue}${unit})`
              : `${label}: ${formatted}${unit}`
          }
          className={`veludo-slider relative z-10 ${variant === 'light' ? 'light-track' : ''}`}
        />
      </div>
    </div>
  );
};
