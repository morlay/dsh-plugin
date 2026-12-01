// 资源模型契约：令牌按服务语义命名（上游注册名 `resources`）。
//
// 成员从上游 `Resources` 接口推导（`register`/`pin`/`source`/…），实现由 `ResourcesDefault` 组合
// `ResourceRegistry` 提供。
import type { Resources as UpstreamResources } from "@deepseek-ai/dsh-client-resources/client";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

@Injectable({ name: "resources" })
export abstract class Resources {
  abstract register(provider: Parameters<UpstreamResources["register"]>[0]): () => void;

  abstract pin(
    address: Parameters<UpstreamResources["pin"]>[0],
    signal: Parameters<UpstreamResources["pin"]>[1],
  ): void;

  abstract source(
    address: Parameters<UpstreamResources["source"]>[0],
  ): ReturnType<UpstreamResources["source"]>;
}

/** 方向①（上游有、我们缺）：缺的成员在这里报出来。 */
export type ResourcesCovered = AssertTrue<AssertCoveredStrict<UpstreamResources, Resources>>;

/** 方向②（我们多、上游没有）：多出来的成员在这里报出来。 */
export type ResourcesNoExtra = AssertTrue<AssertCoveredStrict<Resources, UpstreamResources>>;
