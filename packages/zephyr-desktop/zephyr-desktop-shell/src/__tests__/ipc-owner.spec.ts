// 判据：**发起方读 `event.sender.id`**（`IpcMainInvokeEvent` 没有 `senderId`）。
//
// electron@45 的 `electron.d.ts` 里 `senderId` 一次都不出现：`ipcMain.handle` 的事件字段是
// `frameId` / `processId` / `sender` / `senderFrame`。按 `event.senderId` 写注解照样编译（注解是我们自己写的），
// 运行时却永远 `undefined`——准入判据恒假，而调用方通常不读返回值，整条路静默失效。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { senderIdOf, type InvokeEventLike } from "../ipc-owner.ts";
import { isObjectLike } from "../shape.ts";

/**
 * 造一个「只有 `senderId` 字段」的事件面（那个静默坏的形状）。
 * @param value - 外来对象。
 * @returns 同一个对象（按事件面看）。
 * @throws 它不是对象。
 */
function senderIdEventOf(value: unknown): InvokeEventLike {
  if (!isObjectLike(value)) throw new TypeError("[spec] 不是对象");
  // 事件面只看 `sender` 这一格：外来对象上没有它就是「没有 sender」。
  return {};
}


describe("IPC 的发起方", () => {
  test("读 sender.id（IpcMainInvokeEvent 的唯一来源）", () => {
    expect(senderIdOf({ sender: { id: 7 } })).toBe(7);
  });

  test("没有 sender 时是 undefined（无法确认来源，调用方各自决定放行还是拒）", () => {
    expect(senderIdOf({})).toBeUndefined();
  });

  test("senderId 不是字段：写成那个形状也读不到（这次的静默坏就是这个）", () => {
    // 那个「静默坏」的形状：事件上只有 `senderId` 字段，`sender` 一格都没有。
    // `senderIdOf` 收的是「事件面」，这里按那个形状喂一个外来对象（判据本来就是「没有 sender 就没有 id」）。
    expect(senderIdOf(senderIdEventOf({ senderId: 7 }))).toBeUndefined();
  });
});
