// `permissionPresets` 组的**宿主侧实现**：转发到上游 `PermissionPresetService.catalog()`。
import type { PermissionCatalog } from "@deepseek-ai/dsh-permission-presets";
import { inject } from "@morlay/zephyr";
import { RemoteGroup } from "@morlay/zephyr-app/remote";
import { Permission } from "@morlay/dsh-permission/contract";
import {
  PermissionPresetsEndpoint,
  type PermissionPresetsSetRequest,
  type PermissionPresetsSetValue,
} from "@morlay/dsh-permission/endpoint";

/** `permissionPresets` 组的宿主实现。 */
@RemoteGroup()
export class PermissionPresetsEndpointDefault extends PermissionPresetsEndpoint {
  private readonly permission = inject(Permission);

  // 裸值：`RemoteResult` 由桥与客户端面各包一层，宿主再包就是双包。
  override async catalog(): Promise<PermissionCatalog> {
    return this.permission.catalog();
  }

  override async setPreset(
    request: PermissionPresetsSetRequest,
  ): Promise<PermissionPresetsSetValue> {
    return this.permission.setPreset(request);
  }
}