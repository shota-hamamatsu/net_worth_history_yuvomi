// Draws net worth (lines) and its changes (bars) in one SVG with a shared horizontal axis.
import { el, svg, trend } from './dom.ts';
import {
    axisLabel,
    dateLabel,
    monthLabel,
    shortDay,
    shortMonth,
    signedYen,
    tr,
    yen,
} from './i18n.ts';
import { type View, niceTicks, valueOf } from './logic.ts';

export interface Series {
    id: number | null; // null is household net worth
    name: string;
    className: string; // color (nwh-c-* in style.css)
}

const LINE_HEIGHT = 240;
const BAR_HEIGHT = 110;
const TOP = 12;
const GAP = 40;
const BOTTOM = 26;
const HEIGHT = TOP + LINE_HEIGHT + GAP + BAR_HEIGHT + BOTTOM;
const LABEL_GAP = 14;

const canvas = document.createElement('canvas').getContext('2d');

/** Width of the axis text (12px). Measured, because it varies widely between languages. */
function textWidth(text: string): number {
    if (!canvas) return text.length * 9;
    canvas.font = `12px ${getComputedStyle(document.body).fontFamily}`;
    return canvas.measureText(text).width;
}

/**
 * The ticks and the bottom of the vertical axis. The bottom follows the actual minimum rather than a tick,
 * so that a slightly negative value (such as card payments) does not leave a whole tick of empty space.
 */
function axis(values: number[], intervals: number): [ticks: number[], min: number] {
    const ticks = niceTicks(values, intervals);
    const lowest = Math.min(0, ...values);
    if (lowest === 0) return [ticks, 0];
    const min = Math.max(ticks[0] ?? 0, lowest - ((ticks.at(-1) ?? 0) - lowest) * 0.04);
    return [ticks.filter((tick) => tick >= min), min];
}

