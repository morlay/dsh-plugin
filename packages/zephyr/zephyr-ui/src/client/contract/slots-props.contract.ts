// 槽位 props 的**派生类型**（上游 `@deepseek-ai/dsh-client-ui-slots`）：业务组件按它们写 props。
//
// 框架侧只转出、不重写：这五个 share 由渲染器派生，业务代码不该自己再声明一份。
// 承载者是 `@morlay/zephyr-app`（渲染器与 slot 机制在它那儿），这里从它的契约出口取。
export type { InjectFace, PropsRenderFactories, Translate } from "@morlay/zephyr-app/contract";
