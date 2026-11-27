// 图标按钮：坐进对话动作行的那一个（几何与色阶照上游 ui-chat 的 `.action`，见同名 `.module.css`）。
// `label` 是它唯一的无障碍名；图标尺寸由样式给定，调用方不传。它只有一个用途，所以没有档位。

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { classes } from "./classes.ts";
import css from "./IconButton.module.css";

export interface IconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> {
  // 无障碍名（图标没有文字，这个名字是它唯一的标识）。
  label: string;
  // 图标。
  children: ReactNode;
}

// 转出 ref 是必须的：`Tooltip` 靠 cloneElement 挂 ref 找锚点，函数组件吞掉它的话气泡永远不出现。
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, children, type = "button", className, ...rest },
  ref,
): ReactNode {
  return (
    <button
      ref={ref}
      type={type}
      data-role="icon-button"
      aria-label={label}
      className={classes(css.iconButton, className)}
      {...rest}
    >
      {children}
    </button>
  );
});
