import { useId } from 'react';

export interface ChartSeries {
  id: string;
  label: string;
  color: string;
  /** Value samples, oldest first. `null` marks a gap (metric unavailable). */
  values: (number | null)[];
}

export interface LineChartProps {
  series: ChartSeries[];
  /** Optional per-series label formatter for the value axis. */
  formatValue?: (value: number, series: ChartSeries) => string;
  height?: number;
  /** Fixed lower bound of the Y axis; inferred when omitted. */
  min?: number;
  /** Fixed upper bound of the Y axis; inferred when omitted. */
  max?: number;
  yTicks?: number;
  ariaLabel: string;
}

function extent(series: ChartSeries[]): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const entry of series) {
    for (const value of entry.values) {
      if (value === null || !Number.isFinite(value)) continue;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (min === max) {
    return { min: min === 0 ? 0 : min - Math.abs(min) * 0.1, max: max === 0 ? 1 : max + Math.abs(max) * 0.1 };
  }
  const padding = (max - min) * 0.12;
  return { min: Math.max(0, min - padding), max: max + padding };
}

/**
 * A small dependency-free SVG line chart. Handles gaps (unavailable metrics)
 * by breaking the path, and renders an accessible table for screen readers.
 */
export function LineChart({
  series,
  formatValue,
  height = 200,
  min,
  max,
  yTicks = 4,
  ariaLabel,
}: LineChartProps) {
  const gradientId = useId();
  const width = 600;
  const padLeft = 46;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 22;
  const innerWidth = width - padLeft - padRight;
  const innerHeight = height - padTop - padBottom;

  const sampleCount = Math.max(1, ...series.map((entry) => entry.values.length));
  const bounds = extent(series);
  const yMin = min ?? bounds.min;
  const yMax = max ?? bounds.max;

  const xFor = (index: number): number => {
    if (sampleCount <= 1) return padLeft + innerWidth / 2;
    return padLeft + (index / (sampleCount - 1)) * innerWidth;
  };
  const yFor = (value: number): number => {
    const span = yMax - yMin || 1;
    return padTop + innerHeight - ((value - yMin) / span) * innerHeight;
  };

  const ticks = Array.from({ length: yTicks + 1 }, (_, index) => {
    const ratio = index / yTicks;
    const value = yMax - ratio * (yMax - yMin);
    return { value, y: padTop + ratio * innerHeight };
  });

  const buildPath = (entry: ChartSeries): string => {
    let path = '';
    let pen = false;
    entry.values.forEach((value, index) => {
      if (value === null || !Number.isFinite(value)) {
        pen = false;
        return;
      }
      const command = pen ? 'L' : 'M';
      path += `${command}${xFor(index).toFixed(2)},${yFor(value).toFixed(2)} `;
      pen = true;
    });
    return path.trim();
  };

  const hasData = series.some((entry) => entry.values.some((value) => value !== null));

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
        style={{ width: '100%', height: 'auto', overflow: 'visible' }}
      >
        <defs>
          {series.map((entry) => (
            <linearGradient
              key={entry.id}
              id={`${gradientId}-${entry.id}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={entry.color} stopOpacity="0.28" />
              <stop offset="100%" stopColor={entry.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>

        {ticks.map((tick) => (
          <g key={tick.value}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={tick.y}
              y2={tick.y}
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
            />
            <text x={padLeft - 8} y={tick.y + 3} textAnchor="end" className="chart-axis-label">
              {formatValue
                ? formatValue(tick.value, series[0] ?? { id: '', label: '', color: '', values: [] })
                : tick.value.toFixed(0)}
            </text>
          </g>
        ))}

        {!hasData && (
          <text
            x={width / 2}
            y={height / 2}
            textAnchor="middle"
            className="chart-axis-label"
            fill="var(--text-faint)"
          >
            No samples in this range
          </text>
        )}

        {series.map((entry) => {
          const path = buildPath(entry);
          if (!path) return null;
          return (
            <g key={entry.id}>
              <path
                d={`${path} L${xFor(entry.values.length - 1)},${padTop + innerHeight} L${xFor(0)},${
                  padTop + innerHeight
                } Z`}
                fill={`url(#${gradientId}-${entry.id})`}
                stroke="none"
              />
              <path
                d={path}
                fill="none"
                stroke={entry.color}
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        })}
      </svg>

      <div className="chart-legend" style={{ marginTop: 8 }}>
        {series.map((entry) => (
          <span key={entry.id}>
            <span className="legend-swatch" style={{ background: entry.color }} />
            {entry.label}
          </span>
        ))}
      </div>

      <table className="sr-only">
        <caption>{ariaLabel}</caption>
        <thead>
          <tr>
            <th scope="col">Series</th>
            <th scope="col">Latest</th>
          </tr>
        </thead>
        <tbody>
          {series.map((entry) => {
            const last = [...entry.values].reverse().find((value) => value !== null) ?? null;
            return (
              <tr key={entry.id}>
                <th scope="row">{entry.label}</th>
                <td>{last === null ? 'Unavailable' : (formatValue?.(last, entry) ?? last.toFixed(2))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Horizontal usage gauge used for CPU / RAM / disk. */
export function Gauge({
  label,
  value,
  max = 100,
  display,
  detail,
  tone = 'accent',
}: {
  label: string;
  value: number | null;
  max?: number;
  display: string;
  detail?: string;
  tone?: 'accent' | 'good' | 'warn' | 'critical' | 'unknown';
}) {
  const unknown = value === null;
  const pct = unknown ? 0 : Math.min(100, Math.max(0, (value / max) * 100));

  return (
    <div className="gauge">
      <div className="gauge-head">
        <span className="gauge-label">{label}</span>
        <span className="gauge-value">{display}</span>
      </div>
      <div
        className="gauge-track"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={unknown ? undefined : Math.round(value)}
        aria-label={label}
      >
        <div className={`gauge-fill ${unknown ? 'unknown' : tone}`} style={{ width: `${pct}%` }} />
      </div>
      {detail && <div className="gauge-foot">{detail}</div>}
    </div>
  );
}
