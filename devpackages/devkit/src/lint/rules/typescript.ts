// 通用 TypeScript / 语义规则（全仓生效）。这些与「面」无关：它们咬的是语言用法。

import type { OxlintConfig } from "oxlint";

const typescript: OxlintConfig = {
  rules: {
    // 8 处全是**别人的名字**（平台/上游约定，改不了）：`__DSH_BROWSER_PANE__`（桌面 preload 桥）、
    // `_undo`/`_redo`（上游 dockkit 公开面）、`_balanced`（micromark token 字段）、
    // `_state`/`_lastProcessedSeq`/`_pendingPlan`（上游 `Session` 私有名，`live-log.ts` 头注写明「改版就失配」）、
    // `__jsExpr`（上游 Loader 协议键，读法已改成 `Reflect.get`）。用选项而不是 disable：
    "eslint/no-underscore-dangle": [
      "error",
      {
        allow: [
          "__DSH_BROWSER_PANE__",
          "_undo",
          "_redo",
          "_balanced",
          "_state",
          "_lastProcessedSeq",
          "_pendingPlan",
          "__jsExpr",
        ],
      },
    ],
    "import/no-cycle": "error",
    "import/no-default-export": "error",
    // 禁止出现不安全的可选链（如 obj?.fn() 中 fn 可能不是函数，或算术运算里混入 ?.）
    "no-unsafe-optional-chaining": "error",
    // 样式表是**模块求值即注册样式**的副作用导入：没有默认导出可赋值，也不需要（框架的 CSS 加载链
    // 按副作用求值，见 `@morlay/zephyr-app/client` 的 css 插件）。这里只放行样式表扩展名，别的裸副作用
    // 导入照报。用选项而不是 disable：
    "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
    "node/no-sync": "error",
    "react/react-in-jsx-scope": "off",
    // 禁止 await 非 Promise 值
    "typescript/await-thenable": "error",
    // 上游标了 @deprecated 的调用面**禁止新增**：别人宣布要撤的 API，我们靠上去就是给自己定一个撤销日期。
    // 开 error 而非 warning：warning 不进退出码，久了等于没有。
    // 换不掉时只有两条路：上游确实没给替代 → 记债并写清销账条件；否则按行豁免
    // （`// oxlint-disable-next-line typescript/no-deprecated` + 同一处说明为什么现在不能换）。
    "typescript/no-deprecated": "error",
    "typescript/no-explicit-any": "error",
    // 40 处全仓实测分类：24 处装饰器令牌（`@Injectable`/`@Remote` 等，装配按类令牌取）、
    // 6 处抽象契约占位、16 处空类替身（`node:*` 的浏览器替身、`InjectionToken` 的构造面）。
    // **没有一处是「命名空间当类用」**——那才是这条规则要挡的形态。用选项而不是 disable：
    "typescript/no-extraneous-class": ["error", { allowWithDecorator: true, allowEmpty: true }],
    // 异步悬空：未 await、未 .catch、未显式 void 的 Promise 直接报错（与既有 `void promise` 习惯一致）。
    "typescript/no-floating-promises": "error",
    // tsrs 后端（`tsrs-lint`）把这条报得比 tsgolint 宽：测试里 `void promise` 是**故意的**丢弃写法
    // （`onTestFinished(() => void app.dispose())` 这类），按语义它确实「丢弃返回值」，不构成本仓的缺陷。
    "typescript/no-meaningless-void-operator": "off",
    // 把 Promise 传给不支持异步的回调（如 if (asyncFn()) 或 forEach(async () => {})）
    "typescript/no-misused-promises": "error",
    "typescript/no-namespace": "error",
    // 禁止对不可能为 null/undefined 的值使用非空断言 !
    "typescript/no-unnecessary-type-assertion": "error",
    // 对「cast-free 边界判据」有系统性误报（31 处里 24 处是同一形态）：`isForwardedFace<T>(proxy): proxy is T`、
    // `unwrap<T>(result: unknown): T | undefined`、`asImpl<T>`、`isRowOf<T>`——这些 `T` 是**调用点声明的类型**，
    // 运行期没有任何值能携带它（`unknown → T` 这一跳正是上一轮把 `as` 收进判据的产物）。
    // 让规则满意的三条路都更差：给参数加空转的 `| T`、加无见证的类型参数、或者删 `T` 让调用点写回 `as`。
    // 另有 5 处 ctx 事件面（`serial<R>`/`bail<R>`/`waterfall<R>`）改成必填 `next` 会**改变派发行为**；
    // 4 处 `Equal<L, R>` 的内层 `T` 是判据固有构造，换成 `[L] extends [R]` 会削弱判别力。
    "typescript/no-unnecessary-type-parameters": "off",
    "typescript/no-unsafe-type-assertion": "error",
    // 禁止直接 throw 字符串或普通对象，必须 throw Error 实例（保住堆栈追踪）
    "typescript/only-throw-error": "error",
    // 禁止在条件判断中对非布尔值做隐式真值判断（如 if (str) 或 if (num)，防 "" 和 0 踩坑）
    "typescript/strict-boolean-expressions": "error",
    // 强制 switch 覆盖联合类型的所有分支，新增枚举/联合项时编译期逼你改完所有分支
    "typescript/switch-exhaustiveness-check": "error",
    // 纯风格：要求把不捕获外部变量的函数提到模块级。本仓不少工厂函数的闭包是刻意的（测试夹具、按作用域建实例），
    // 提到模块级反而破坏「一个作用域一份」的语义。
    "unicorn/consistent-function-scoping": "off",
    // 语义风险：`sort()` 是**原地**排序，`toSorted()` 返回新数组；本仓多处依赖原地修改（例如对同一数组的后续引用），
    // 逐处改成 `toSorted()` 会静默改变行为。要改的是调用点而不是规则，所以整条关掉。
    "unicorn/no-array-sort": "off",
  },
};

export default typescript;