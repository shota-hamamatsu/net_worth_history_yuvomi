// DOM作成と日本語表記の小さな補助関数。文字列は textContent で入れるのでエスケープ不要。
export function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function svg<K extends keyof SVGElementTagNameMap>(
    tag: K,
    attributes: Record<string, string | number>,
    text?: string,
): SVGElementTagNameMap[K] {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
}

export function button(text: string, className: string): HTMLButtonElement {
    const node = el('button', className, text);
    node.type = 'button';
    return node;
}

const YEN = new Intl.NumberFormat('ja-JP', {
    style: 'currency',
    currency: 'JPY',
    maximumFractionDigits: 0,
});
const MAN = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });

export function yen(value: number): string {
    return YEN.format(Math.round(value) || 0);
}

export function signedYen(value: number): string {
    const rounded = Math.round(value);
    return rounded > 0 ? `+${YEN.format(rounded)}` : yen(rounded);
}

export function axisLabel(value: number): string {
    if (Math.abs(value) < 10_000) return `${MAN.format(value)}円`;
    if (Math.abs(value) >= 100_000_000) return `${MAN.format(value / 100_000_000)}億円`;
    return `${MAN.format(value / 10_000)}万円`;
}

export function trend(value: number): string {
    const rounded = Math.round(value);
    return rounded > 0 ? 'nwh-up' : rounded < 0 ? 'nwh-down' : '';
}

export function monthLabel(date: string): string {
    return `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月`;
}

export function dateLabel(date: string): string {
    return `${monthLabel(date)}${Number(date.slice(8, 10))}日`;
}
