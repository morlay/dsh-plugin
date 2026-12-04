// 系统提示契约：令牌按服务语义命名（上游注册名 `systemPrompt`）。
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";
import type { SystemPrompt as SystemPromptService } from "@deepseek-ai/dsh-system-prompt";

// 能力词汇：装配结果（分节与上下文）、它们的排序名，以及两个约定小节名。消费方拿它们拼提示词、
// 或按名字问某一节的顺序，不必自己去引 `@deepseek-ai/dsh-system-prompt`。
/** 装配后的一节提示词。 */
export type { AssembledSection } from "@deepseek-ai/dsh-system-prompt";
/** 装配的入参（`assemble(context, …)` 的 `context`）。 */
export type { AssembleContext } from "@deepseek-ai/dsh-system-prompt";
/** 装配后的一段运行时上下文。 */
export type { AssembledContext } from "@deepseek-ai/dsh-system-prompt";
/** 分节排序用的名字（`getSectionOrder` 的入参）。 */
export type { PromptSectionOrderName } from "@deepseek-ai/dsh-system-prompt";
// 两个约定小节名是**字符串 key**（上游按它匹配/覆盖某一节）：契约面**自己声明**，不转出上游——
// 值是我们自己的，运行期零依赖，前端也能直接用；漂移由下面的类型对齐守卫当场拦。
/** 约定小节：人格前缀（系统提示词里那一节的 key）。 */
export const PERSONA_PREFIX_SECTION = "deployment:persona-prefix";
/** 约定小节：人格后缀（系统提示词里那一节的 key）。 */
export const PERSONA_SUFFIX_SECTION = "deployment:persona-suffix";
/** 前缀小节名的类型（`typeof PERSONA_PREFIX_SECTION`）。 */
export type PersonaPrefixSection = typeof PERSONA_PREFIX_SECTION;
/** 后缀小节名的类型（`typeof PERSONA_SUFFIX_SECTION`）。 */
export type PersonaSuffixSection = typeof PERSONA_SUFFIX_SECTION;

/** 严格相等（`Equal<A, B>` 为 `true` 当且仅当两边类型完全一致）。 */
type Equal<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2
  ? true
  : false;

// 类型对齐守卫：上游改了字面量（或改名）就在编译期红。用 `typeof import(…)` 取上游那个 const 的类型——
// 这是**纯类型**写法，不建运行期绑定（`import type` 取不到 const 的 `typeof`）。
type _PersonaPrefixAligned = AssertTrue<
  Equal<typeof PERSONA_PREFIX_SECTION, typeof import("@deepseek-ai/dsh-system-prompt")["PERSONA_PREFIX_SECTION"]>
>;
type _PersonaSuffixAligned = AssertTrue<
  Equal<typeof PERSONA_SUFFIX_SECTION, typeof import("@deepseek-ai/dsh-system-prompt")["PERSONA_SUFFIX_SECTION"]>
>;

@Injectable({ name: "systemPrompt" })
export abstract class SystemPrompt {
  abstract readonly section: SystemPromptService["section"];

  abstract readonly getSectionOrder: SystemPromptService["getSectionOrder"];

  abstract readonly getContextOrder: SystemPromptService["getContextOrder"];

  abstract readonly context: SystemPromptService["context"];

  abstract readonly suppressRuntimeContext: SystemPromptService["suppressRuntimeContext"];

  abstract readonly tools: SystemPromptService["tools"];

  abstract readonly variable: SystemPromptService["variable"];

  abstract readonly refreshContext: SystemPromptService["refreshContext"];

  abstract readonly assemble: SystemPromptService["assemble"];
}

/**
 * 覆盖守卫（严格）：上游 `SystemPromptService` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720（"Did you mean to extend … and inherit its members as a subclass?"）。签名守卫在这里等价：
 * 漏成员或签名对不上，编译期都会报出成员名（诊断的第二行）。
 */
export type SystemPromptCovered = AssertTrue<
  AssertCoveredStrict<SystemPromptService, SystemPrompt>
>;
