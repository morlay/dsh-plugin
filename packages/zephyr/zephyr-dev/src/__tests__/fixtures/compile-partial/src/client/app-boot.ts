// 只引用一个已知包（`@morlay/zephyr-app`）：清单非空但缺 REQUIRED 里的另外两个，
// `compile()` 必须在**构建前**就点名报错（不跑真打包）。
// 副作用导入写成「引用一个成员」：这份 fixture 要的是**依赖图里有这个包**（不是它的某个 API），
// `void` 掉的引用让「非空清单」这件事在代码里可见，也不用靠未赋值导入。
import * as zephyrAppClient from "@morlay/zephyr-app/client";

void zephyrAppClient;

export const boot = 1;
