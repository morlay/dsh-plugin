// **手写契约的转出口**（人维护，不在生成清单里）。
//
// 这里住的是**生成器产不出来的**契约：
//   - `directory-picker-backend.ts`：上游 `NativeDirectoryPicker`（`dsh-host-directory-picker-native`
//     包）的 backend 能力面。那个上游包**没有 Context 声明**（它挂在
//     `dsh-host-directory-picker` 的 `directoryPicker` 服务下面），所以生成器看不到它。
export * from "./directory-picker-backend.ts";
