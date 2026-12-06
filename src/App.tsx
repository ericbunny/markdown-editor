import {
  CSSProperties,
  DragEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import {
  Code2,
  FilePlus2,
  FileText,
  FileInput,
  FolderOpen,
  FolderTree,
  ListTree,
  Moon,
  Network,
  Redo2,
  Save,
  Settings,
  Sun,
  Undo2,
  X,
} from "lucide-react";
import { SourceEditor } from "./editor/SourceEditor";
import { EditorHandle } from "./editor/EditorHandle";
import { ExplorerPanel } from "./editor/ExplorerPanel";
import {
  DEFAULT_SETTINGS,
  EditorSettings,
  SettingsPanel,
} from "./editor/SettingsPanel";
import {
  extractOutline,
  OutlineItem,
  OutlinePanel,
} from "./editor/OutlinePanel";
import { VisualEditor } from "./editor/VisualEditor";
import { WindowControls } from "./WindowControls";
import "./App.css";

const MarkmapPanel = lazy(() =>
  import("./editor/MarkmapPanel").then((module) => ({
    default: module.MarkmapPanel,
  })),
);

type EditorMode = "visual" | "source";
interface DocumentTab {
  id: number;
  name: string;
  path: string | null;
  sourcePath: string | null;
  markdown: string;
  savedMarkdown: string | null;
}

interface TabContextMenu {
  documentId: number;
  x: number;
  y: number;
}

const SETTINGS_KEY = "markdown-editor.settings";
const ZOOM_KEY = "markdown-editor.zoom";
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.1;
const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "txt"];
const IMPORT_EXTENSIONS = [
  "doc",
  "docx",
  "docm",
  "odt",
  "rtf",
  "epub",
  "pdf",
  "ppt",
  "pps",
  "pot",
  "pptx",
  "pptm",
  "ppsx",
  "ppsm",
  "odp",
  "xls",
  "xlsx",
  "xlsm",
  "xlsb",
  "ods",
  "csv",
];
let nextDocumentId = 1;

function createDocument(
  markdown = "",
  path: string | null = null,
  name = fileName(path),
  sourcePath: string | null = null,
  savedMarkdown: string | null = markdown,
): DocumentTab {
  return {
    id: nextDocumentId++,
    name,
    path,
    sourcePath,
    markdown,
    savedMarkdown,
  };
}

