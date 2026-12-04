// **面出口的两条规则**（`zephyr-faces` 是 oxlint JS 插件，见 `devpackages/devkit/src/lint/zephyr-faces.ts`）。
//
// 作用域是**全仓 `packages/\*\*`**：这两条是面边界判据，与域无关——框架层、能力层、扩展层、
// bundle 层都有「面」，也都会犯「相对路径穿面」这个错。
//
// 用户口径（原文）：
//   1. 「约定出口就不要用相对路径了」→ 跨面引用走包名出口；
//   2. 「是必须开口，除非是那种纯实现」→ 有 `src/<面>/` 就开 `./<面>` 出口。
//
// **规则报错是正常的**：它同时是改造工单。修产品代码让红项归零，别给规则加豁免。

import type { OxlintConfig } from "oxlint";

/** zephyr-faces 插件的路径（配置里引用它时只写这一处）。 */
export const ZEPHYR_FACES_PLUGIN = "./devpackages/devkit/src/lint/zephyr-faces.ts";

const exportsRules: OxlintConfig = {
  jsPlugins: [ZEPHYR_FACES_PLUGIN],
  overrides: [
    {
      files: ["packages/**"],
      excludeFiles: ["**/__tests__/**"],
      rules: {
        // 包内跨面引用必须走包名出口：`@morlay/<包>/<面>`。
        // 相对路径穿面会让面边界无法判——`root→ui` 与 `root→contract` 在文本上无从区分。
        "zephyr-faces/cross-face-needs-package-name": "error",
        // `src/<面>/index.ts` 存在就必须开 `./<面>` 出口。
        // 纯实现面（包内外都没有跨面消费者）可以不开，但要说明理由。
        "zephyr-faces/face-needs-export": "error",
        // 契约面不许手写 wire 方法名清单（`export type XxxRemoteMethods = "a" | "b"`）：
        // 上游给这一组加一个 `@Remote` 时它不会红，写了等于白写。改用 `keyof <契约>`。
        // 面方向按 `how-to-write.md` 的「面边界」表判。**自引的包名说明符与相对路径同权**：
        // `ui/a.ts` 引 `@morlay/<本包>/server` 与引 `../server/b.ts` 是同一道边界，只是换了写法。
        // 这条必须与「跨面走包名」成对上线——否则改造成包名之后，方向违规会从红变成看不见。
        "zephyr-faces/cross-face-direction": "error",
        // **跨面 re-export 一律不许**（与 `import` 分开判）：
        // 包根是**宿主门面**，它转出本包的服务实现与装配函数，那些都拖宿主依赖。
        // 浏览器半要取契约/端点类型时只能走 `./contract` / `./endpoint` 出口；
        // **包根也转 contract 的话，浏览器半引一次包根就把宿主实现带进前端 bundle。**
        // （`dsh-permission/src/index.ts` 的注释自己写着这件事，但第一行仍在转——历史遗留形态。）
        "zephyr-faces/cross-face-reexport": "error",
        // **浏览器半不许引本包根**：这是前端 bundle 污染的**直接**防线。
        // 比上一条更直接命中危害：即使包根还转着，只要浏览器半不引它，就不会带进去。
        "zephyr-faces/browser-no-own-root": "error",
        "zephyr-faces/handwritten-remote-methods": "error",
        // 契约面不许 `implements <上游接口>`：`implements` 是单向的，看不见上游多出成员。
        // 改用 `AssertTrue<AssertCoveredStrict<上游接口, 契约>>`（双向，加成员立刻红）。
        "zephyr-faces/no-implements-upstream": "error",
      },
    },
  ],
};

export default exportsRules;