/** Draws the chart in host. The caller is responsible for redrawing when the width changes. */
export function drawChart(host: HTMLElement, view: View, series: Series[]): void {
    const { points, previous, daily } = view;
    const width = Math.max(host.clientWidth, 280);
    const values = points.flatMap((point) => series.map(({ id }) => valueOf(point, id)));
    const deltas = points.map((point, i) => point.total - (points[i - 1] ?? previous).total);
    const [lineTicks, lineMin] = axis(values, 5);
    const [barTicks, barMin] = axis(deltas, 3);
    const labels = [...lineTicks, ...barTicks].map(axisLabel);
    const left = Math.max(...labels.map(textWidth)) + 18;
    const band = (width - left - 12) / points.length;
    const x = (i: number): number => left + band * (i + 0.5);
    const scale = (ticks: number[], min: number, top: number, height: number) => {
        const max = ticks.at(-1) ?? 1;
        return (value: number): number => top + ((max - value) / (max - min)) * height;
    };
    const lineY = scale(lineTicks, lineMin, TOP, LINE_HEIGHT);
    const barTop = TOP + LINE_HEIGHT + GAP;
    const barY = scale(barTicks, barMin, barTop, BAR_HEIGHT);

    const chart = svg('svg', {
        class: 'nwh-svg',
        width,
        height: HEIGHT,
        viewBox: `0 0 ${width} ${HEIGHT}`,
        role: 'img',
        tabindex: 0,
        'aria-label': tr('chart.aria'),
    });
    const grid = (ticks: number[], y: (value: number) => number): void => {
        for (const tick of ticks) {
            chart.append(
                svg('line', {
                    class: tick === 0 ? 'nwh-zero' : 'nwh-grid',
                    x1: left,
                    x2: width - 12,
                    y1: y(tick),
                    y2: y(tick),
                }),
                svg(
                    'text',
                    { class: 'nwh-axis', x: left - 8, y: y(tick) + 4, 'text-anchor': 'end' },
                    axisLabel(tick),
                ),
            );
        }
    };
    grid(lineTicks, lineY);
    grid(barTicks, barY);
    chart.append(
        svg(
            'text',
            { class: 'nwh-axis nwh-axis--title', x: left, y: barTop - 14 },
            `${tr('total')} – ${tr(daily ? 'delta.daily' : 'delta.monthly')}`,
        ),
    );

    // Show evenly spaced dates from the right end (now), as many as fit without overlapping
    const dayText = daily ? shortDay : shortMonth;
    const labelWidth = Math.max(...points.map(({ date }) => textWidth(dayText(date))));
    const every = Math.max(1, Math.ceil((labelWidth + LABEL_GAP) / band));
    points.forEach(({ date }, i) => {
        if ((points.length - 1 - i) % every !== 0) return;
        chart.append(
            svg(
                'text',
                { class: 'nwh-axis', x: x(i), y: HEIGHT - 6, 'text-anchor': 'middle' },
                dayText(date),
            ),
        );
    });

    const barWidth = Math.min(24, Math.max(1, band - 2));
    deltas.forEach((delta, i) => {
        if (Math.round(delta) === 0) return;
        const height = Math.max(1, Math.abs(barY(delta) - barY(0)));
        chart.append(
            svg('rect', {
                class: `nwh-bar ${trend(delta)}`,
                x: x(i) - barWidth / 2,
                y: delta > 0 ? barY(0) - height : barY(0),
                width: barWidth,
                height,
                rx: Math.min(2, barWidth / 2),
            }),
        );
    });

    const crosshair = svg('line', {
        class: 'nwh-crosshair',
        y1: TOP,
        y2: barTop + BAR_HEIGHT,
        visibility: 'hidden',
    });
    chart.append(crosshair);
    // Draw the account lines first so that the total line ends up on top
    const ordered = [...series].reverse();
    const dots = ordered.map(({ id, className }) => {
        const path = points
            .map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${lineY(valueOf(p, id)).toFixed(1)}`)
            .join('');
        chart.append(svg('path', { class: `nwh-line ${className}`, d: path }));
        const dot = svg('circle', { class: `nwh-dot ${className}`, r: 4 });
        chart.append(dot);
        return dot;
    });

    const tooltip = el('div', 'nwh-tooltip');
    // The chart always runs left to right. Only the tooltip content follows the document direction
    host.dir = 'ltr';
    tooltip.dir = document.documentElement.dir;
    tooltip.hidden = true;
    tooltip.setAttribute('role', 'status');
    const last = points.length - 1;
    const placeDots = (i: number): void => {
        const point = points[i];
        if (!point) return;
        ordered.forEach(({ id }, n) => {
            dots[n]?.setAttribute('cx', String(x(i)));
            dots[n]?.setAttribute('cy', String(lineY(valueOf(point, id))));
        });
    };
    let active = -1;
    const show = (i: number): void => {
        const point = points[i];
        if (!point || i === active) return;
        active = i;
        placeDots(i);
        crosshair.setAttribute('x1', String(x(i)));
        crosshair.setAttribute('x2', String(x(i)));
        crosshair.setAttribute('visibility', 'visible');

        const before = points[i - 1] ?? previous;
        tooltip.replaceChildren(
            el('strong', undefined, daily ? dateLabel(point.date) : monthLabel(point.date)),
        );
        for (const { id, name, className } of series) {
            const value = valueOf(point, id);
            const delta = value - valueOf(before, id);
            const row = el('div', 'nwh-tooltip__row');
            row.append(
                el('i', `nwh-key ${className}`),
                el('span', 'nwh-tooltip__name', name),
                el('span', 'nwh-num', yen(value)),
                el('span', `nwh-num ${trend(delta)}`, signedYen(delta)),
            );
            tooltip.append(row);
        }
        tooltip.hidden = false;
        const space = 14;
        const right = x(i) + space;
        const flipped = x(i) - space - tooltip.offsetWidth;
        const start = right + tooltip.offsetWidth <= width ? right : Math.max(0, flipped);
        tooltip.style.left = `${start}px`;
    };
    const hide = (): void => {
        active = -1;
        tooltip.hidden = true;
        crosshair.setAttribute('visibility', 'hidden');
        placeDots(last);
    };
    placeDots(last);

    const fromPointer = (event: PointerEvent): void => {
        const offset = event.clientX - chart.getBoundingClientRect().left - left;
        show(Math.min(last, Math.max(0, Math.floor(offset / band))));
    };
    chart.addEventListener('pointermove', fromPointer);
    chart.addEventListener('pointerdown', fromPointer);
    chart.addEventListener('pointerleave', (event) => {
        if (event.pointerType === 'mouse') hide(); // on touch, keep the values after the finger is lifted
    });
    chart.addEventListener('blur', hide);
    chart.addEventListener('keydown', (event) => {
        const from = active < 0 ? points.length : active; // the first press starts from now
        const next = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key];
        if (event.key === 'Escape') hide();
        if (next === undefined) return;
        event.preventDefault();
        show(Math.min(last, Math.max(0, next)));
    });
    host.replaceChildren(chart, tooltip);
}
