import type { Mermaid, MermaidConfig } from "mermaid";

type ApplyPreview = (value: string | HTMLElement | null) => void;

interface PreviewEntry {
  content: string;
  applyPreview: ApplyPreview;
}

// 每次 renderPreview 都会生成新的 applyPreview 闭包，无法按代码块去重，
// 因此只保留最近若干条记录，供主题切换时重绘使用。
const MAX_PREVIEW_ENTRIES = 120;
const previews: PreviewEntry[] = [];

let mermaid: Mermaid | null = null;
let loading: Promise<Mermaid> | null = null;
let dark = false;
let renderCount = 0;
// mermaid 渲染依赖全局临时节点，串行执行避免多图并发互相覆盖。
let queue: Promise<void> = Promise.resolve();

// 图表按页面宽度缩放后文字可能偏小，点击可查看原始尺寸大图。
const ZOOM_SELECTOR = ".milkdown-code-block .preview svg";
let zoomOverlay: HTMLElement | null = null;
let zoomBound = false;

function handleZoomKey(event: KeyboardEvent) {
  if (event.key === "Escape") closeZoom();
}

function closeZoom() {
  zoomOverlay?.remove();
  zoomOverlay = null;
  document.removeEventListener("keydown", handleZoomKey);
}

function openZoom(source: SVGSVGElement) {
  closeZoom();

  const overlay = document.createElement("div");
  overlay.className = "mermaid-zoom-overlay";

  const panel = document.createElement("div");
  panel.className = "mermaid-zoom-panel";

  const hint = document.createElement("span");
  hint.className = "mermaid-zoom-hint";
  hint.textContent = "点击空白处或按 Esc 关闭";

  const close = document.createElement("button");
  close.type = "button";
  close.className = "mermaid-zoom-close";
  close.textContent = "关闭";
  close.addEventListener("click", closeZoom);

  const body = document.createElement("div");
  body.className = "mermaid-zoom-body";

  const clone = source.cloneNode(true) as SVGSVGElement;
  const width = source.viewBox.baseVal?.width;
  clone.style.width = width > 0 ? `${width}px` : "100%";
  clone.style.height = "auto";
  body.append(clone);

  panel.append(hint, close, body);
  overlay.append(panel);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeZoom();
  });

  (document.querySelector(".app") ?? document.body).append(overlay);
  zoomOverlay = overlay;
  document.addEventListener("keydown", handleZoomKey);
}

function bindZoom() {
  if (zoomBound) return;
  zoomBound = true;
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const svg = target.closest(ZOOM_SELECTOR);
    if (svg instanceof SVGSVGElement) openZoom(svg);
  });
}

function mermaidConfig(): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: dark ? "dark" : "default",
    fontFamily: 'Inter, "Segoe UI", "Microsoft YaHei", sans-serif',
  };
}

function loadMermaid(): Promise<Mermaid> {
  loading ??= import("mermaid").then((module) => {
    mermaid = module.default;
    mermaid.initialize(mermaidConfig());
    return mermaid;
  });
  return loading;
}

function escapeHtml(text: string) {
  const holder = document.createElement("div");
  holder.textContent = text;
  return holder.innerHTML;
}

function errorPreview(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return `<div class="mermaid-preview-error"><strong>图表渲染失败</strong><pre>${escapeHtml(message)}</pre></div>`;
}

function collectPoints(element: Element, inverse: DOMMatrix) {
  const rect = element.getBoundingClientRect();
  if (!rect.width && !rect.height) return [];
  return [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.left, rect.bottom],
    [rect.right, rect.bottom],
  ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(inverse));
}

/**
 * 部分 WebView 里 mermaid 计算出的 viewBox 会小于实际内容（HTML 标签尺寸
 * 未被计入），导致图表右侧被 SVG 视口裁掉。这里在离屏容器中实测各图元
 * 的实际包围盒，把 viewBox 扩展到真实内容范围，并让宽度交给 CSS 控制。
 */
