import type { ActionSuccessResponse } from '../types/action.js';
import type { ActionContext } from './actionContext.js';
import { GameError } from './errors.js';

const MAX_IDEMPOTENCY_ENTRIES = 50;

export function extractOperationId(payload: Record<string, unknown>): string | null {
  if (typeof payload.operationId !== 'string') return null;
  const trimmed = payload.operationId.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

/**
 * 持久化请求幂等包装器：
 * - 与 playerLock 配合使用：playerLock 保证并发互斥，withIdempotency 保证先后重试不重复扣费/发奖。
 * - 幂等记录保存在 state.meta.idempotencyCache 中，随 GameState 与资产变更原子落库。
 */
export async function withIdempotency<T>(
  ctx: ActionContext,
  action: string,
  payload: Record<string, unknown>,
  fn: () => Promise<ActionSuccessResponse<T>> | ActionSuccessResponse<T>,
): Promise<ActionSuccessResponse<T>> {
  const opId = extractOperationId(payload);
  if (!opId) {
    return await fn();
  }

  const cache = ctx.state.meta.idempotencyCache ?? {};
  const existing = cache[opId];
  if (existing) {
    if (existing.action !== action) {
      throw new GameError(
        'OPERATION_ID_CONFLICT',
        `operationId "${opId}" was already used for action ${existing.action}, cannot reuse for ${action}.`,
      );
    }
    ctx.idempotentReplay = true;
    return structuredClone(existing.response) as ActionSuccessResponse<T>;
  }

  const response = await fn();

  ctx.state.meta.idempotencyCache ??= {};
  ctx.state.meta.idempotencyCache[opId] = {
    action,
    createdAt: ctx.now,
    response: structuredClone(response),
  };

  // 裁剪超出上限的旧记录（按 createdAt 保留最新 50 条）
  const keys = Object.keys(ctx.state.meta.idempotencyCache);
  if (keys.length > MAX_IDEMPOTENCY_ENTRIES) {
    keys.sort((a, b) => (ctx.state.meta.idempotencyCache![a]?.createdAt ?? 0) - (ctx.state.meta.idempotencyCache![b]?.createdAt ?? 0));
    const toDelete = keys.length - MAX_IDEMPOTENCY_ENTRIES;
    for (let i = 0; i < toDelete; i++) {
      delete ctx.state.meta.idempotencyCache[keys[i]];
    }
  }

  ctx.markDirty();
  return response;
}
