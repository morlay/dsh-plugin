// 判据：**发起方读 `event.sender.id`**（`IpcMainInvokeEvent` 没有 `senderId`）。
//
// electron@45 的 `electron.d.ts` 里 `senderId` 一次都不出现：`ipcMain.handle` 的事件字段是
// `frameId` / `processId` / `sender` / `senderFrame`。按 `event.senderId` 写注解照样编译（注解是我们自己写的），
// 运行时却永远 `undefined`——准入判据恒假，而调用方通常不读返回值，整条路静默失效。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { senderIdOf } from "../ipc-owner.ts";

describe("IPC 的发起方", () => {
  test("读 sender.id（IpcMainInvokeEvent 的唯一来源）", () => {
    expect(senderIdOf({ sender: { id: 7 } })).toBe(7);
  });

  test("没有 sender 时是 undefined（无法确认来源，调用方各自决定放行还是拒）", () => {
    expect(senderIdOf({})).toBeUndefined();
  });

  test("senderId 不是字段：写成那个形状也读不到（这次的静默坏就是这个）", () => {
    expect(senderIdOf({ senderId: 7 } as unknown as {})).toBeUndefined();
  });
});
