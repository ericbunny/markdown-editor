import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";

/** 浏览器预览（无 Tauri 运行时）下返回 null，避免窗口 API 抛错 */
function getAppWindow() {
  return "__TAURI_INTERNALS__" in window ? getCurrentWindow() : null;
}

interface WindowControlsProps {
  /** 有未保存的文档时，关闭窗口前二次确认 */
  hasUnsavedChanges: boolean;
}

/** 自绘窗口控制按钮：最小化 / 最大化（还原）/ 关闭 */
export function WindowControls({ hasUnsavedChanges }: WindowControlsProps) {
  const [appWindow] = useState(getAppWindow);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!appWindow) return;
    let disposed = false;

    const syncMaximized = () => {
      appWindow
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch(() => {});
    };

    syncMaximized();
    const unlisten$ = appWindow.onResized(syncMaximized);

    return () => {
      disposed = true;
      unlisten$.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [appWindow]);

  if (!appWindow) return null;

  const closeWindow = () => {
    if (
      hasUnsavedChanges &&
      !window.confirm("有未保存的更改，确定关闭窗口吗？")
    )
      return;
    void appWindow.close();
  };

  return (
    <div className="window-controls">
      <button
        type="button"
        onClick={() => void appWindow.minimize()}
        aria-label="最小化"
        title="最小化"
      >
        <Minus />
      </button>
      <button
        type="button"
        onClick={() => void appWindow.toggleMaximize()}
        aria-label={maximized ? "还原窗口" : "最大化"}
        title={maximized ? "还原窗口" : "最大化"}
      >
        {maximized ? <Copy /> : <Square />}
      </button>
      <button
        type="button"
        className="is-close"
        onClick={closeWindow}
        aria-label="关闭窗口"
        title="关闭窗口"
      >
        <X />
      </button>
    </div>
  );
}
