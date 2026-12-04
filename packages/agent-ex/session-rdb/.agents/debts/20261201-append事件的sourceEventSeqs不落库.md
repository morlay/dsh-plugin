# 债：append 事件的 `sourceEventSeqs` 不落库

**状态**：已知且被接受。**owner**：`@morlay/session-rdb`（写路径 / 读视图）。

## 事实（决定这条债为什么存在）

1. **写侧剔掉了两个字段**：写路径把事件行拼成 `fData = JSON.stringify({ ...envelope, data })`，
   其中 `sourceEventSeqs` 与 `surfaceOp` 被拿掉——`surfaceOp` 转而落到 `t_session_events.f_surface_op` 桥接列。
2. **`sourceEventSeqs` 只在读视图里对 replace 事件重算**：`recomputeReplaceProvenance` 按 surface 规则
   为 replace 事件推导 `sourceEventSeqs`。
3. **append 事件的 `sourceEventSeqs` 于是不落库、也不重算**：读回来的 append 事件里这个字段永远是空。

## 后果

- `traceEvent` 的 `derivedEventSeqs`（“哪些更晚的事件引用了目标”）只能看到 **replace 类引用**；
  append 事件对目标的引用读不回来，轨迹面板会少一批边。
- 任何依赖 append `sourceEventSeqs` 的读面都会读空，且**不会有报错**——静默少数据。

## 销账条件

写侧把 append 事件的 `sourceEventSeqs` 落到可读位置（加列，或由桥接列 + surface 规则在读视图统一推导），
并有一条用例钉住“append 引用能被读回”。

## 判据（可执行）

```sh
# 写侧仍然把字段剔掉（字段列表里没有 sourceEventSeqs）
rg -n 'JSON.stringify' packages/agent-ex/session-rdb/src/data/store/log/rows.ts
# 只有 replace 分支重算来源
rg -n 'recomputeReplaceProvenance' packages/agent-ex/session-rdb/src
```

**销账判据**：出现一条读回 append `sourceEventSeqs` 的用例并通过 → 删本条。
