/**
 * The parts of recharts that the analytics window uses, drawn in one pass. The site's Vite config
 * puts this in place of recharts, which takes 300 ms or more to mount a chart and is half of the
 * window's code. The desktop app keeps recharts, and the charts look the same. An import that's
 * missing here fails the site's build.
 */
import { Children, cloneElement, createContext, isValidElement, useContext, useEffect, useId, useRef, useState } from "react";

const SizeContext = createContext(null);
const X_AXIS_HEIGHT = 30;
const LEGEND_HEIGHT = 28;
const TICK = 6;

export function ResponsiveContainer({ children }) {
  const ref = useRef(null);
  const [size, setSize] = useState(null);
  useEffect(() => {
    // Reports before the first paint, so there's nothing to see in between
    const watch = new ResizeObserver(([{ contentRect: r }]) => setSize((s) => (s?.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height })));
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ width: "100%", height: "100%", minWidth: 0 }}>
      {size?.width > 0 && <SizeContext.Provider value={size}>{children}</SizeContext.Provider>}
    </div>
  );
}

// Descriptions only: the chart around them reads their props
export const CartesianGrid = () => null;
export const XAxis = () => null;
export const YAxis = () => null;
export const Bar = () => null;
export const Line = () => null;
export const Area = () => null;
export const ReferenceLine = () => null;
export const Tooltip = () => null;
export const Legend = () => null;

const num = (v) => Math.round(v * 1000) / 1000;
let pen = null;
function textWidth(text) {
  pen ??= document.createElement("canvas").getContext("2d");
  pen.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  return pen.measureText(text).width;
}
const fiveTicks = ([lo, hi]) => [0, 1, 2, 3, 4].map((i) => lo + ((hi - lo) * i) / 4);

/** Which labels fit: from the last one back, or from both ends in. */
function fitting(ticks, { interval = "preserveEnd", minTickGap = 5 }, left, right) {
  const all = ticks.map((t) => ({ ...t, half: textWidth(t.text) / 2, show: false }));
  let [from, to] = [left, right];
  const last = all.at(-1);
  if (interval === "preserveStartEnd" && last) {
    last.show = true;
    to = Math.min(last.x, right - last.half) - last.half - minTickGap;
    for (const t of all.slice(0, -1)) {
      if (t.x - t.half < from || t.x + t.half > to) continue;
      t.show = true;
      from = t.x + t.half + minTickGap;
    }
  } else {
    for (const t of all.reverse()) {
      if (t !== last && (t.x + t.half > to || t.x - t.half < from)) continue;
      t.show = true;
      to = t.x - t.half - minTickGap;
    }
    all.reverse();
  }
  return all.filter((t) => t.show);
}

/** The same curve as d3's monotoneX. */
function monotone(p) {
  if (p.length < 3) return p.map(([x, y], i) => `${i ? "L" : "M"}${num(x)},${num(y)}`).join("");
  const slope = (i) => (p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]);
  const m = p.map((_, i) => {
    if (i === 0 || i === p.length - 1) return 0;
    const [h0, h1] = [p[i][0] - p[i - 1][0], p[i + 1][0] - p[i][0]];
    const [s0, s1] = [slope(i - 1), slope(i)];
    return (Math.sign(s0) + Math.sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs((s0 * h1 + s1 * h0) / (h0 + h1))) || 0;
  });
  m[0] = (3 * slope(0) - m[1]) / 2;
  m[p.length - 1] = (3 * slope(p.length - 2) - m[p.length - 2]) / 2;
  let d = `M${num(p[0][0])},${num(p[0][1])}`;
  for (let i = 1; i < p.length; i++) {
    const third = (p[i][0] - p[i - 1][0]) / 3;
    d += `C${num(p[i - 1][0] + third)},${num(p[i - 1][1] + third * m[i - 1])},${num(p[i][0] - third)},${num(p[i][1] - third * m[i])},${num(p[i][0])},${num(p[i][1])}`;
  }
  return d;
}
const stepAfter = (p) => p.map(([x, y], i) => (i ? `H${num(x)}V${num(y)}` : `M${num(x)},${num(y)}`)).join("");

function barPath(x, y, w, h, radius) {
  const most = Math.min(w, h) / 2;
  const [a, b, c, d] = radius.map((r) => Math.min(r, most));
  return `M${x},${y + a}A${a},${a},0,0,1,${x + a},${y}H${x + w - b}A${b},${b},0,0,1,${x + w},${y + b}V${y + h - c}A${c},${c},0,0,1,${x + w - c},${y + h}H${x + d}A${d},${d},0,0,1,${x},${y + h - d}Z`;
}

