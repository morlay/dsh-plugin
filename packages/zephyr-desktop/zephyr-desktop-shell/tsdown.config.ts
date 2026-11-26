// 两个入口：库面（清单与纯函数）与 Electron 主进程入口。
//
// `electron` 是可选 peer，必须外部化——打进产物就等于把 Electron 本体塞进 asar。
import { defineConfig } from "tsdown";

export default defineConfig({
  // `src/storage-backend.ts` 是**浏览器半**（页面侧的后端工厂，`exports` 的 `./storage-backend`）：
  // 单独出口，页面按它 import，不经过只出 node 面的包根。
  entry: ["src/index.ts", "src/main.ts", "src/app.ts", "src/preload.ts", "src/storage-backend.ts"],
  external: ["electron"],
});
