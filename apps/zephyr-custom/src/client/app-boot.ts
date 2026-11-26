/**
 * 应用的 client 入口（vite 的 root = 本目录）。
 *
 * 只组合链：装配全在 `appClientProviders()`（框架链 + 各业务链）里。
 * 装配与挂载在框架的 `bootstrapClient` 里——入口归应用，能力归框架。
 */
import "@morlay/zephyr-ui/brand-font.css";
import "@morlay/zephyr-app/client/base.css";
import { bootstrapClient } from "@morlay/zephyr-app/client";
import { appClientProviders } from "./client.provide.ts";

// `localStorage` / `sessionStorage` 的代理**装与还原都在框架的 `bootstrapClient` 里**：
// 那是启动前提（和「挂 #root」「先拆 React 树再卸服务」同一层），应用入口不该知道有个 shim——
// 而且它必须和 app 的生命周期一起还原（装了不还原，HMR 重跑入口会覆盖旧的内存表、数据静默丢失）。
await bootstrapClient({ providers: appClientProviders() });
