// 右栏的浏览器面板：**地址栏在页面里，网页容器在主进程里**。
//
// 分工（设计决定 1 / 3 / 8）：
// - 这里只画地址栏、按钮与一块**占位矩形**；真正的网页是壳主进程的 `WebContentsView`，盖在这块矩形上；
// - 导航只发意图（`navigate`），白名单在主进程；`state` 只有主进程推，这里不自己推导；
// - 矩形变化（挂载 / 缩放 / 右栏开合）就报给主进程，它照着摆；
// - 卸载（关 tab）与窗口关闭都 `close`：view 要销毁，不残留 webContents。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { inject, Injectable, type OnInit } from "@morlay/zephyr";
import { Slots } from "@morlay/zephyr-app/client";
import { browserPaneOf, panelBoundsOf, type PaneState } from "./panel-bridge.ts";
import { PANEL_ID } from "./panel-slots.ts";
import { isRecord, stringOf } from "./shape.ts";

const BAR_STYLE = {
  display: "flex",
  gap: "8px",
  alignItems: "center",
  padding: "8px 12px",
  boxSizing: "border-box",
} as const;

/** 面板正文（纯展示 + 桥的调用；测试直接渲染它）。 */
export function DesktopPanelBody(props: {
  readonly bridge?: ReturnType<typeof browserPaneOf>;
}): ReactNode {
  const { bridge } = props;
  const host = useRef<HTMLDivElement | null>(null);
  const [address, setAddress] = useState("");
  const [state, setState] = useState<PaneState | undefined>(undefined);
  const [reason, setReason] = useState<string | undefined>(undefined);

  // 状态只有一条来源：主进程推来的那一份；卸载时退订。
  useEffect(() => {
    // 显式回 `undefined`：这条 effect 的另一支回的是清理函数，返回值口径要一致。
    if (bridge === undefined) return undefined;
    const off = bridge.subscribe((change) => {
      if (change.id !== PANEL_ID) return;
      setState(change.state);
      if (change.state !== undefined) setAddress(change.state.url);
    });
    return () => {
      off();
    };
  }, [bridge]);

  // 开与关都跟着这一块走：挂上就开（view 由主进程建），卸下就关（销毁 webContents）。
  useEffect(() => {
    // 两个早退都显式回 `undefined`（另一支回清理函数）。
    if (bridge === undefined) return undefined;
    const bounds = panelBoundsOf(host.current);
    if (bounds === undefined) return undefined;
    void bridge.open({ id: PANEL_ID, bounds });
    return () => {
      void bridge.close(PANEL_ID);
    };
  }, [bridge]);

  // 矩形跟随：挂载、缩放、右栏开合都会改变它。
  useEffect(() => {
    // 显式回 `undefined`：这条 effect 的另一支回的是清理函数。
    if (bridge === undefined) return undefined;
    const push = (): void => {
      const bounds = panelBoundsOf(host.current);
      if (bounds !== undefined) void bridge.bounds(PANEL_ID, bounds);
    };
    push();
    const observer = new ResizeObserver(push);
    if (host.current !== null) observer.observe(host.current);
    window.addEventListener("resize", push);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", push);
    };
  }, [bridge]);

  const go = (): void => {
    if (bridge === undefined) return;
    void bridge.navigate(PANEL_ID, address).then((result) => {
      const rejected = isRecord(result) ? result : {};
      setReason(rejected.ok === false ? (stringOf(rejected, "reason") ?? "打不开这个地址") : undefined);
      return rejected;
    });
  };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <form
        style={BAR_STYLE}
        onSubmit={(event) => {
          event.preventDefault();
          go();
        }}
      >
        <input
          aria-label="地址"
          value={address}
          placeholder="https://"
          onChange={(event) => {
            setAddress(event.target.value);
          }}
          style={{ flex: 1 }}
        />
        <button type="submit">打开</button>
      </form>
      <div style={{ padding: "0 12px", minHeight: "20px" }}>
        <span style={{ opacity: 0.7 }}>
          {reason ?? (state?.loading === true ? "加载中…" : (state?.title ?? ""))}
        </span>
      </div>
      {/*
        原生 view 的**落点**：主进程按 `panelBoundsOf(host)` 的结果摆 `WebContentsView`，它就盖在这个
        盒子上（页面里看不到内容，看到的是原生 view）。

        这个盒子的矩形**就是**网页该占的区域，所以有两条约束：
        - 它是**裸盒**：不能加 padding / border。`getBoundingClientRect()` 是 border box，加了内边距
          就等于把网页区域放大，原生 view 会盖住上面的地址栏或溢出到面板外；
        - 它由 flex 撑满剩下的高度，**不自己算**任何尺寸。

        上游 `ui-sidebar-browser` 没有这两条：它的网页画在**自己的 DOM 里**，尺寸由 CSS 自动跟随；
        我们是主进程的原生 view，只能显式上报。**这是设计性差异，不是缺陷**——判据（
        `panel.spec.dom.tsx` 的「落点盒子是裸盒」）钉住了第一条。
      */}
      <div ref={host} data-role="browser-pane" style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}

/** 位置条目（位置名运行期才知道：只用到 `name` 与 `key`）。 */
interface RuntimeSlotEntry {
  readonly name: string;
  readonly key?: string;
}

/** 注册表的擦除面（上游 `register` 的实现签名：收运行时拼出来的条目与任意组件）。 */
interface RuntimeSlotRegistrar {
  register(entry: RuntimeSlotEntry, component: unknown): () => void;
}
/**
 * 右栏的浏览器面板（位置上的那一页）。
 *
 * **不声明 slot**：位置 `sidebar.right.pane.tab` 的声明权归 tab 机制，本包只贡献自己那个 key 的视图——
 * 声明两次会得到 `service "sidebar.right.pane.tab" has been registered`（真实现场：整页装配失败）。
 */
@Injectable()
export class DesktopPanelView implements OnInit {
  private readonly slots = inject(Slots);

  private off: (() => void) | undefined;

  onInit(): void {
    // 位置名只有运行时才知道：走上游 `register` 的**实现签名**（擦除面，`name` 是字符串）。
    // 与 `zephyr-app` 的 `registerAtRuntime` 同一写法：同一个对象按实现签名看一次，不做类型转换。
    const options: RuntimeSlotEntry = { name: "sidebar.right.pane.tab", key: PANEL_ID };
    const component = (): ReactNode => <DesktopPanelBody bridge={browserPaneOf()} />;
    this.off = this.registrar().register(options, component);
  }

  /**
   * 本链注册表的擦除面（`register` 的重载之外那条实现签名）。
   * @returns 擦除面。
   */
  private registrar(): RuntimeSlotRegistrar {
    return this.slots;
  }

  onDispose(): void {
    this.off?.();
  }
}
