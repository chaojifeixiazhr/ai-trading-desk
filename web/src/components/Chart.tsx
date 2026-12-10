import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesMarkersPluginApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Bar, Fill } from "../api";
import { price } from "../format";

// 图表时间统一显示北京时间（lightweight-charts 按 UTC 显示，这里平移 8 小时）
const OFFSET = 8 * 3600;
const toChartTime = (seconds: number) => (seconds + OFFSET) as UTCTimestamp;
// 与 styles.css 的配色一致：盈利（涨）红、亏损（跌）绿，均线和强调色用金
const UP = "#e5534b";
const DOWN = "#34b27d";
const GOLD = "#d4a24c";
const INK = { bg: "#12110f", grid: "#1b1916", text: "#8f877a", border: "#2a2622" };
const FONT = "IBM Plex Mono, Consolas, monospace";

export type PriceLine = { price: number; color: string; title: string; dashed?: boolean };

const emaSeries = (bars: Bar[], period = 20) => {
  const alpha = 2 / (period + 1);
  let value = 0;
  return bars.map((bar, index) => {
    value = index ? bar.close * alpha + value * (1 - alpha) : bar.close;
    return { time: toChartTime(bar.start), value };
  });
};

// 成交点：买入在 K 线下方向上箭头，卖出在上方向下箭头；开仓 / 平仓用文字区分
const fillMarkers = (bars: Bar[], fills: Fill[]): SeriesMarker<Time>[] => {
  if (!bars.length) return [];
  const markers = fills.flatMap((fill) => {
    const seconds = fill.time / 1000;
    const bar = bars.find((item) => item.start <= seconds && seconds < item.end) || (seconds >= bars.at(-1)!.start ? bars.at(-1) : null);
    if (!bar || seconds < bars[0].start) return [];
    const buy = fill.side === "BUY";
    const opening = fill.positionSide === "SHORT" ? !buy : buy;
    return [{
      time: toChartTime(bar.start),
      position: buy ? "belowBar" : "aboveBar",
      shape: buy ? "arrowUp" : "arrowDown",
      color: buy ? UP : DOWN,
      text: `${opening ? "开" : "平"} ${price(fill.price)}`,
      size: 1,
    } as SeriesMarker<Time>];
  });
  return markers.sort((left, right) => Number(left.time) - Number(right.time));
};

