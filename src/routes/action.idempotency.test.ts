import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mockDbRows = new Map<string, any>();
let mockNow = new Date('2026-11-27T02:00:00.000Z').getTime(); // 2026-11-27 10:00 Asia/Shanghai

vi.mock('../lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: (_col: string, val: string) => ({
          single: async () => {
            const key = `${table}:${val}`;
            if (!mockDbRows.has(key)) {
              return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
            }
            return { data: structuredClone(mockDbRows.get(key)), error: null };
          },
        }),
      }),
      upsert: async (row: any) => {
        const key = `${table}:${row.player_id ?? row.id}`;
        mockDbRows.set(key, structuredClone(row));
        return { error: null };
      },
    }),
  },
}));

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { id: 'route_test_player' };
    next();
  },
  requireAdmin: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../lib/time.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/time.js')>();
  return {
    ...actual,
    getNow: () => mockNow,
  };
});

import actionRouter from './action.js';
import { resetShuWorldConfigForTest } from '../lib/shuWorldData.js';

async function postAction(baseUrl: string, action: string, payload: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload }),
  });
  return res.json() as Promise<any>;
}

describe('POST /api/action route-level idempotency across daily reset', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    mockDbRows.clear();
    resetShuWorldConfigForTest();
    mockNow = new Date('2026-11-27T02:00:00.000Z').getTime(); // Day 1: 2026-11-27 10:00 CST

    const app = express();
    app.use(express.json());
    app.use('/api/action', actionRouter);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    return async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
  });

  it('does NOT rewrite cached response stateRevision when stale operationId is retried after cross-day daily reset', async () => {
    // 1. Day 1: 操作 A（瞬达元通古镇）
    const respA = await postAction(baseUrl, 'WORLD_TRAVEL_START', {
      targetLocationId: 'yuantong_town',
      useTalisman: true,
      operationId: 'op_day1_A',
    });
    expect(respA.ok).toBe(true);
    const revA = respA.stateRevision;
    expect(revA).toBe(1);
    expect(respA.data.snapshots.worldState.currentLocationId).toBe('yuantong_town');

    // 2. Day 1: 操作 B（元通铁匠铺买骨朵锤），推进 stateRevision -> 2
    mockNow += 60_000;
    const respB = await postAction(baseUrl, 'WORLD_BLACKSMITH_BUY', {
      offerId: 'yt_chui_guduo',
      operationId: 'op_day1_B',
    });
    expect(respB.ok).toBe(true);
    const revB = respB.stateRevision;
    expect(revB).toBe(2);
    const copperAfterB = respB.data.snapshots.resources.copper;
    const invCountAfterB = respB.data.snapshots.inventoryCount;

    // 3. Day 2（次日 +24 小时）：重放旧操作 A（op_day1_A）
    //    路由会先执行 applyDailyResetIfNeeded 令 ctx.dirty = true 并落库（DB stateRevision -> 3）
    mockNow += 24 * 60 * 60 * 1000;
    const retryA = await postAction(baseUrl, 'WORLD_TRAVEL_START', {
      targetLocationId: 'yuantong_town',
      useTalisman: true,
      operationId: 'op_day1_A',
    });
    expect(retryA.ok).toBe(true);

    // 核心断言 1：重试旧操作 A 返回的 stateRevision 必须仍为 revA (1)，绝不能被改写成最新版本号 (3)
    expect(retryA.stateRevision).toBe(revA);
    expect(retryA.stateRevision).toBeLessThan(revB);

    // 核心断言 2：数据库中持久化存储的 op_day1_A 缓存版本也必须保持为 revA (1)，且每日重置已正常落库到版本 3
    const savedRow = mockDbRows.get('player_saves:route_test_player');
    expect(savedRow).toBeDefined();
    expect(savedRow.game_state.meta.stateRevision).toBe(3);
    expect(savedRow.game_state.meta.lastDailyResetDate).toBe('2026-11-28');
    expect(savedRow.game_state.meta.idempotencyCache.op_day1_A.response.stateRevision).toBe(revA);

    // 核心断言 3：玩家资产、背包、神行符未被回滚或重复扣除
    expect(savedRow.game_state.resources.copper).toBe(copperAfterB);
    expect(savedRow.game_state.inventory.items.length).toBe(invCountAfterB);
    expect(savedRow.game_state.resources.travelTalismans).toBe(9);
  });
});
