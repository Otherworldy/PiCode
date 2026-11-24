/**
 * 手势来源判定。
 *
 * 只有渲染进程里真实发生的按钮激活（含表单提交按钮）才允许转成一次动作调用：React 合成事件本身没有
 * `isTrusted`，必须读原生事件。缺少事件对象或原生事件时按不可信处理（fail closed），
 * 因此渲染期的程序化调用不会被误当成用户操作。
 */
export interface NativePluginUiGestureEvent {
  nativeEvent?: { isTrusted?: unknown } | null;
}

export function isTrustedGesture(event: NativePluginUiGestureEvent | null | undefined): boolean {
  return event?.nativeEvent?.isTrusted === true;
}
