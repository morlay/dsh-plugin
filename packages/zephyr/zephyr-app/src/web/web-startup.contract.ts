// web 启动值契约（host/port/trustedHosts）：装配方给值，消费方注入。
//
// **部署值不走机制**：端口与地址只从**配置面**来（`configureWebStartup({ host, port })`，见 `provide.ts`），
// 本层不读环境变量。`zephyr dev` / `bootstrap.mjs` / 桌面壳这些**启动器**负责把「命令行 flag ⊕ `PORT` /
// `HOST` 环境变量 ⊕ 缺省值」折叠成一个值再传进来。
import { Injectable } from "@morlay/zephyr";

export interface WebStartupValues {
  readonly host?: string;
  readonly port?: number;
  readonly tls?: unknown;
  readonly publicUrl?: string;
  readonly trustedHosts?: string[];
}

/** 装配面给 {@link WebStartup} 的配置（`configure(WebStartupDefault, { host, port })`）。 */
export interface WebStartupConfig {
  /** 监听地址；缺省 `127.0.0.1`。 */
  readonly host?: string;
  /** 监听端口；缺省 `3080`，`0` = 由系统分配。 */
  readonly port?: number;
}

@Injectable()
export abstract class WebStartup {
  abstract readonly values: WebStartupValues;
}
