/**
 * 按键名逐项复制设置值时的自有属性写入。
 *
 * `target[key] = value` 遇到 `__proto__` 走的是原型写入：不新增键，反而把对象原型换成数据，
 * 于是该键在解释、投影与文档往返里静默丢失（其他自定义键也可能踩到继承来的 setter）。
 * 键名是数据不是代码路径，这里统一用 defineProperty，保证任意合法键名原样往返。
 */
export function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
}
