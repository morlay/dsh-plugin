import { provide } from "@morlay/zephyr";
import { CredentialsDefault } from "@morlay/dsh-auth";
import { DeepSeekAuthDefault } from "@morlay/dsh-auth";
import { CredentialsEndpointDefault } from "./credentials.endpoint.ts";

// 认证域的装配面：只有「凭据后端」这一行。
// `AuthorizationDefault` 不在这一批里——它的消费方（上游账号/授权那条路）本应用没装。
export const provideAuth = provide([
  CredentialsDefault,
  CredentialsEndpointDefault,
  DeepSeekAuthDefault,
]);