// 鼠标停在一根K 上时显示它的开高低收；顺带给出实体、量和前面几根比是几倍，判断「强K」用
const pad2 = (value: number) => String(value).padStart(2, "0");
const barTime = (seconds: number) => { const d = new Date((seconds + OFFSET) * 1000); return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
const volumeText = (value: number) => (value >= 1e8 ? `${(value / 1e8).toFixed(2)}亿` : value >= 1e4 ? `${(value / 1e4).toFixed(1)}万` : value.toFixed(0));
type Legend = { time: string; open: number; high: number; low: number; close: number; change: number | null; volume: number; bodyX: number | null; volX: number | null; closeAt: number };
const legendOf = (bars: Bar[], index: number): Legend => {
  const bar = bars[index];
  let body = 0;
  let vol = 0;
  const n = Math.min(10, index);
  const m = Math.min(20, index);
  for (let k = index - n; k < index; k += 1) body += Math.abs(bars[k].close - bars[k].open);
  for (let k = index - m; k < index; k += 1) vol += bars[k].volume;
  const previous = index ? bars[index - 1].close : null;
  return {
    time: barTime(bar.start), open: bar.open, high: bar.high, low: bar.low, close: bar.close,
    change: previous ? (bar.close / previous - 1) * 100 : null,
    volume: bar.volume,
    bodyX: n && body ? Math.abs(bar.close - bar.open) / (body / n) : null,
    volX: m && vol ? bar.volume / (vol / m) : null,
    closeAt: (bar.close - bar.low) / (bar.high - bar.low || 1),
  };
};

const NO_FILLS: Fill[] = [];
const NO_LINES: PriceLine[] = [];

export function CandleChart({ bars, fills = NO_FILLS, priceLines = NO_LINES, focus, height, viewKey, legend = false, onPriceClick, hideTime = false }: {
  bars: Bar[];
  fills?: Fill[];
  priceLines?: PriceLine[];
  // 复盘时把可视范围定位到这笔交易附近（秒）
  focus?: { from: number; to: number } | null;
  height?: number;
  // 当前显示的是什么（标的 + 周期）；只有它变了才重新定位可视范围
  viewKey?: string;
  // 鼠标停在K 线上时，左上角显示这根K 的开高低收（默认不开，看盘和复盘页保持原样）
  legend?: boolean;
  // K 线回放练习：在图上点一下，把那个位置的价格交出去（挂单、设止损止盈用）。不传就和原来一样
  onPriceClick?: (price: number) => void;
  // 盲练：不显示时间轴和左上角的时间
  hideTime?: boolean;
}) {
  const barsRef = useRef<Bar[]>(bars);
  barsRef.current = bars;
  const clickRef = useRef(onPriceClick);
  clickRef.current = onPriceClick;
  const [hover, setHover] = useState<Legend | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<{ candles: ISeriesApi<"Candlestick">; volume: ISeriesApi<"Histogram">; ema: ISeriesApi<"Line"> } | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const linesRef = useRef<ReturnType<ISeriesApi<"Candlestick">["createPriceLine"]>[]>([]);

  useEffect(() => {
    if (!host.current) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: INK.bg }, textColor: INK.text, fontFamily: FONT, attributionLogo: false },
      grid: { vertLines: { color: INK.grid }, horzLines: { color: INK.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: INK.border },
      timeScale: { borderColor: INK.border, timeVisible: true, secondsVisible: false },
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false });
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" } });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const ema = chart.addSeries(LineSeries, { color: "rgba(212, 162, 76, 0.6)", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    chartRef.current = chart;
    seriesRef.current = { candles, volume, ema };
    markersRef.current = createSeriesMarkers(candles, []);
    // 回放练习点价格：用网页自己的 click。图表库把 0.5 秒内的第二下当成双击的前半截吞掉，挂单价、止损连着点会丢一下；
    // 拖动过的（平移图表）不算，点在价格轴、时间轴上也不算
    const element = host.current;
    let down: { x: number; y: number } | null = null;
    const onDown = (event: MouseEvent) => { down = { x: event.clientX, y: event.clientY }; };
    const onClick = (event: MouseEvent) => {
      if (!clickRef.current) return;
      if (down && Math.abs(event.clientX - down.x) + Math.abs(event.clientY - down.y) > 5) return;
      const rect = element.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const pane = chart.paneSize();
      if (x < 0 || y < 0 || x > pane.width || y > pane.height) return;
      const value = candles.coordinateToPrice(y);
      if (value != null && Number.isFinite(Number(value))) clickRef.current(Number(value));
    };
    element.addEventListener("mousedown", onDown);
    element.addEventListener("click", onClick);
    if (legend) {
      chart.subscribeCrosshairMove((param) => {
        if (param.time == null || !param.point) { setHover(null); return; }
        const seconds = Number(param.time) - OFFSET;
        const list = barsRef.current;
        const index = list.findIndex((item) => item.start === seconds);
        setHover(index >= 0 ? legendOf(list, index) : null);
      });
    }
    return () => {
      element.removeEventListener("mousedown", onDown);
      element.removeEventListener("click", onClick);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersRef.current = null;
      linesRef.current = [];
    };
  }, []);

  // 数据刷新（看盘每 10–15 秒一次）不能动你拖动、缩放后的视野：
  // 只有换了标的 / 周期（viewKey 变了）或第一次有数据时才定位可视范围；
  // 平时新数据只是在末尾追加或改最后几根，就逐根 update，图表自己会在你停在最右边时跟着走
  const shownRef = useRef<{ key: string | undefined; bars: Bar[] } | null>(null);
  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    const candle = (bar: Bar) => ({ time: toChartTime(bar.start), open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    const vol = (bar: Bar) => ({ time: toChartTime(bar.start), value: bar.volume, color: bar.close >= bar.open ? "rgba(229,83,75,0.3)" : "rgba(52,178,125,0.3)" });
    const shown = shownRef.current;
    const sameView = Boolean(shown && shown.key === viewKey && shown.bars.length && bars.length);
    const previous = shown?.bars || [];
    const appended = sameView && bars.length >= previous.length && bars.length - previous.length <= 20
      && bars[previous.length - 1]?.start === previous.at(-1)!.start && bars[0].start === previous[0].start;
    if (appended) {
      const from = previous.length - 1;
      const ema = emaSeries(bars);
      for (let index = from; index < bars.length; index += 1) {
        series.candles.update(candle(bars[index]));
        series.volume.update(vol(bars[index]));
        series.ema.update(ema[index]);
      }
    } else {
      // 同一个视图但数据整体变了（比如补了更早的历史）：按时间记住视野，换完数据再放回去
      const keep = sameView ? chart.timeScale().getVisibleRange() : null;
      series.candles.setData(bars.map(candle));
      series.volume.setData(bars.map(vol));
      series.ema.setData(emaSeries(bars));
      if (keep) chart.timeScale().setVisibleRange(keep);
    }
    shownRef.current = { key: viewKey, bars };
    markersRef.current?.setMarkers(fillMarkers(bars, fills));
    if (sameView || !bars.length) return;
    if (focus) {
      const fromIndex = Math.max(0, bars.findIndex((bar) => bar.end > focus.from) - 40);
      const toIndexRaw = bars.findIndex((bar) => bar.start > focus.to);
      const toIndex = (toIndexRaw < 0 ? bars.length - 1 : toIndexRaw) + 25;
      chart.timeScale().setVisibleLogicalRange({ from: fromIndex, to: Math.min(toIndex, bars.length + 5) });
    } else {
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - 160), to: bars.length + 4 });
    }
  }, [bars, fills, focus, viewKey]);

  useEffect(() => {
    chartRef.current?.applyOptions({ timeScale: { visible: !hideTime } });
  }, [hideTime]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const line of linesRef.current) series.candles.removePriceLine(line);
    linesRef.current = priceLines.map((line) => series.candles.createPriceLine({ price: line.price, color: line.color, title: line.title, lineWidth: 1, lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true }));
  }, [priceLines]);

  if (!legend) return <div className="chart-host" ref={host} style={height ? { height } : undefined} />;
  return (
    <div className="chart-wrap">
      <div className="chart-host" ref={host} style={height ? { height } : undefined} />
      {hover && (
        <div className="chart-legend">
          {!hideTime && <span>{hover.time}</span>}
          <span>开 {price(hover.open)}</span>
          <span>高 {price(hover.high)}</span>
          <span>低 {price(hover.low)}</span>
          <span className={hover.close >= hover.open ? "up" : "down"}>收 {price(hover.close)}{hover.change != null ? ` ${hover.change >= 0 ? "+" : ""}${hover.change.toFixed(2)}%` : ""}</span>
          <span>量 {volumeText(hover.volume)}</span>
          <small>实体 {hover.bodyX == null ? "—" : `${hover.bodyX.toFixed(1)} 倍`} · 量 {hover.volX == null ? "—" : `${hover.volX.toFixed(1)} 倍`} · 收在 {Math.round(hover.closeAt * 100)}%</small>
        </div>
      )}
    </div>
  );
}

// 权益曲线：按平仓日累计的净盈亏，只画一条线，不加别的
export function EquityChart({ points }: { points: { day: string; net: number; total: number }[] }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current || !points.length) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: INK.text, fontFamily: FONT, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: INK.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: { borderVisible: false },
      crosshair: { vertLine: { color: INK.border, labelBackgroundColor: "#2a2622" }, horzLine: { visible: false, labelVisible: false } },
      handleScroll: false,
      handleScale: false,
    });
    const area = chart.addSeries(AreaSeries, {
      lineColor: GOLD,
      lineWidth: 2,
      topColor: "rgba(212, 162, 76, 0.22)",
      bottomColor: "rgba(212, 162, 76, 0)",
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: { type: "price", precision: 0, minMove: 1 },
    });
    area.setData(points.map((point) => ({ time: point.day, value: Number(point.total.toFixed(2)) })));
    // 零线：曲线在它上方就是整体赚钱
    area.createPriceLine({ price: 0, color: "#3a352e", lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "" });
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [points]);
  return <div className="equity-host" ref={host} />;
}
