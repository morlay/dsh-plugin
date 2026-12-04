/**
 * 浏览器里的 `node:*` 替身。
 *
 * 宿主半的代码有时被**同包的相对导入**拖进 client 图（典型是 `client/connection` 的 client 半引到
 * `src/loopback-hostname.ts`、再链到 `src/http-bridge.ts`，那里 `import { Readable } from 'node:stream'`）。
 * vite 默认把 `node:*` 换成 browser-external 代理，**读取成员时抛错**，于是一整条入口求值中断——页面白屏
 * 且只有一条难以归因的报错。这里给出求值安全的空实现：这些 API 在浏览器里本不该被调用，但模块求值不应中断。
 *
 * **两份形态、同一语义**：dev 形态逐文件服务，缺失的具名导入只是 undefined（运行期），这份 ESM 够用；
 * 联邦构建走 rolldown，它把"没有该具名导出"当**构建错误**（`MISSING_EXPORT`），那里得用 CJS 形态的
 * `node-stub.cjs`——CJS 的具名导入不校验存在性。
 *
 * 这里**只有具名导出**（`import/no-default-export`）：替身补的是具名成员，客户端图里没有
 * `import x from "node:*"` 的默认导入；CJS 那份是 `module.exports` 形状，由各自的加载方式决定。
 */
// 每个替身都带一条 no-op `on()`：文件头的语义是「求值安全、调用不抛」，空类体保证不了这一点
// （真被调用时是 `undefined is not a function`），也说不清它替的是谁。
/** `node:stream` 的 `Readable` 替身。 */
export class Readable {
  /** 订阅（替身：不记监听者，也不抛）。
   * @returns 自身（node 的链式调用形状）。
   */
  on(): this {
    return this;
  }
}
/** `node:stream` 的 `Writable` 替身。 */
export class Writable {
  /** @returns 自身 */
  on(): this {
    return this;
  }
}
/** `node:stream` 的 `Duplex` 替身。 */
export class Duplex {
  /** @returns 自身 */
  on(): this {
    return this;
  }
}
/** `node:stream` 的 `Transform` 替身。 */
export class Transform {
  /** @returns 自身 */
  on(): this {
    return this;
  }
}
/** `node:stream` 的 `PassThrough` 替身。 */
export class PassThrough {
  /** @returns 自身 */
  on(): this {
    return this;
  }
}
export const pipeline = (...args: unknown[]): void => {
  const done = args.at(-1);
  if (typeof done === "function") Reflect.apply(done, undefined, []);
};
export const promises = {};