function Chart({ data, margin, children, points = false, cursor = "line" }) {
  const size = useContext(SizeContext);
  const id = useId();
  const box = useRef(null);
  const tip = useRef(null);
  const [at, setAt] = useState(null);

  const parts = Children.toArray(children).filter(isValidElement);
  const all = (type) => parts.filter((c) => c.type === type).map((c) => c.props);
  const [grid, xAxis, tooltip, legend] = [CartesianGrid, XAxis, Tooltip, Legend].map((t) => all(t)[0]);
  const yAxes = all(YAxis).map((a) => ({ ...a, id: a.yAxisId ?? 0, room: a.hide ? 0 : a.width }));
  const [bars, lines, areas] = [Bar, Line, Area].map(all);
  const series = parts.filter((c) => [Bar, Line, Area].includes(c.type)).map((c) => c.props);

  const onRight = (a) => a.orientation === "right";
  const left = margin.left + yAxes.reduce((s, a) => s + (onRight(a) ? 0 : a.room), 0);
  const right = size.width - margin.right - yAxes.reduce((s, a) => s + (onRight(a) ? a.room : 0), 0);
  const top = margin.top;
  const bottom = size.height - margin.bottom - X_AXIS_HEIGHT - (legend ? LEGEND_HEIGHT : 0);
  const step = (right - left) / (points ? Math.max(1, data.length - 1) : data.length);
  const xAt = (i) => left + step * (points ? i : i + 0.5);
  const yOf = (axisId = 0) => {
    const [lo, hi] = yAxes.find((a) => a.id === axisId).domain;
    return (v) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  };
  const label = (v) => String(xAxis.tickFormatter?.(v) ?? v);
  const xTicks = fitting(data.map((d, i) => ({ x: xAt(i), text: label(d[xAxis.dataKey]) })), xAxis, margin.left, size.width - margin.right);
  // Without an axis of its own, the grid is only the plot's top and bottom edge
  const own = yAxes.find((a) => a.id === 0);
  const gridLines = own ? (own.ticks ?? fiveTicks(own.domain)).map(yOf()) : [top, bottom];
  const named = (s) => ({ dataKey: s.dataKey, name: s.dataKey, value: s.dataKey, color: s.stroke ?? s.fill, type: undefined });
  const byLabel = (a, b) => (a.name < b.name ? -1 : 1);

  // Every bar stands on the one before it in its stack
  const barWidth = Math.min(Math.floor(step * 0.8), bars[0]?.maxBarSize ?? Infinity);
  const base = data.map(() => 0);
  const barPaths = bars.map((b) => {
    const y = yOf(b.yAxisId);
    return data.map((d, i) => {
      const v = d[b.dataKey];
      if (!v) return null;
      const from = base[i];
      base[i] += v;
      return barPath(num(xAt(i) - barWidth / 2), num(y(base[i])), barWidth, num(y(from) - y(base[i])), b.radius);
    });
  });
  const pointsOf = (s) => data.map((d, i) => [xAt(i), d[s.dataKey], i]).filter(([, v]) => v != null).map(([x, v, i]) => [x, yOf(s.yAxisId)(v), i]);

  const aim = (e) => {
    const r = box.current.getBoundingClientRect();
    const k = r.width / size.width;
    const [x, y] = [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
    if (x < left || x > right || y < top || y > bottom) return setAt(null);
    const i = points ? Math.round((x - left) / step) : Math.floor((x - left) / step);
    setAt({ i: Math.min(data.length - 1, Math.max(0, i)), y });
  };
  const byKey = (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    setAt((a) => ({ i: Math.min(data.length - 1, Math.max(0, (a?.i ?? (move > 0 ? -1 : data.length)) + move)), y: (top + bottom) / 2 }));
  };
  const row = at && data[at.i];
  const payload = row ? series.map((s) => ({ ...named(s), value: row[s.dataKey], payload: row })).filter((p) => p.value != null) : [];
  useEffect(() => {
    if (!at || !tip.current) return;
    const { offsetWidth: w, offsetHeight: h } = tip.current;
    const place = (v, length, start, end) => (v + 10 + length > end ? Math.max(v - 10 - length, start) : v + 10);
    tip.current.style.transform = `translate(${place(xAt(at.i), w, left, right)}px, ${place(at.y, h, top, bottom)}px)`;
    tip.current.style.visibility = "visible";
  });

  return (
    <div ref={box} className="recharts-wrapper" style={{ position: "relative", width: size.width, height: size.height, cursor: "default" }} onPointerMove={aim} onPointerLeave={() => setAt(null)}>
      <svg className="recharts-surface" width={size.width} height={size.height} role="application" tabIndex={0} onKeyDown={byKey} onBlur={() => setAt(null)} style={{ display: "block", overflow: "visible" }}>
        <clipPath id={id}>
          <rect className="chart-reveal" x={left - 6} y={0} width={right - left + 12} height={size.height} />
        </clipPath>
        {grid && (
          <g className="recharts-cartesian-grid">
            {gridLines.map((y) => (
              <line key={y} stroke="#ccc" x1={left} x2={right} y1={y} y2={y} />
            ))}
          </g>
        )}
        {row && cursor === "band" && <rect className="recharts-tooltip-cursor" pointerEvents="none" x={left + step * at.i} y={top} width={step} height={bottom - top} style={{ fill: tooltip.cursor?.fill, opacity: tooltip.cursor?.opacity }} />}
        {row && cursor === "line" && <path className="recharts-curve recharts-tooltip-cursor" pointerEvents="none" stroke="#ccc" opacity={tooltip.cursor?.opacity} d={`M${xAt(at.i)},${top}V${bottom}`} />}
        {bars.map((b, n) => (
          <g key={b.dataKey} fill={b.fill} className="chart-bars" style={{ transformOrigin: `0 ${bottom}px` }}>
            {barPaths[n].map((d, i) => d && <path key={i} d={d} />)}
          </g>
        ))}
        {areas.map((a) => {
          const line = stepAfter(pointsOf(a));
          return (
            <g key={a.dataKey} clipPath={`url(#${id})`}>
              <path d={`${line}V${bottom}H${left}Z`} fill={a.fill} fillOpacity={a.fillOpacity} />
              <path d={line} fill="none" stroke={a.stroke} strokeWidth={a.strokeWidth} />
            </g>
          );
        })}
        {all(ReferenceLine).map((r) => {
          const x = xAt(data.findIndex((d) => d[xAxis.dataKey] === r.x));
          return (
            <g key={r.x}>
              <line x1={x} x2={x} y1={top} y2={bottom} stroke={r.stroke} strokeDasharray={r.strokeDasharray} />
              <text x={x - 5} y={top + 5} dy="0.71em" textAnchor="end" fill={r.label.fill} fontSize={r.label.fontSize}>{r.label.value}</text>
            </g>
          );
        })}
        {lines.map((l) => (
          <g key={l.dataKey} clipPath={`url(#${id})`}>
            <path d={monotone(pointsOf(l))} fill="none" stroke={l.stroke} strokeWidth={l.strokeWidth} strokeDasharray={l.strokeDasharray} />
            {l.dot && pointsOf(l).map(([x, y, i]) => <circle key={i} cx={x} cy={y} r={at?.i === i ? 0 : l.dot.r} fill={l.dot.fill} />)}
          </g>
        ))}
        {row && [...lines, ...areas].map((s) => pointsOf(s).filter(([, , i]) => i === at.i).map(([x, y]) => <circle key={s.dataKey} cx={x} cy={y} r={s.activeDot?.r ?? 4} fill={s.stroke} stroke="#fff" strokeWidth={2} className="recharts-dot" />))}
        <g fill="#666">
          {xTicks.map((t) => (
            <text key={t.text} x={num(t.x)} y={bottom + TICK + xAxis.tickMargin} dy="0.71em" textAnchor="middle">{t.text}</text>
          ))}
          {yAxes.filter((a) => !a.hide).map((a) =>
            (a.ticks ?? fiveTicks(a.domain)).map((v) => (
              <text key={`${a.id}-${v}`} x={onRight(a) ? right + TICK + 2 : left - TICK - 2} y={yOf(a.id)(v)} dy="0.355em" textAnchor={onRight(a) ? "start" : "end"}>{a.tickFormatter?.(v) ?? v}</text>
            )),
          )}
        </g>
      </svg>
      {legend && (
        <div style={{ position: "absolute", left: margin.left, bottom: margin.bottom, width: size.width - margin.left - margin.right }}>
          {cloneElement(legend.content, { payload: series.map(named).sort(byLabel) })}
        </div>
      )}
      {tooltip && row && (
        <div ref={tip} className="chart-tip" style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none", visibility: "hidden" }}>
          {cloneElement(tooltip.content, { active: true, payload, label: row[xAxis.dataKey] })}
        </div>
      )}
    </div>
  );
}

export const ComposedChart = (props) => <Chart {...props} />;
export const BarChart = (props) => <Chart {...props} cursor="band" />;
export const AreaChart = (props) => <Chart {...props} points />;
