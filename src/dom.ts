// Small helpers for creating DOM elements. Strings are set through textContent, so no escaping is needed.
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

export function trend(value: number): string {
    const rounded = Math.round(value);
    return rounded > 0 ? 'nwh-up' : rounded < 0 ? 'nwh-down' : '';
}