function normalizeSvg(markup: string) {
  const host = document.createElement("div");
  host.style.cssText =
    "position:absolute;left:-100000px;top:0;width:4000px;height:4000px;visibility:hidden;" +
    // 与实际渲染环境（正文 line-height:1.6 + 下方预览标签强制 1.5）对齐，
    // 否则在 body 下测量得到的包围盒会偏小，viewBox 仍可能裁掉底部内容。
    "line-height:1.5;font-family:Inter,\"Segoe UI\",\"Microsoft YaHei\",sans-serif;";
  host.innerHTML = markup;

  const svg = host.querySelector("svg");
  const viewBox = svg?.viewBox.baseVal;
  if (!svg || !viewBox || !viewBox.width || !viewBox.height) return markup;

  document.body.append(host);
  try {
    const matrix = svg.getScreenCTM();
    if (!matrix) return markup;
    const inverse = matrix.inverse();

    let minX = viewBox.x;
    let minY = viewBox.y;
    let maxX = viewBox.x + viewBox.width;
    let maxY = viewBox.y + viewBox.height;

    svg
      .querySelectorAll(
        "foreignObject, rect, circle, ellipse, line, polyline, polygon, path, text, image",
      )
      .forEach((element) => {
        if (element.closest("defs, marker, clipPath, mask, pattern")) return;
        collectPoints(element, inverse).forEach((point) => {
          minX = Math.min(minX, point.x);
          minY = Math.min(minY, point.y);
          maxX = Math.max(maxX, point.x);
          maxY = Math.max(maxY, point.y);
        });
      });

    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return markup;

    const padding = 2;
    const width = maxX - minX + padding * 2;
    const height = maxY - minY + padding * 2;
    svg.setAttribute(
      "viewBox",
      `${minX - padding} ${minY - padding} ${width} ${height}`,
    );
    // 按原始尺寸输出宽度，超出容器时由 CSS 横向滚动，避免缩小后文字不可读。
    svg.setAttribute("width", `${width}`);
    svg.removeAttribute("height");
    // 去掉 mermaid 内联的 max-width 与宽度限制，尺寸完全由上面的属性与样式表决定。
    svg.removeAttribute("style");
  } finally {
    host.remove();
  }
  return host.innerHTML;
}

async function paint(entry: PreviewEntry) {
  const instance = await loadMermaid();
  renderCount += 1;
  try {
    const { svg } = await instance.render(
      `mermaid-diagram-${renderCount}`,
      entry.content,
    );
    entry.applyPreview(normalizeSvg(svg));
  } catch (error) {
    entry.applyPreview(errorPreview(error));
  }
}

function enqueue(entry: PreviewEntry) {
  queue = queue.then(() => paint(entry)).catch(() => undefined);
}

export function isMermaidLanguage(language: string) {
  return language.trim().toLowerCase() === "mermaid";
}

/**
 * 供 Crepe 代码块 renderPreview 使用：仅处理 mermaid 代码块，
 * 返回 undefined 表示异步渲染，完成后通过 applyPreview 回填 SVG。
 */
export function renderMermaidPreview(
  language: string,
  content: string,
  applyPreview: ApplyPreview,
) {
  if (!isMermaidLanguage(language)) return null;
  // 空代码块保留源码编辑界面，方便直接输入图表定义。
  if (!content.trim()) return null;

  bindZoom();
  const entry: PreviewEntry = { content, applyPreview };
  previews.push(entry);
  if (previews.length > MAX_PREVIEW_ENTRIES) previews.shift();
  enqueue(entry);
  return undefined;
}

/** 主题切换后按原有顺序重绘所有图表，保证每块最后应用最新内容。 */
export function setMermaidTheme(isDark: boolean) {
  if (dark === isDark) return;
  dark = isDark;
  mermaid?.initialize(mermaidConfig());
  for (const entry of previews) enqueue(entry);
}
