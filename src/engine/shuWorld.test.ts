import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockDbRows = new Map<string, any>();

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

import { createInitialGameState } from './gameStateFactory.js';
import { createActionContext } from './actionContext.js';
import { dispatchAction } from './actionDispatcher.js';
import { extractOperationId } from './idempotency.js';
import { loadOrCreateGameState, saveGameState } from '../lib/gameStateStore.js';
import {
  getShuWorldConfig,
  resetShuWorldConfigForTest,
  saveShuWorldConfig,
  validateShuWorldConfig,
} from '../lib/shuWorldData.js';

describe('Shu World MVP (4 locations, travel, talismans, mounts, blacksmith, wilderness, idempotency)', () => {
  const BASE_NOW = 1_760_000_000_000;

  beforeEach(() => {
    mockDbRows.clear();
    resetShuWorldConfigForTest();
  });

  function makeCtx(now = BASE_NOW) {
    const state = createInitialGameState({ now, playerId: 'test_player_shu' });
    state.player.status = 'ACTIVE';
    state.player.displayName = '蜀中少侠';
    return createActionContext({ playerId: 'test_player_shu', now, state });
  }

  it('loads 4 MVP locations and allows remote location detail viewing', async () => {
    const ctx = makeCtx();
    const mapRes = await dispatchAction(ctx, { action: 'WORLD_GET_MAP', payload: {} });
    expect(mapRes.ok).toBe(true);
    if (!mapRes.ok) return;

    const data = mapRes.data as any;
    expect(data.locations.map((l: any) => l.locationId)).toEqual([
      'chengdu_fu',
      'longquan_yi',
      'yuantong_town',
      'qingcheng_back_mountain',
    ]);
    expect(data.snapshots.worldState.currentLocationId).toBe('chengdu_fu');
    expect(data.snapshots.resources.travelTalismans).toBe(10);

    // 远程查看青城后山敌情（人物仍在成都府）
    const detailRes = await dispatchAction(ctx, {
      action: 'WORLD_GET_LOCATION_DETAIL',
      payload: { locationId: 'qingcheng_back_mountain' },
    });
    expect(detailRes.ok).toBe(true);
    if (!detailRes.ok) return;
    const detailData = detailRes.data as any;
    expect(detailData.location.isPlayerHere).toBe(false);
    expect(detailData.location.serviceAvailability[0]).toEqual({
      service: 'wilderness',
      available: false,
      unavailableReason: 'NOT_AT_LOCATION',
    });
    expect(detailData.wildernessTargets.length).toBe(4);
  });

  it('enforces single-hop travel, locks duration on depart, and settles offline arrival', async () => {
    const ctx = makeCtx(BASE_NOW);

    // 不能从成都府直接跳到青城后山（非相邻）
    const badHop = await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'qingcheng_back_mountain', operationId: 'op_bad_hop' },
    });
    expect(badHop.ok).toBe(false);
    if (!badHop.ok) {
      expect(badHop.errorCode).toBe('ROUTE_NOT_CONNECTED');
    }

    // 出发前往龙泉驿（相邻，基础耗时 60 秒）
    const startRes = await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'longquan_yi', operationId: 'op_travel_lq_1' },
    });
    expect(startRes.ok).toBe(true);
    if (!startRes.ok) return;
    expect((startRes.data as any).arrivedImmediately).toBe(false);
    expect((startRes.data as any).durationSec).toBe(60);

    // 赶路中不能使用客栈或市集
    const drinkWhileTraveling = await dispatchAction(ctx, { action: 'TAVERN_DRINK', payload: {} });
    expect(drinkWhileTraveling.ok).toBe(false);
    if (!drinkWhileTraveling.ok) {
      expect(drinkWhileTraveling.errorCode).toBe('TRAVEL_IN_PROGRESS');
    }

    // 途中后台改了道路耗时，不应改变已出发旅程的 arriveAt
    const lockedArriveAt = ctx.state.world.travel!.arriveAt;
    const modified = structuredClone(getShuWorldConfig());
    modified.locations[0].connectedRoutes[0].baseTravelSec = 600;
    await saveShuWorldConfig(modified, { persistToDb: false });
    expect(ctx.state.world.travel!.arriveAt).toBe(lockedArriveAt);

    // 离线 61 秒后请求地图，自动结算自然抵达
    const laterCtx = createActionContext({
      playerId: 'test_player_shu',
      now: BASE_NOW + 61_000,
      state: ctx.state,
    });
    const arrivedMap = await dispatchAction(laterCtx, { action: 'WORLD_GET_MAP', payload: {} });
    expect(arrivedMap.ok).toBe(true);
    if (!arrivedMap.ok) return;
    expect((arrivedMap.data as any).snapshots.worldState.currentLocationId).toBe('longquan_yi');
    expect((arrivedMap.data as any).snapshots.worldState.travel).toBeNull();
  });

  it('WORLD_TRAVEL_INSTANT_ARRIVE does not charge talisman if already arrived naturally, and supports idempotent retry', async () => {
    const ctx = makeCtx(BASE_NOW);

    await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'longquan_yi', operationId: 'op_t1' },
    });

    // 30 秒后使用神行符瞬达（并测试同一 operationId 重试不重复扣符）
    const midCtx = createActionContext({ playerId: 'test_player_shu', now: BASE_NOW + 30_000, state: ctx.state });
    const firstInstant = await dispatchAction(midCtx, {
      action: 'WORLD_TRAVEL_INSTANT_ARRIVE',
      payload: { operationId: 'op_instant_1' },
    });
    expect(firstInstant.ok).toBe(true);
    if (!firstInstant.ok) return;
    expect((firstInstant.data as any).talismanConsumed).toBe(true);
    expect((firstInstant.data as any).snapshots.resources.travelTalismans).toBe(9);

    // 重试同一 operationId：应直接返回缓存结果，绝不再次扣符
    const retryInstant = await dispatchAction(midCtx, {
      action: 'WORLD_TRAVEL_INSTANT_ARRIVE',
      payload: { operationId: 'op_instant_1' },
    });
    expect(retryInstant.ok).toBe(true);
    if (!retryInstant.ok) return;
    expect((retryInstant.data as any).snapshots.resources.travelTalismans).toBe(9);
    expect(ctx.state.resources.travelTalismans).toBe(9);

    // 再出发回成都，等到 65 秒后点瞬达 -> 已自然抵达，不扣符！
    await dispatchAction(midCtx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'chengdu_fu', operationId: 'op_back_cd' },
    });
    const afterArriveCtx = createActionContext({ playerId: 'test_player_shu', now: BASE_NOW + 100_000, state: ctx.state });
    const naturalRes = await dispatchAction(afterArriveCtx, {
      action: 'WORLD_TRAVEL_INSTANT_ARRIVE',
      payload: { operationId: 'op_instant_natural' },
    });
    expect(naturalRes.ok).toBe(true);
    if (!naturalRes.ok) return;
    expect((naturalRes.data as any).talismanConsumed).toBe(false);
    expect((naturalRes.data as any).reason).toBe('ALREADY_ARRIVED_NATURALLY');
    expect(ctx.state.resources.travelTalismans).toBe(9);
  });

  it('allows buying mount at longquan_yi with idempotency and speeds up travel', async () => {
    const ctx = makeCtx(BASE_NOW);

    // 在成都府不能买马
    const failBuy = await dispatchAction(ctx, {
      action: 'WORLD_MOUNT_BUY',
      payload: { mountId: 'mount_longquan_steed', operationId: 'op_buy_fail' },
    });
    expect(failBuy.ok).toBe(false);
    if (!failBuy.ok) {
      expect(failBuy.errorCode).toBe('LOCATION_SERVICE_UNAVAILABLE');
    }

    // 用神行符直达龙泉驿
    await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'longquan_yi', useTalisman: true, operationId: 'op_tp_lq' },
    });

    const copperBefore = ctx.state.resources.copper;
    const buy1 = await dispatchAction(ctx, {
      action: 'WORLD_MOUNT_BUY',
      payload: { mountId: 'mount_longquan_steed', operationId: 'op_buy_steed_1' },
    });
    expect(buy1.ok).toBe(true);
    expect(ctx.state.resources.copper).toBe(copperBefore - 1200);
    expect(ctx.state.mount.mountId).toBe('mount_longquan_steed');

    // 幂等重试：不重复扣铜钱
    const buyRetry = await dispatchAction(ctx, {
      action: 'WORLD_MOUNT_BUY',
      payload: { mountId: 'mount_longquan_steed', operationId: 'op_buy_steed_1' },
    });
    expect(buyRetry.ok).toBe(true);
    expect(ctx.state.resources.copper).toBe(copperBefore - 1200);

    // 骑上龙泉骏马(5000bp)返回成都府：60秒缩短为30秒
    const returnTravel = await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'chengdu_fu', operationId: 'op_return_fast' },
    });
    expect(returnTravel.ok).toBe(true);
    if (!returnTravel.ok) return;
    expect((returnTravel.data as any).durationSec).toBe(30);
  });

  it('runs unified timelineEvents for wilderness beast combat and passive resource gathering, then sells materials at yuantong_town', async () => {
    const ctx = makeCtx(BASE_NOW);
    // 玩家穿戴初始武器并提升属性以保证击破
    ctx.state.equipment.equipped.weapon = ctx.state.inventory.items[0];
    ctx.state.attributes.strength = 30;
    ctx.state.attributes.constitution = 30;

    // 成都 -> 元通 -> 青城后山
    await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'yuantong_town', useTalisman: true, operationId: 'op_tp_yt' },
    });

    // 在元通古镇买一把破甲骨朵锤并装备
    const bsBuy = await dispatchAction(ctx, {
      action: 'WORLD_BLACKSMITH_BUY',
      payload: { offerId: 'yt_chui_guduo', operationId: 'op_bs_buy_hammer' },
    });
    expect(bsBuy.ok).toBe(true);
    if (!bsBuy.ok) return;
    ctx.state.equipment.equipped.weapon = (bsBuy.data as any).purchasedItem;

    // 前往青城后山
    await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'qingcheng_back_mountain', useTalisman: true, operationId: 'op_tp_qc' },
    });

    // 1. 采集挑战：青城古木（被动目标，0 攻，无敌方行动，使用完整 timelineEvents）
    const gatherRes = await dispatchAction(ctx, {
      action: 'WORLD_WILDERNESS_ENGAGE',
      payload: { targetId: 'qingcheng_tree', operationId: 'op_gather_tree_1' },
    });
    expect(gatherRes.ok).toBe(true);
    if (!gatherRes.ok) return;
    const gData = gatherRes.data as any;
    expect(gData.battleContext).toBe('WILDERNESS_GATHERING');
    expect(gData.returnLocationId).toBe('qingcheng_back_mountain');
    expect(gData.battleResult.timelineSchemaVersion).toBe(1);
    expect(gData.battleResult.initialState).toBeDefined();
    expect(Array.isArray(gData.battleResult.timelineEvents)).toBe(true);
    // 被动目标绝不发起攻击，绝不触发闪避/格挡/反击
    const enemyAttackEvents = gData.battleResult.timelineEvents.filter(
      (e: any) => e.actor === 'enemy' && e.eventType === 'ATTACK_START',
    );
    expect(enemyAttackEvents.length).toBe(0);
    const enemyDodgeOrBlock = gData.battleResult.timelineEvents.filter((e: any) =>
      (e.reasons || []).some((r: any) => r.code === 'DEF_DODGE' || r.code === 'DEF_BASE_BLOCK' || r.code === 'DEF_SHIELD_BLOCK'),
    );
    expect(enemyDodgeOrBlock.length).toBe(0);
    expect(gData.playerActionsUsed).toBeLessThanOrEqual(gData.maxPlayerActions);
    expect(['GATHER_SUCCESS', 'GATHER_TIMEOUT']).toContain(gData.outcome);

    // 幂等重试：不再扣体力也不再重复给材料
    const staminaAfter1 = ctx.state.tavern.thirstSecRemaining;
    const woodAfter1 = ctx.state.inventory.materials.qingcheng_wood ?? 0;
    const gatherRetry = await dispatchAction(ctx, {
      action: 'WORLD_WILDERNESS_ENGAGE',
      payload: { targetId: 'qingcheng_tree', operationId: 'op_gather_tree_1' },
    });
    expect(gatherRetry.ok).toBe(true);
    expect(ctx.state.tavern.thirstSecRemaining).toBe(staminaAfter1);
    expect(ctx.state.inventory.materials.qingcheng_wood ?? 0).toBe(woodAfter1);

    // 2. 野外战斗：青城野猴
    const beastRes = await dispatchAction(ctx, {
      action: 'WORLD_WILDERNESS_ENGAGE',
      payload: { targetId: 'qingcheng_monkey', operationId: 'op_fight_monkey_1' },
    });
    expect(beastRes.ok).toBe(true);
    if (!beastRes.ok) return;
    expect((beastRes.data as any).battleContext).toBe('WILDERNESS_COMBAT');
    expect((beastRes.data as any).battleResult.timelineSchemaVersion).toBe(1);
    expect(['VICTORY', 'DEFEAT']).toContain((beastRes.data as any).outcome);

    // 3. 回元通古镇卖掉采集到的材料
    ctx.state.inventory.materials.qingcheng_wood = 3;
    await dispatchAction(ctx, {
      action: 'WORLD_TRAVEL_START',
      payload: { targetLocationId: 'yuantong_town', useTalisman: true, operationId: 'op_back_yt' },
    });
    const copperBeforeSell = ctx.state.resources.copper;
    const sellRes = await dispatchAction(ctx, {
      action: 'WORLD_BLACKSMITH_SELL_MATERIAL',
      payload: { materialId: 'qingcheng_wood', quantity: 2, operationId: 'op_sell_wood_1' },
    });
    expect(sellRes.ok).toBe(true);
    if (!sellRes.ok) return;
    expect((sellRes.data as any).totalCopperEarned).toBe(70);
    expect(ctx.state.resources.copper).toBe(copperBeforeSell + 70);
    expect(ctx.state.inventory.materials.qingcheng_wood).toBe(1);
  });

  it('returns explicit GATHER_TIMEOUT when passive resource is not broken within maxPlayerActions', async () => {
    const ctx = makeCtx(BASE_NOW);
    // 配一个超高血量矿脉测试必定超时
    const cfg = structuredClone(getShuWorldConfig());
    const ore = cfg.wildernessTargets.find((t) => t.targetId === 'qingcheng_ore')!;
    ore.hp = 99999;
    ore.maxPlayerActions = 5;
    await saveShuWorldConfig(cfg, { persistToDb: false });

    ctx.state.world.currentLocationId = 'qingcheng_back_mountain';
    const res = await dispatchAction(ctx, {
      action: 'WORLD_WILDERNESS_ENGAGE',
      payload: { targetId: 'qingcheng_ore', operationId: 'op_timeout_test' },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const data = res.data as any;
    expect(data.outcome).toBe('GATHER_TIMEOUT');
    expect(data.endReason).toBe('TIMEOUT');
    expect(data.playerActionsUsed).toBe(5);
    expect(data.maxPlayerActions).toBe(5);
    expect(data.rewards.materials.length).toBe(0);
  });

  it('validates hot config atomically and rejects deleting existing locations or broken references', () => {
    const current = getShuWorldConfig();

    // 禁止删除已有地点
    const deletedLoc = structuredClone(current);
    deletedLoc.locations = deletedLoc.locations.filter((l) => l.locationId !== 'longquan_yi');
    const delCheck = validateShuWorldConfig(deletedLoc, current);
    expect(delCheck.ok).toBe(false);

    // 禁止道路指向不存在的地点
    const badRoute = structuredClone(current);
    badRoute.locations[0].connectedRoutes.push({ targetId: 'non_existent_place', baseTravelSec: 30 });
    const routeCheck = validateShuWorldConfig(badRoute, current);
    expect(routeCheck.ok).toBe(false);

    // 允许停用非出生点
    const disableLoc = structuredClone(current);
    disableLoc.locations.find((l) => l.locationId === 'longquan_yi')!.enabled = false;
    const disableCheck = validateShuWorldConfig(disableLoc, current);
    expect(disableCheck.ok).toBe(true);
  });

  it('persists world travel state across saveGameState and loadOrCreateGameState, and keeps idempotent retry stateRevision consistent', async () => {
    const playerId = 'persist_player_1';
    const initialLoad = await loadOrCreateGameState(playerId, BASE_NOW);
    initialLoad.state.player.status = 'ACTIVE';
    await saveGameState(playerId, initialLoad.state, BASE_NOW);

    // 1. 瞬达元通古镇并落库（带 operationId）
    const loaded1 = await loadOrCreateGameState(playerId, BASE_NOW + 1000);
    const ctx1 = createActionContext({ playerId, now: BASE_NOW + 1000, state: loaded1.state });
    const payload1 = { targetLocationId: 'yuantong_town', useTalisman: true, operationId: 'op_persist_yt' };
    const firstResp = await dispatchAction(ctx1, { action: 'WORLD_TRAVEL_START', payload: payload1 });
    expect(firstResp.ok).toBe(true);
    await saveGameState(playerId, ctx1.state, BASE_NOW + 1000, extractOperationId(payload1));
    firstResp.stateRevision = ctx1.state.meta.stateRevision;
    const committedRev = firstResp.stateRevision;
    expect(committedRev).toBeGreaterThan(1);

    // 2. 重新从数据库加载，验证 currentLocationId 与 visitedLocationIds 完整保留
    const reloadedAfterTp = await loadOrCreateGameState(playerId, BASE_NOW + 2000);
    expect(reloadedAfterTp.resetInvalid).toBe(false);
    expect(reloadedAfterTp.state.world.currentLocationId).toBe('yuantong_town');
    expect(reloadedAfterTp.state.world.visitedLocationIds).toContain('yuantong_town');

    // 3. 用相同 operationId 重试，验证返回的 stateRevision 与首次提交完全一致（不倒退）
    const ctxRetry = createActionContext({ playerId, now: BASE_NOW + 2000, state: reloadedAfterTp.state });
    const retryResp = await dispatchAction(ctxRetry, { action: 'WORLD_TRAVEL_START', payload: payload1 });
    expect(retryResp.ok).toBe(true);
    expect(retryResp.stateRevision).toBe(committedRev);
    expect(ctxRetry.state.resources.travelTalismans).toBe(9);

    // 4. 开始赶路前往青城后山并落库，再重新加载验证 travel 字段完整保留
    const payloadTravel = { targetLocationId: 'qingcheng_back_mountain', operationId: 'op_persist_qc' };
    const travelResp = await dispatchAction(ctxRetry, { action: 'WORLD_TRAVEL_START', payload: payloadTravel });
    expect(travelResp.ok).toBe(true);
    await saveGameState(playerId, ctxRetry.state, BASE_NOW + 2000, extractOperationId(payloadTravel));

    const reloadedInTransit = await loadOrCreateGameState(playerId, BASE_NOW + 3000);
    expect(reloadedInTransit.state.world.travel).not.toBeNull();
    expect(reloadedInTransit.state.world.travel!.fromLocationId).toBe('yuantong_town');
    expect(reloadedInTransit.state.world.travel!.toLocationId).toBe('qingcheng_back_mountain');
  });

  it('returns Unity-friendly materials array and full inventoryItems snapshot in snapshots', async () => {
    const ctx = makeCtx(BASE_NOW);
    ctx.state.world.currentLocationId = 'yuantong_town';
    ctx.state.inventory.materials = { qingcheng_ore: 2, qingcheng_wood: 5 };

    const buyRes = await dispatchAction(ctx, {
      action: 'WORLD_BLACKSMITH_BUY',
      payload: { offerId: 'yt_chui_guduo', operationId: 'op_snap_check' },
    });
    expect(buyRes.ok).toBe(true);
    if (!buyRes.ok) return;

    const data = buyRes.data as any;
    expect(Array.isArray(data.snapshots.materials)).toBe(true);
    expect(data.snapshots.materials).toEqual([
      { materialId: 'qingcheng_ore', quantity: 2 },
      { materialId: 'qingcheng_wood', quantity: 5 },
    ]);
    expect(Array.isArray(data.snapshots.inventoryItems)).toBe(true);
    expect(data.snapshots.inventoryItems.length).toBe(data.snapshots.inventoryCount);
    expect(data.snapshots.inventoryItems.some((i: any) => i.id === data.purchasedItem.id)).toBe(true);
  });
});
