// `ConfigForms` 两个实现的**同一套判据**：能答的答、答不了的必须抛（不许静默给空值）。
//
// 判据来自一次真实故障：占位实现返回空 section，主题静默不生效、没人报错。所以这里钉三件事：
// ① `developerTools` 是上游那个类的真实例、`enabled` 恒 `false`（与既有行为一致）；
// ② `describe()` / `whileServed()` 抛，且**报错文案说清为什么不能给空值**；
// ③ 两个实现同一套语义，替身不因为「在测试里」就放宽。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { ConfigFormsInMemory } from "../config-forms.fake.ts";
import { ConfigFormsDefault } from "../config-forms.service.ts";

/** 两个实现都要满足的那套判据。 */
const IMPLEMENTATIONS = [
  ["ConfigFormsDefault（生产占位）", new ConfigFormsDefault()],
  ["ConfigFormsInMemory（测试替身）", new ConfigFormsInMemory()],
] as const;

describe.each(IMPLEMENTATIONS)("%s", (_label, forms) => {
  test("developerTools.enabled 恒 false：Host 没给值就是关（上游语义）", () => {
    expect(forms.developerTools.enabled.getSnapshot()).toBe(false);
    const off = forms.developerTools.enabled.subscribe(() => {});
    expect(forms.developerTools.enabled.getSnapshot()).toBe(false);
    off();
  });

  test("developerTools.setEnabled 拒绝：它要对 Host 写，而这里没有设置面", async () => {
    await expect(forms.developerTools.setEnabled(true)).rejects.toThrow(/not saved/u);
  });

  test("describe() 抛，且说明「空镜像会让消费方把不知道当成没有」", () => {
    expect(() => forms.describe()).toThrow(/不知道/u);
  });

  test("whileServed() 抛：没有镜像可观察，不能返回一个「一次都不跑」的撤销函数", () => {
    expect(() => forms.whileServed([], () => () => {})).toThrow(/镜像|describe|Host/u);
  });
});
