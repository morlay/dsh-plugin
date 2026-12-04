// **oxlint 配置的组装点**：把各域的规则合成一份。
//
// 改规则去 `rules/*.ts`，按域分文件（类型用法 / 面边界 / 测试豁免 / agent 域装配 / 工具链自身）。
// 拆文件的原因：单文件里「哪条属于面边界、哪条属于测试豁免」看不出来，加规则时要在两百行 JSON 里找位置。
//
// 为什么在 `devkit` 而不是仓库根：这些是**判据**，与 `../audit/` 同属工具链层
// （`devpackages/AGENTS.md`：本层出「判据、生成物、构建期清单写回」）。
// 根上的 `oxlint.config.ts` 只 `export { default } from` 本模块——记忆点只有一处。
//
// TS 能跑的前提：oxlint 由 node 启动，而 `pnpm-workspace.yaml` 的
// `nodeOptions: "--import @oxc-node/core/register"` 给所有 node 进程挂了 TS 转译。

import type { OxlintConfig } from "oxlint";
import base from "./rules/base.ts";
import typescript from "./rules/typescript.ts";
import faces from "./rules/faces.ts";
import tests from "./rules/tests.ts";
import agent from "./rules/agent.ts";
import toolchain from "./rules/toolchain.ts";
import exportsRules from "./rules/exports.ts";

export { ZEPHYR_AGENT_PLUGIN } from "./rules/agent.ts";
export { ZEPHYR_FACES_PLUGIN } from "./rules/exports.ts";
// 生成物路径的 home 在 `./base-manifest.ts`：`rules/base.ts` 与这里共用同一份。
export { PACKAGE_EXPORTS_MANIFEST } from "./base-manifest.ts";

/**
 * 把若干份配置合成一份。
 *
 * **只合 `rules` / `overrides` / `jsPlugins` 三个键，且用展开而不是 `Object.assign`**：
 * `Object.assign(merged, part)` 会把 `part.overrides` 整份替换掉已累积的那份，紧接着再拼一次就
 * 得到重复的 override（实测：一份 override 出现两遍）。其余键（`plugins` / `categories` /
 * `options` / `ignorePatterns`）只由 `base` 提供——它们是「全局只有一份」的事实，分散就会互相覆盖。
 * @param parts - 各域配置。
 * @returns 合成后的配置。
 */
function combine(...parts: readonly OxlintConfig[]): OxlintConfig {
  const rules: NonNullable<OxlintConfig["rules"]> = {};
  const overrides: NonNullable<OxlintConfig["overrides"]> = [];
  const jsPlugins = new Set<string>();
  const globals: OxlintConfig = {};
  for (const part of parts) {
    Object.assign(rules, part.rules ?? {});
    if (part.overrides !== undefined) overrides.push(...part.overrides);
    for (const plugin of part.jsPlugins ?? []) {
      jsPlugins.add(typeof plugin === "string" ? plugin : plugin.specifier);
    }
    // 全局键（plugins / categories / options / ignorePatterns）以**先出现的那份**为准：
    // `base` 排在最前，所以它们只可能来自 `base`。
    for (const key of ["plugins", "categories", "options", "ignorePatterns"] as const) {
      if (globals[key] === undefined && part[key] !== undefined) {
        Object.assign(globals, { [key]: part[key] });
      }
    }
  }
  return {
    ...globals,
    ...(jsPlugins.size === 0 ? {} : { jsPlugins: [...jsPlugins] }),
    rules,
    ...(overrides.length === 0 ? {} : { overrides }),
  };
}

export default combine(base, typescript, faces, tests, agent, exportsRules, toolchain);