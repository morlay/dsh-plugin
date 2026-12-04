// skill 域的包根：契约 + root 行（注册表 / 文件系统来源）+ 装配模块。
// **server 实现不走这里**：`@morlay/dsh-skill/server`（适配行、端点行、server 模块）。
export * from "./contract/index.ts";
export * from "./endpoint/skills.endpoint.ts";
export * from "./skill.service.ts";
export * from "./filesystem.service.ts";
export * from "./skill-registry.service.ts";
// 会话技能目录（root 面的实现）：`server/` 的端点行与注册表行都要它，包根是它们的门面。
export * from "./skill-catalog.service.ts";
