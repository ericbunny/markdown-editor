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

async function paint(entry: PreviewEntry) {
  const instance = await loadMermaid();
  renderCount += 1;
  try {
    const { svg } = await instance.render(
      `mermaid-diagram-${renderCount}`,
      entry.content,
    );
    entry.applyPreview(svg);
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
