// 唯一 API 客户端：按 contracts/api.md 对接后端，组件不许直连 fetch。
// 骨架阶段仅提供健康检查，模型实现时按契约扩展。

export interface HealthResponse {
  status: string;
}

export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch('/health');
  if (!res.ok) throw new Error(`health failed: ${res.status}`);
  return (await res.json()) as HealthResponse;
}
