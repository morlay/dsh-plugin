// **agent 域的装配规则**（`zephyr-agent` 是 oxlint JS 插件，见 `devpackages/devkit/oxlint/`）。
//
// 只在能力层（`packages/agent/**`）与扩展层（`packages/agent-ex/**`）生效：
// 这些规则咬的是「端点契约怎么实现、行怎么装」的形态，框架层与装配层没有这套结构。
//
// 判据的 home 是 `.agents/standards/how-to-write.md` 的「域包的三层」与「面边界」。
// **规则报错是正常的**：它是改造工单。修产品代码让这些红项归零，别给规则加豁免。

import type { OxlintConfig } from "oxlint";

/** zephyr-agent 插件的路径（配置里引用它时只写这一处）。 */
export const ZEPHYR_AGENT_PLUGIN = "./devpackages/devkit/src/lint/zephyr-agent.ts";

const agent: OxlintConfig = {
  jsPlugins: [ZEPHYR_AGENT_PLUGIN],
  overrides: [
    {
      files: ["packages/agent/**", "packages/agent-ex/**"],
      rules: {
        // `inject(X)` 的 X 必须是契约（`abstract class` / `InjectionToken`），不许是实现类。
        // 实现类只该出现在装配清单里——注入它 = 把「谁实现的」写死在消费方。
        "zephyr-agent/inject-contract": "error",
        // `src/server/` 只许两样：端点契约的服务端实现、api 注册行。
        // host 能力服务（上游插件的适配行）归**包根**。
        "zephyr-agent/server-face-only": "error",
        // `@deepseek-ai/*/remote` 只许在 `src/endpoint/` 的 `loadTypertRemote` 里。
        // `ui` 的 `$mount(上游REMOTE)` 与 `server` 的 `remotes.register(上游REMOTE)` 都要报红——
        // 它们是下一轮改造的清单，给了豁免红项就消失、改造就没人记得。
        "zephyr-agent/remote-in-endpoint": "error",
      },
    },
  ],
};

export default agent;