// 整包宿主半的**清单**与两个入口（薄封装）：装配在 `base.ts` 的 `mountRows`，清单只在这里写一份。
//
// 三处 spec 原来各抄一份同样的清单（整包整装 / 同一根重开实例 / 端点 wire），这里一个 home：
// 会话存储 → 投影面 → wire 路由表 → 本包的行（不含 storage 接管：这些用例不装 hub）。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { without } from "@morlay/zephyr";
import { SessionStore } from "@morlay/dsh-session";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import { StorageTakeoverDefault } from "@morlay/session-rdb";
import { provideBetterSession } from "@morlay/session-rdb/server";
import { mountRows, type MountedRows, type RowEntry } from "./base.ts";

// 导出给「要在整包清单上再加几行」的 spec（`workspace-copy-branching`）：清单仍只有这一处 home。
export const rows = [
  ...provideSession(),
  ...provideSessionProjection(),
  RemoteHandlersDefault,
  // `without` 只是清单变换（剔掉 storage 接管那一行），装配照旧只有 `mountRows` 一处。
  ...provideBetterSession(without(StorageTakeoverDefault)),
  // 端点行的执行面由装载入口按它的 `@RemoteGroup` 声明注册（`sessionAdmin/*` 就这么可调）。
  ...provideRemoteGroups(),
] as readonly RowEntry[];

/** 一份整包装配（自己开的临时根，`dispose` 连根删掉）。 */
export interface Harness {
  /** 装配面（按令牌取服务、卸载）。 */
  readonly app: MountedRows;
  readonly root: string;
  readonly sessionStore: SessionStore;
  dispose(): Promise<void>;
}

/** 一份挂在给定数据根上的装配（根由调用方持有，`dispose` 不删它）。 */
export interface Instance {
  readonly app: MountedRows;
  readonly persistence: SessionPersistence;
  readonly sessions: SessionStore;
  dispose(): Promise<void>;
}

/**
 * 起一份整包装配（数据根是新的临时目录）。
 * @returns 装配面与从里面取出的会话存储。
 */
export async function startHarness(): Promise<Harness> {
  const app = await mountRows(rows);
  return {
    app,
    root: app.dataDir ?? "",
    sessionStore: app.get(SessionStore),
    dispose: () => app.dispose(),
  };
}

/**
 * 在一个数据根上起一份装配（同一根可以起多次：每次都是新的连接与新的进程内状态）。
 * @param root - 数据根（`AppEnv.dataDir`）；由调用方的 `makeRoot` 持有，装配不删它。
 * @returns 装配面。
 */
export async function startAt(root: string): Promise<Instance> {
  const app = await mountRows(rows, { dataDir: root });
  return {
    app,
    persistence: app.get(SessionPersistence),
    sessions: app.get(SessionStore),
    dispose: () => app.dispose(),
  };
}

/**
 * 开一个数据根（用例自己持有，`removeRoot` 删）。
 * @returns 临时目录路径。
 */
export async function makeRoot(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "better-session-root-"));
}

/**
 * 删掉一个数据根。
 * @param root - `makeRoot` 的产物。
 */
export async function removeRoot(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}
