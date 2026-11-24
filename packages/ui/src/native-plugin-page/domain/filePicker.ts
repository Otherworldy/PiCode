/** 宿主 UI 里被选中文件的展示名与字节句柄；不含路径。 */
export type NativePluginPagePickedFile = Pick<File, "name" | "size" | "arrayBuffer">;

/**
 * 浏览器单文件选择框：`<input type="file">`，`multiple = false`，用户取消返回 `null`。
 *
 * 浏览器只在可信用户手势的同步调用栈里允许打开文件对话框，所以 `click()` 就在本函数里执行，
 * 调用方必须在宿主按钮的点击处理器中直接调用它（不要先 `await`）。
 */
export function pickNativePluginPageFile(): Promise<NativePluginPagePickedFile | null> {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = false;
    input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true");
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.width = "0";
    input.style.height = "0";

    let settled = false;
    const cleanup = (file: NativePluginPagePickedFile | null) => {
      if (settled) return;
      settled = true;
      input.removeEventListener("change", onChange);
      input.removeEventListener("cancel", onCancel);
      input.remove();
      resolve(file);
    };
    const onChange = () => {
      const file = input.files && input.files.length === 1 ? input.files[0] : undefined;
      cleanup(file ?? null);
    };
    const onCancel = () => cleanup(null);

    input.addEventListener("change", onChange);
    input.addEventListener("cancel", onCancel);
    const body = document.body;
    if (!body) {
      cleanup(null);
      return;
    }
    body.append(input);
    // 同步打开：浏览器只在此调用栈仍处于可信手势时弹框。
    input.click();
  });
}