function loadSettings(): EditorSettings {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    if (!stored) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(stored) as Partial<EditorSettings>;
    // 将上一版的默认行高迁移到新的紧凑默认值，用户设置的其他值保持不变。
    if (parsed.lineHeight === 1.75)
      parsed.lineHeight = DEFAULT_SETTINGS.lineHeight;
    // 旧版默认页面宽度（760px / 900px）迁移为铺满内容区，减少两侧留白。
    if (parsed.pageWidth === "760px" || parsed.pageWidth === "900px")
      parsed.pageWidth = DEFAULT_SETTINGS.pageWidth;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function loadZoom() {
  const stored = Number(localStorage.getItem(ZOOM_KEY));
  return Number.isFinite(stored) && stored > 0 ? clampZoom(stored) : 1;
}

function fileName(path: string | null) {
  if (!path) return "未命名.md";
  return path.split(/[\\/]/).pop() ?? path;
}

function importedFileName(path: string) {
  return fileName(path).replace(/\.[^.]+$/, "") + ".md";
}

function fileExtension(path: string) {
  return path.split(".").pop()?.toLowerCase() ?? "";
}

function App() {
  const editorRef = useRef<EditorHandle>(null);
  const editorShellRef = useRef<HTMLElement>(null);
  const [documents, setDocuments] = useState<DocumentTab[]>([]);
  const [activeDocumentId, setActiveDocumentId] = useState<number | null>(null);
  const [mode, setMode] = useState<EditorMode>(
    () => loadSettings().defaultMode,
  );
  const [dark, setDark] = useState(false);
  const [zoom, setZoom] = useState(loadZoom);
  const [shellWidth, setShellWidth] = useState(0);
  const [editorRevision, setEditorRevision] = useState(0);
  const [status, setStatus] = useState("就绪");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [markmapOpen, setMarkmapOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tabContextMenu, setTabContextMenu] = useState<TabContextMenu | null>(
    null,
  );
  const [settings, setSettings] = useState<EditorSettings>(loadSettings);

  const activeDocument = documents.find(
    (document) => document.id === activeDocumentId,
  );
  const markdown = activeDocument?.markdown ?? "";
  const name = activeDocument?.name ?? "Markdown 编辑器";
  const path = activeDocument?.path ?? null;
  const dirty = activeDocument
    ? markdown !== activeDocument.savedMarkdown
    : false;
  const hasUnsavedDocuments = documents.some(
    (document) => document.markdown !== document.savedMarkdown,
  );
  const title = useMemo(
    () => `${dirty ? "● " : ""}${name} - Markdown Editor`,
    [dirty, name],
  );
  const outlineItems = useMemo(() => extractOutline(markdown), [markdown]);

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (!hasUnsavedDocuments) return;
    const confirmClose = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmClose);
    return () => window.removeEventListener("beforeunload", confirmClose);
  }, [hasUnsavedDocuments]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(ZOOM_KEY, String(zoom));
  }, [zoom]);

  // 记录编辑区可用宽度（不受缩放影响），供“100% 页面宽度”换算成固定像素。
  // 固定像素宽度才能让图表在缩放时与文字等比变化，百分比宽度会抵消缩放。
  useEffect(() => {
    const shell = editorShellRef.current;
    if (!shell) return;
    const observer = new ResizeObserver((entries) => {
      setShellWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(shell);
    return () => observer.disconnect();
  }, []);

  // Ctrl/Cmd + 滚轮整体缩放内容区域，普通滚轮保持滚动。
  useEffect(() => {
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".editor-shell"))
        return;
      event.preventDefault();
      setZoom((current) =>
        clampZoom(current * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)),
      );
    };
    window.addEventListener("wheel", handleWheel, { passive: false });
    return () => window.removeEventListener("wheel", handleWheel);
  }, []);

  // Ctrl/Cmd + 0 恢复 100% 缩放。
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "0") {
        event.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [settingsOpen]);

  useEffect(() => {
    if (!tabContextMenu) return;
    const closeMenu = () => setTabContextMenu(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("pointerdown", closeMenu);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("blur", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [tabContextMenu]);

  const updateDocument = useCallback(
    (id: number, patch: Partial<Omit<DocumentTab, "id">>) => {
      setDocuments((current) =>
        current.map((document) =>
          document.id === id ? { ...document, ...patch } : document,
        ),
      );
    },
    [],
  );

  const syncActiveDocument = useCallback(() => {
    if (activeDocumentId === null) return "";
    const currentMarkdown = editorRef.current?.getMarkdown();
    if (currentMarkdown !== undefined)
      updateDocument(activeDocumentId, { markdown: currentMarkdown });
    return currentMarkdown ?? markdown;
  }, [activeDocumentId, markdown, updateDocument]);

  const newDocument = useCallback(() => {
    syncActiveDocument();
    const document = createDocument();
    setDocuments((current) => [...current, document]);
    setActiveDocumentId(document.id);
    setEditorRevision((revision) => revision + 1);
    setStatus("已新建文档");
  }, [syncActiveDocument]);

  const openDocument = useCallback(async () => {
    const selected = await open({
      multiple: true,
      filters: [{ name: "Markdown", extensions: MARKDOWN_EXTENSIONS }],
    });
    if (!selected) return;

    const selectedPaths = Array.isArray(selected) ? selected : [selected];
    syncActiveDocument();

    try {
      const openedDocuments: DocumentTab[] = [];
      for (const selectedPath of selectedPaths) {
        const existing = documents.find(
          (document) =>
            document.path === selectedPath ||
            document.sourcePath === selectedPath,
        );
        if (existing) {
          openedDocuments.push(existing);
          continue;
        }
        const contents = await readTextFile(selectedPath);
        openedDocuments.push(createDocument(contents, selectedPath));
      }
      const newDocuments = openedDocuments.filter(
        (opened) => !documents.some((document) => document.id === opened.id),
      );
      setDocuments((current) => [...current, ...newDocuments]);
      setActiveDocumentId(openedDocuments[openedDocuments.length - 1].id);
      setEditorRevision((revision) => revision + 1);
      setStatus(`已打开 ${openedDocuments.length} 个文档`);
    } catch (error) {
      setStatus(`打开失败：${String(error)}`);
    }
  }, [documents, syncActiveDocument]);

  const openDirectory = useCallback(async () => {
    const selected = await open({ directory: true, multiple: false });
    if (!selected || Array.isArray(selected)) return;
    setWorkspacePath(selected);
    setExplorerOpen(true);
    setOutlineOpen(false);
    setStatus(`已打开目录 ${fileName(selected)}`);
  }, []);

  const openWorkspaceFile = useCallback(
    async (selectedPath: string) => {
      syncActiveDocument();
      const existing = documents.find(
        (document) =>
          document.path === selectedPath ||
          document.sourcePath === selectedPath,
      );
      if (existing) {
        setActiveDocumentId(existing.id);
        setEditorRevision((revision) => revision + 1);
        return;
      }
      try {
        const contents = await readTextFile(selectedPath);
        const document = createDocument(contents, selectedPath);
        setDocuments((current) => [...current, document]);
        setActiveDocumentId(document.id);
        setEditorRevision((revision) => revision + 1);
        setStatus(`已打开 ${document.name}`);
      } catch (error) {
        setStatus(`打开失败：${String(error)}`);
      }
    },
    [documents, syncActiveDocument],
  );

  const importDocument = useCallback(async () => {
    const selected = await open({
      multiple: true,
      filters: [{ name: "可导入的文档", extensions: IMPORT_EXTENSIONS }],
    });
    if (!selected) return;

    const selectedPaths = Array.isArray(selected) ? selected : [selected];
    syncActiveDocument();

    try {
      const importedDocuments: DocumentTab[] = [];
      for (const selectedPath of selectedPaths) {
        const existing = documents.find(
          (document) => document.sourcePath === selectedPath,
        );
        if (existing) {
          importedDocuments.push(existing);
          continue;
        }
        const contents = await invoke<string>("convert_document_to_markdown", {
          path: selectedPath,
        });
        importedDocuments.push(
          createDocument(
            contents,
            null,
            importedFileName(selectedPath),
            selectedPath,
            null,
          ),
        );
      }
      const newDocuments = importedDocuments.filter(
        (imported) =>
          !documents.some((document) => document.id === imported.id),
      );
      setDocuments((current) => [...current, ...newDocuments]);
      setActiveDocumentId(importedDocuments[importedDocuments.length - 1].id);
      setEditorRevision((revision) => revision + 1);
      setStatus(`已导入 ${importedDocuments.length} 个文档`);
    } catch (error) {
      setStatus(`导入失败：${String(error)}`);
    }
  }, [documents, syncActiveDocument]);

  const openDroppedFiles = useCallback(
    async (files: File[]) => {
      syncActiveDocument();
      const openedDocuments: DocumentTab[] = [];
      const unsupportedFiles: string[] = [];

      for (const file of files) {
        if (!MARKDOWN_EXTENSIONS.includes(fileExtension(file.name))) {
          unsupportedFiles.push(file.name);
          continue;
        }
        try {
          const contents = await file.text();
          openedDocuments.push(createDocument(contents, null, file.name));
        } catch (error) {
          setStatus(`打开失败：${String(error)}`);
        }
      }

      if (openedDocuments.length > 0) {
        setDocuments((current) => [...current, ...openedDocuments]);
        setActiveDocumentId(openedDocuments[openedDocuments.length - 1].id);
        setEditorRevision((revision) => revision + 1);
        setStatus(`已打开 ${openedDocuments.length} 个文档`);
      }
      if (unsupportedFiles.length > 0) {
        setStatus(
          `仅支持拖入 Markdown：${unsupportedFiles.join("、")}，其他格式请用“导入”`,
        );
      }
    },
    [syncActiveDocument],
  );

  const dragDepth = useRef(0);
  const isFileDrag = (event: DragEvent<HTMLElement>) =>
    event.dataTransfer.types.includes("Files");

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) void openDroppedFiles(files);
  };

  useEffect(() => {
    const prevent = (event: Event) => event.preventDefault();
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);

  const saveDocument = useCallback(
    async (saveAs = false) => {
      if (activeDocumentId === null) return;
      const documentId = activeDocumentId;
      let target = saveAs ? null : path;
      if (!target) {
        target = await save({
          defaultPath: name,
          filters: [{ name: "Markdown", extensions: ["md"] }],
        });
      }
      if (!target) return;

      try {
        const currentMarkdown = syncActiveDocument();
        await writeTextFile(target, currentMarkdown);
        updateDocument(documentId, {
          name: fileName(target),
          path: target,
          markdown: currentMarkdown,
          savedMarkdown: currentMarkdown,
        });
        setStatus(`已保存 ${fileName(target)}`);
      } catch (error) {
        setStatus(`保存失败：${String(error)}`);
      }
    },
    [activeDocumentId, name, path, syncActiveDocument, updateDocument],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveDocument(event.shiftKey);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
        event.preventDefault();
        if (event.shiftKey) void importDocument();
        else void openDocument();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        newDocument();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [importDocument, newDocument, openDocument, saveDocument]);

  const switchMode = () => {
    syncActiveDocument();
    setMarkmapOpen(false);
    setMode((current) => (current === "visual" ? "source" : "visual"));
    setEditorRevision((revision) => revision + 1);
  };

  const selectDocument = (id: number) => {
    if (id === activeDocumentId) return;
    syncActiveDocument();
    setActiveDocumentId(id);
    setEditorRevision((revision) => revision + 1);
  };

  const closeDocument = (id: number) => {
    const document = documents.find((item) => item.id === id);
    if (!document) return;
    const currentMarkdown =
      id === activeDocumentId ? syncActiveDocument() : document.markdown;
    if (
      currentMarkdown !== document.savedMarkdown &&
      !window.confirm(`“${document.name}”尚未保存，确定关闭吗？`)
    )
      return;

    const index = documents.findIndex((item) => item.id === id);
    const remaining = documents.filter((item) => item.id !== id);
    setDocuments(remaining);
    if (id === activeDocumentId) {
      const next = remaining[Math.min(index, remaining.length - 1)];
      setActiveDocumentId(next?.id ?? null);
    }
    setEditorRevision((revision) => revision + 1);
  };

  const revealDocument = async (documentId: number) => {
    const document = documents.find((item) => item.id === documentId);
    setTabContextMenu(null);
    if (!document) return;

    let documentPath = document.path ?? document.sourcePath;
    if (!documentPath) {
      const target = await save({
        defaultPath: document.name,
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (!target) return;

      try {
        const markdown =
          document.id === activeDocumentId
            ? syncActiveDocument()
            : document.markdown;
        await writeTextFile(target, markdown);
        updateDocument(document.id, {
          name: fileName(target),
          path: target,
          markdown,
          savedMarkdown: markdown,
        });
        documentPath = target;
      } catch (error) {
        setStatus(`保存失败：${String(error)}`);
        return;
      }
    }

    try {
      await revealItemInDir(documentPath);
      setStatus(`已打开 ${document.name} 所在位置`);
    } catch (error) {
      setStatus(`打开文件位置失败：${String(error)}`);
    }
  };

  const changeActiveMarkdown = useCallback(
    (nextMarkdown: string) => {
      if (activeDocumentId === null) return;
      updateDocument(activeDocumentId, { markdown: nextMarkdown });
    },
    [activeDocumentId, updateDocument],
  );

  const updateSettings = (next: EditorSettings) => {
    if (next.defaultMode !== settings.defaultMode) {
      syncActiveDocument();
      setMode(next.defaultMode);
      setEditorRevision((revision) => revision + 1);
    }
    setSettings(next);
  };

  const selectOutlineItem = (item: OutlineItem) => {
    setMarkmapOpen(false);
    if (mode !== "visual") {
      setMode("visual");
      setEditorRevision((revision) => revision + 1);
    }

    window.setTimeout(
      () => {
        const headings = document.querySelectorAll<HTMLElement>(
          ".visual-editor .ProseMirror h1, .visual-editor .ProseMirror h2, .visual-editor .ProseMirror h3, .visual-editor .ProseMirror h4, .visual-editor .ProseMirror h5, .visual-editor .ProseMirror h6",
        );
        headings[item.headingIndex]?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      },
      mode === "visual" ? 0 : 120,
    );
  };

  const fontFamily = {
    default: "var(--font-ui)",
    serif: 'Georgia, "Times New Roman", "Microsoft YaHei", serif',
    mono: "var(--font-mono)",
  }[settings.fontFamily];
  const sourceFont = {
    default: "var(--font-mono)",
    cascadia: '"Cascadia Code", Consolas, monospace',
    jetbrains: '"JetBrains Mono", Consolas, monospace',
  }[settings.sourceFont];
  const boldColor = {
    default: "var(--text)",
    accent: "var(--accent)",
    red: "#d64545",
  }[settings.boldColor];
  // 页面宽度为 100% 时换算成固定像素，缩放时正文与图表才能等比变化。
  const pageWidth =
    settings.pageWidth === "100%"
      ? shellWidth > 0
        ? `${Math.round(shellWidth)}px`
        : "100%"
      : settings.pageWidth;
  const appStyle = {
    "--ui-font-size": `${settings.uiFontSize}px`,
    "--editor-font-size": `${settings.editorFontSize}px`,
    "--editor-font-family": fontFamily,
    "--editor-background": settings.backgroundColor ?? "var(--surface)",
    "--editor-line-height": settings.lineHeight,
    "--editor-page-width": pageWidth,
    "--editor-bold-color": boldColor,
    "--source-font-family": sourceFont,
    "--source-max-height": settings.sourceMaxHeight,
    "--image-max-width": `${settings.imageMaxWidth}%`,
    "--editor-zoom": zoom,
  } as CSSProperties;

  return (
    <main
      className={`${dark ? "app app-dark" : "app"}${settings.typewriterMode ? " typewriter-mode" : ""}`}
      style={appStyle}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header className="app-header" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <span className="brand-mark" aria-hidden="true" data-tauri-drag-region>
            <FileText size={16} />
          </span>
          <span className="brand-name" data-tauri-drag-region>
            {name}
          </span>
          {dirty && <span className="dirty-dot" title="有未保存的更改" />}
        </div>

        <nav className="app-actions" aria-label="文档操作">
          <button
            type="button"
            onClick={newDocument}
            title="新建"
            aria-label="新建"
          >
            <FilePlus2 />
          </button>
          <button
            type="button"
            className="action-with-label"
            onClick={() => void openDocument()}
            title="打开 Markdown (Ctrl+O)"
            aria-label="打开 Markdown"
          >
            <FolderOpen />
            <span>打开</span>
          </button>
          <button
            type="button"
            className={`action-with-label ${explorerOpen ? "active" : ""}`}
            onClick={() => void openDirectory()}
            title="打开目录"
            aria-label="打开目录"
            aria-pressed={explorerOpen}
          >
            <FolderTree />
            <span>目录</span>
          </button>
          <button
            type="button"
            className="action-with-label"
            onClick={() => void importDocument()}
            title="导入文档 (Ctrl+Shift+O)"
            aria-label="导入文档"
          >
            <FileInput />
            <span>导入</span>
          </button>
          <button
            type="button"
            onClick={() => void saveDocument()}
            title="保存 (Ctrl+S)"
            aria-label="保存"
            disabled={!activeDocument}
          >
            <Save />
          </button>
          <button
            type="button"
            onClick={() => editorRef.current?.undo()}
            title="撤销 (Ctrl+Z)"
            aria-label="撤销"
            disabled={!activeDocument || markmapOpen}
          >
            <Undo2 />
          </button>
          <button
            type="button"
            onClick={() => editorRef.current?.redo()}
            title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
            aria-label="重做"
            disabled={!activeDocument || markmapOpen}
          >
            <Redo2 />
          </button>
          <span className="toolbar-separator" />
          <button
            type="button"
            className={outlineOpen ? "active" : ""}
            onClick={() => {
              setOutlineOpen((value) => !value);
              setExplorerOpen(false);
            }}
            title={outlineOpen ? "隐藏大纲" : "显示大纲"}
            aria-label={outlineOpen ? "隐藏大纲" : "显示大纲"}
            aria-pressed={outlineOpen}
            disabled={!activeDocument}
          >
            <ListTree />
          </button>
          <button
            type="button"
            className={`action-with-label ${mode === "source" ? "active" : ""}`}
            onClick={switchMode}
            title={mode === "visual" ? "查看 Markdown 源码" : "返回可视化编辑"}
            aria-label={
              mode === "visual" ? "查看 Markdown 源码" : "返回可视化编辑"
            }
            aria-pressed={mode === "source"}
            disabled={!activeDocument}
          >
            <Code2 />
            <span>{mode === "visual" ? "源码" : "预览"}</span>
          </button>
          <button
            type="button"
            className={`action-with-label ${markmapOpen ? "active" : ""}`}
            onClick={() => {
              if (!markmapOpen) syncActiveDocument();
              setMarkmapOpen((value) => !value);
            }}
            title={markmapOpen ? "返回编辑器" : "查看 Markmap 思维导图"}
            aria-label={markmapOpen ? "返回编辑器" : "查看 Markmap 思维导图"}
            aria-pressed={markmapOpen}
            disabled={!activeDocument}
          >
            <Network />
            <span>{markmapOpen ? "编辑" : "导图"}</span>
          </button>
          <button
            type="button"
            onClick={() => setDark((value) => !value)}
            title="切换主题"
            aria-label="切换主题"
            aria-pressed={dark}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          <button
            type="button"
            className={settingsOpen ? "active" : ""}
            title="编辑器设置"
            aria-label="编辑器设置"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((value) => !value)}
          >
            <Settings />
          </button>
        </nav>
        <WindowControls hasUnsavedChanges={hasUnsavedDocuments} />
      </header>

      <div className="document-tabs" role="tablist" aria-label="打开的文档">
        {documents.map((document) => {
          const isActive = document.id === activeDocumentId;
          const isDirty = document.markdown !== document.savedMarkdown;
          return (
            <div
              key={document.id}
              className={`document-tab ${isActive ? "active" : ""}`}
              role="tab"
              aria-selected={isActive}
              onContextMenu={(event) => {
                event.preventDefault();
                selectDocument(document.id);
                setTabContextMenu({
                  documentId: document.id,
                  x: Math.min(event.clientX, window.innerWidth - 190),
                  y: Math.min(event.clientY, window.innerHeight - 54),
                });
              }}
            >
              <button
                type="button"
                className="document-tab-select"
                title={document.path ?? document.sourcePath ?? document.name}
                onClick={() => selectDocument(document.id)}
              >
                <FileText />
                <span>{document.name}</span>
                {isDirty && <i title="有未保存的更改" />}
              </button>
              <button
                type="button"
                className="document-tab-close"
                title="关闭"
                aria-label={`关闭 ${document.name}`}
                onClick={() => closeDocument(document.id)}
              >
                <X />
              </button>
            </div>
          );
        })}
      </div>

      <div
        className={`workspace ${(explorerOpen && workspacePath) || (activeDocument && outlineOpen && !markmapOpen) ? "sidebar-visible" : ""}`}
      >
        {explorerOpen && workspacePath && (
          <ExplorerPanel
            rootPath={workspacePath}
            onOpenFile={(selectedPath) => void openWorkspaceFile(selectedPath)}
            onError={setStatus}
          />
        )}
        {activeDocument && outlineOpen && !markmapOpen && (
          <OutlinePanel items={outlineItems} onSelect={selectOutlineItem} />
        )}
        <section className="editor-shell" ref={editorShellRef}>
          {!activeDocument ? (
            <div className="empty-workspace">
              <FileText aria-hidden="true" />
              <p>尚未打开文档</p>
              <span>新建文档，或打开、导入已有文件</span>
            </div>
          ) : markmapOpen ? (
            <Suspense
              fallback={<div className="markmap-loading">正在生成导图…</div>}
            >
              <MarkmapPanel markdown={markdown} />
            </Suspense>
          ) : mode === "visual" ? (
            <VisualEditor
              ref={editorRef}
              key={`visual-${activeDocumentId}-${editorRevision}`}
              initialMarkdown={markdown}
              dark={dark}
              onChange={changeActiveMarkdown}
            />
          ) : (
            <SourceEditor
              ref={editorRef}
              key={`source-${activeDocumentId}-${editorRevision}`}
              initialMarkdown={markdown}
              dark={dark}
              onChange={changeActiveMarkdown}
            />
          )}
        </section>
      </div>

      <footer className="status-bar">
        <span className="status-message">{status}</span>
        <span className="status-chip">
          {mode === "visual" ? "可视化模式" : "Markdown 源码模式"}
        </span>
        <span className="status-chip">
          {markdown.length.toLocaleString()} 字符
        </span>
        {zoom !== 1 && (
          <span className="status-chip">缩放 {Math.round(zoom * 100)}%</span>
        )}
        <button
          type="button"
          onClick={() => void saveDocument(true)}
          disabled={!activeDocument}
        >
          另存为
        </button>
      </footer>

      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <FileInput />
          <p>松开以打开文档</p>
          <span>支持 Markdown 文档，其他格式请使用“导入”</span>
        </div>
      )}

      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {tabContextMenu &&
        (() => {
          const contextDocument = documents.find(
            (document) => document.id === tabContextMenu.documentId,
          );
          const hasPath = Boolean(
            contextDocument?.path ?? contextDocument?.sourcePath,
          );
          return (
            <div
              className="tab-context-menu"
              role="menu"
              aria-label="文档标签页操作"
              style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => void revealDocument(tabContextMenu.documentId)}
              >
                <FolderOpen aria-hidden="true" />
                <span>
                  {hasPath ? "打开文件位置" : "另存为并打开文件位置"}
                </span>
              </button>
            </div>
          );
        })()}
    </main>
  );
}

export default App;
