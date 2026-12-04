// 壳的**引导**（Electron 的 `main` 指到这里）：先把 TS 运行时挂上，再加载业务入口。
//
// 为什么必须是两层：壳的业务代码静态 import 了 `@morlay/zephyr`（→ cordis），而 cordis 的 `.ts` 里有
// 参数属性（`constructor(private ctx)`），Node/Electron 的 strip-only 解析**不支持**它。loader 必须在
// 任何 `.ts` 被加载**之前**挂上，所以不能写在业务模块里。
import { reportFailure } from "./failure.ts";
import { guardHostEnv } from "./shell-env.ts";

// 宿主的 env 里不许有 `ELECTRON_NO_ASAR`（issue #13）：第三方插件会把它写进宿主 `process.env` 且不还原，
// 之后宿主派生的每个子进程都丢掉 asar 支持——`pwsh` / `glob` / `grep` / 后台任务 / 终端全死，报错却指向别处。
// 上游只摘凭据形状与 `DSH_*`，`ELECTRON_*` 一路漏通（`vendor/…/subprocess/src/index.ts:73-87`），
// 所以只能在我们这侧拦。**这一句必须是模块求值的第一件事**：插件激活与宿主装配都在下面的 import 之后。
// 两条「别简化」的判据，简化后症状会以完全不同的样子回来（runner 起不来、报 MODULE_NOT_FOUND）：
// · 不是逐点摘键：Windows Job runner 与 Linux scope helper 的 env 由上游内部 `childEnv()` 现取
//   （`subprocess-local/src/runner-launch.ts:92-110` → `windows-job.ts:153` / `linux-scope.ts:653,700`），
//   spawn spec 的 `env` 到不了它们，而 runner 的 argv[0] 就是 `process.execPath`（桌面里＝应用本体）。
// · 不是给 `process.env` 装不可写属性：`Object.defineProperty(process.env, …)` 抛
//   `ERR_INVALID_OBJECT_DEFINE_PROPERTY`（实测）。所以只能换一层 Proxy，见 `shell-env.ts`。
guardHostEnv();

// 按**变量**动态 import：该包只有 `register.mjs`（没有类型声明），字面量形式会让 tsc 要一份 d.ts。
const loaderPackage: string = "@morlay/dsh-oxc-node";

await import(loaderPackage).catch(async (error: unknown) => {
  await reportFailure("引导（挂 TS 运行时）", error);
  throw error;
});

// 宿主的**子进程**（subprocess 的 runner、PTC 的 `node-script` worker）也要用它：上游那两处默认找
// `tsx/esm`，本仓库不装它（`vendor/patches/build-adaptation/source-loader.patch` 已改成「没注入就抛」）。
// 记进环境而不是各调用点传：宿主动起来之后，它们派生的进程只继承 env——而且必须在**任何 `.ts` 之前**
// 就位，所以放在这里（壳的 `app.ts` 与宿主的装配都晚于这一行）。
process.env.DSH_SOURCE_LOADER ??= import.meta.resolve(loaderPackage);

// 桌面部署的第二个接缝：PTC 的子进程用 `process.execPath` 起（在 Electron 里那是**应用本体**），不带
// `ELECTRON_RUN_AS_NODE` 就会按应用启动——loader 参数与 `process.ts` 都被当成应用参数，落到 strip-only
// 解析。上游为防身份外泄会滤掉这个变量，所以只在显式开关下由补丁透传（见 `patches/source-loader.patch`）。
process.env.DSH_PTC_ELECTRON_RUN_AS_NODE ??= "1";

// 业务入口（动态：必须在 loader 之后）。源码里写 `.ts`，构建（`devkit build`）把它打成 `dist/` 里的 chunk。
await import("./app.ts").catch(async (error: unknown) => {
  await reportFailure("加载入口", error);
  throw error;
});
