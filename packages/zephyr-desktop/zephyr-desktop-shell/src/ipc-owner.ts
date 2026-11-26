// 谁在发这条 invoke：`ipcMain.handle` 的事件是 `IpcMainInvokeEvent`，发起方在 **`event.sender`**
// （`WebContents`）上。
//
// **没有 `senderId`**：electron@45 的 `electron.d.ts` 里 `senderId` **一次都不出现**——不只是
// `IpcMainInvokeEvent`，`ipcMain.on` 那个 `IpcMainEvent` 也没有（它同样只有 `sender: WebContents`）。
// `IpcMainInvokeEvent` 的字段是 `frameId` / `processId` / `sender` / `senderFrame`。
//
// `senderId` 是更早版本留下的记忆：按它写注解照样编译（注解是我们自己写的），运行时那个字段永远
// `undefined`——准入判据恒假，而调用方通常不读返回值，于是整条路静默失效。读 d.ts 才看得见。

/** 事件面里壳要的那一格（`ElectronInvokeEvent` 的结构子集，测试可传假件）。 */
export interface InvokeEventLike {
  readonly sender?: { readonly id: number };
}

/**
 * 这条 invoke 的发起方 webContents id（没有就 `undefined`：无法确认来源）。
 * @param event - `ipcMain.handle` 的事件。
 * @returns 发起方的 `webContents.id`，或 `undefined`。
 */
export function senderIdOf(event: InvokeEventLike): number | undefined {
  return event.sender?.id;
}
