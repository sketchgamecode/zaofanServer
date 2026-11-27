import type { ActionSuccessResponse } from '../types/action.js';
import type {
  BattleContext,
  BattleResultV2,
  CombatantSnapshot,
  EquipmentItem,
  GameState,
  PlayerWorldState,
} from '../types/gameState.js';
import type { ActionContext } from './actionContext.js';
import { GameError } from './errors.js';
import { withIdempotency } from './idempotency.js';
import { buildPlayerCombatSnapshot } from './characterCombat.js';
import { simulateBattleV2 } from './combatSimulator.js';
import { grantExp, grantResource, spendResource } from './resourceService.js';
import {
  getShuWorldConfig,
  type ShuLocationConfig,
  type ShuLocationService,
  type ShuWildernessTargetConfig,
} from '../lib/shuWorldData.js';
import { enrichEquipmentItem, getArmorFinal, getWeaponFinal, resolveItemIconId } from '../lib/equipmentData.js';
import { createSeededRandom } from '../lib/rng.js';

export type ServiceUnavailableReason =
  | 'TRAVELING'
  | 'NOT_AT_LOCATION'
  | 'LOCATION_DISABLED';

export type ServiceAvailabilityView = {
  service: ShuLocationService;
  available: boolean;
  unavailableReason?: ServiceUnavailableReason;
};

export type MaterialStackView = {
  materialId: string;
  quantity: number;
};

export type AuthoritativeSnapshots = {
  worldState: PlayerWorldState & {
    mount: GameState['mount'];
    serverTime: number;
  };
  resources: GameState['resources'] & {
    thirstSecRemaining: number;
  };
  /** Unity JsonUtility 友好的材料数组格式（服务端内部仍保留字典存储） */
  materials: MaterialStackView[];
  /** 完整背包装备列表快照（客户端可直接覆盖本地背包状态，无需增量去重合并） */
  inventoryItems: EquipmentItem[];
  inventoryCount: number;
  playerSummary: {
    level: number;
    exp: number;
  };
};

/**
 * 结算自然抵达：若当前有在途旅程且 serverTime >= arriveAt，自动完成抵达。
 * 返回 true 表示发生了状态变更。
 */
export function settleTravelIfArrived(state: GameState, now: number): boolean {
  const travel = state.world.travel;
  if (!travel) return false;
  if (now < travel.arriveAt) return false;

  state.world.currentLocationId = travel.toLocationId;
  if (!state.world.visitedLocationIds.includes(travel.toLocationId)) {
    state.world.visitedLocationIds.push(travel.toLocationId);
  }
  state.world.travel = null;
  return true;
}

export function buildAuthoritativeSnapshots(state: GameState, now: number): AuthoritativeSnapshots {
  const materialsObj = state.inventory.materials ?? {};
  const materials: MaterialStackView[] = Object.entries(materialsObj)
    .filter(([, qty]) => typeof qty === 'number' && qty > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([materialId, quantity]) => ({ materialId, quantity }));

  return {
    worldState: {
      currentLocationId: state.world.currentLocationId,
      travel: state.world.travel ? { ...state.world.travel } : null,
      visitedLocationIds: [...state.world.visitedLocationIds],
      mount: { ...state.mount },
      serverTime: now,
    },
    resources: {
      ...state.resources,
      thirstSecRemaining: state.tavern.thirstSecRemaining,
    },
    materials,
    inventoryItems: state.inventory.items.map((item) => structuredClone(item)),
    inventoryCount: state.inventory.items.length,
    playerSummary: {
      level: state.player.level,
      exp: state.player.exp,
    },
  };
}

function getEffectiveMountMultiplierBp(state: GameState, now: number): number {
  const mount = state.mount;
  if (!mount) return 10000;
  if (mount.expiresAt !== null && now >= mount.expiresAt) return 10000;
  return Math.max(1000, Math.min(10000, mount.timeMultiplierBp || 10000));
}

function computeTravelSec(baseTravelSec: number, mountMultiplierBp: number): number {
  return Math.max(1, Math.round((baseTravelSec * mountMultiplierBp) / 10000));
}

function buildServiceAvailability(
  loc: ShuLocationConfig,
  state: GameState,
): ServiceAvailabilityView[] {
  const isTraveling = state.world.travel !== null;
  const isHere = state.world.currentLocationId === loc.locationId;

  return loc.services.map((service) => {
    if (!loc.enabled) {
      return { service, available: false, unavailableReason: 'LOCATION_DISABLED' };
    }
    if (isTraveling) {
      return { service, available: false, unavailableReason: 'TRAVELING' };
    }
    if (!isHere) {
      return { service, available: false, unavailableReason: 'NOT_AT_LOCATION' };
    }
    return { service, available: true };
  });
}

/**
 * 通用服务端在地服务鉴权：
 * 1. 先自动结算已到期的自然抵达
 * 2. 若仍在赶路，抛 TRAVEL_IN_PROGRESS
 * 3. 若指定了期望地点且不符，抛 NOT_AT_LOCATION
 * 4. 校验当前地点是否启用且包含 requiredService
 */
export function assertPlayerAtLocationWithService(
  ctx: ActionContext,
  requiredService: ShuLocationService,
  expectedLocationId?: string,
): ShuLocationConfig {
  if (settleTravelIfArrived(ctx.state, ctx.now)) {
    ctx.markDirty();
  }

  if (ctx.state.world.travel) {
    throw new GameError('TRAVEL_IN_PROGRESS', '正在赶路中，无法使用当地服务。');
  }

  const currentLocId = ctx.state.world.currentLocationId;
  if (expectedLocationId && currentLocId !== expectedLocationId) {
    throw new GameError('NOT_AT_LOCATION', `需要抵达指定地点（${expectedLocationId}）后才可执行此操作。`);
  }

  const cfg = getShuWorldConfig();
  const loc = cfg.locations.find((l) => l.locationId === currentLocId);
  if (!loc) {
    throw new GameError('LOCATION_NOT_FOUND', `当前地点 ${currentLocId} 不存在。`);
  }
  if (!loc.enabled) {
    throw new GameError('LOCATION_DISABLED', `当前地点「${loc.name}」暂未开放。`);
  }
  if (!loc.services.includes(requiredService)) {
    throw new GameError(
      'LOCATION_SERVICE_UNAVAILABLE',
      `当前所在地点「${loc.name}」不提供 ${requiredService} 服务。`,
    );
  }

  return loc;
}

function buildWildernessTargetPreview(target: ShuWildernessTargetConfig) {
  const cfg = getShuWorldConfig();
  const armorFinal = getArmorFinal(target.armorId, target.armorUpgrade ?? null);
  const weaponFinal = getWeaponFinal(target.weaponId, target.weaponMaterial || 'qingtong', null, null, null);
  const matMap = new Map(cfg.materials.map((m) => [m.materialId, m]));

  return {
    targetId: target.targetId,
    name: target.name,
    description: target.description,
    kind: target.kind,
    level: target.level,
    classId: target.classId,
    avatarId: target.avatarId,
    staminaCostSec: target.staminaCostSec,
    isPassive: target.isPassive,
    maxPlayerActions: target.maxPlayerActions,
    hp: target.hp,
    armorRating: armorFinal.a,
    armorReduce: armorFinal.reduce,
    dodgePreview: target.isPassive ? 0 : armorFinal.dodge,
    weaponName: target.isPassive ? null : weaponFinal.name,
    rewardsPreview: {
      xp: target.rewards.xp,
      copper: target.rewards.copper,
      materials: target.rewards.materials.map((d) => ({
        materialId: d.materialId,
        name: matMap.get(d.materialId)?.name ?? d.materialId,
        minQty: d.minQty,
        maxQty: d.maxQty,
        chanceBp: d.chanceBp,
      })),
    },
  };
}

// ============================================================================
// 1. WORLD_GET_MAP
// ============================================================================
export function worldGetMap(
  ctx: ActionContext,
  _payload: Record<string, unknown>,
): ActionSuccessResponse<{
  configVersion: number;
  locations: Array<{
    locationId: string;
    name: string;
    description: string;
    nodeType: 'settlement' | 'wilderness';
    enabled: boolean;
    x: number;
    y: number;
    services: ShuLocationService[];
    serviceAvailability: ServiceAvailabilityView[];
    isPlayerHere: boolean;
    visited: boolean;
    connectedRoutes: Array<{
      targetId: string;
      baseTravelSec: number;
      actualTravelSec: number;
    }>;
  }>;
  snapshots: AuthoritativeSnapshots;
}> {
  if (settleTravelIfArrived(ctx.state, ctx.now)) {
    ctx.markDirty();
  }

  const cfg = getShuWorldConfig();
  const mountMultBp = getEffectiveMountMultiplierBp(ctx.state, ctx.now);
  const visitedSet = new Set(ctx.state.world.visitedLocationIds);

  const locations = cfg.locations.map((loc) => ({
    locationId: loc.locationId,
    name: loc.name,
    description: loc.description,
    nodeType: loc.nodeType,
    enabled: loc.enabled,
    x: loc.x,
    y: loc.y,
    services: [...loc.services],
    serviceAvailability: buildServiceAvailability(loc, ctx.state),
    isPlayerHere: ctx.state.world.travel === null && ctx.state.world.currentLocationId === loc.locationId,
    visited: visitedSet.has(loc.locationId),
    connectedRoutes: loc.connectedRoutes.map((r) => ({
      targetId: r.targetId,
      baseTravelSec: r.baseTravelSec,
      actualTravelSec: computeTravelSec(r.baseTravelSec, mountMultBp),
    })),
  }));

  return {
    ok: true,
    action: 'WORLD_GET_MAP',
    serverTime: ctx.now,
    stateRevision: ctx.state.meta.stateRevision,
    data: {
      configVersion: cfg.configVersion,
      locations,
      snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
    },
  };
}

// ============================================================================
// 2. WORLD_GET_LOCATION_DETAIL（远程只读查看，不校验人物位置）
// ============================================================================
export function worldGetLocationDetail(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): ActionSuccessResponse<{
  location: {
    locationId: string;
    name: string;
    description: string;
    nodeType: 'settlement' | 'wilderness';
    enabled: boolean;
    x: number;
    y: number;
    services: ShuLocationService[];
    serviceAvailability: ServiceAvailabilityView[];
    isPlayerHere: boolean;
    visited: boolean;
    connectedRoutes: Array<{
      targetId: string;
      baseTravelSec: number;
      actualTravelSec: number;
    }>;
  };
  mounts?: ReturnType<typeof getShuWorldConfig>['mounts'];
  blacksmithCatalog?: ReturnType<typeof getShuWorldConfig>['blacksmithCatalog'];
  materialsCatalog?: ReturnType<typeof getShuWorldConfig>['materials'];
  wildernessTargets?: Array<ReturnType<typeof buildWildernessTargetPreview>>;
  snapshots: AuthoritativeSnapshots;
}> {
  if (settleTravelIfArrived(ctx.state, ctx.now)) {
    ctx.markDirty();
  }

  const locationId = typeof payload.locationId === 'string' && payload.locationId.trim()
    ? payload.locationId.trim()
    : ctx.state.world.currentLocationId;

  const cfg = getShuWorldConfig();
  const loc = cfg.locations.find((l) => l.locationId === locationId);
  if (!loc) {
    throw new GameError('LOCATION_NOT_FOUND', `地点 ${locationId} 不存在。`);
  }

  const mountMultBp = getEffectiveMountMultiplierBp(ctx.state, ctx.now);
  const visitedSet = new Set(ctx.state.world.visitedLocationIds);
  const targetMap = new Map(cfg.wildernessTargets.map((t) => [t.targetId, t]));

  const locationView = {
    locationId: loc.locationId,
    name: loc.name,
    description: loc.description,
    nodeType: loc.nodeType,
    enabled: loc.enabled,
    x: loc.x,
    y: loc.y,
    services: [...loc.services],
    serviceAvailability: buildServiceAvailability(loc, ctx.state),
    isPlayerHere: ctx.state.world.travel === null && ctx.state.world.currentLocationId === loc.locationId,
    visited: visitedSet.has(loc.locationId),
    connectedRoutes: loc.connectedRoutes.map((r) => ({
      targetId: r.targetId,
      baseTravelSec: r.baseTravelSec,
      actualTravelSec: computeTravelSec(r.baseTravelSec, mountMultBp),
    })),
  };

  return {
    ok: true,
    action: 'WORLD_GET_LOCATION_DETAIL',
    serverTime: ctx.now,
    stateRevision: ctx.state.meta.stateRevision,
    data: {
      location: locationView,
      ...(loc.services.includes('stable') ? { mounts: cfg.mounts } : {}),
      ...(loc.services.includes('blacksmith')
        ? { blacksmithCatalog: cfg.blacksmithCatalog, materialsCatalog: cfg.materials }
        : {}),
      ...(loc.services.includes('wilderness')
        ? {
            wildernessTargets: loc.wildernessTargetIds
              .map((id) => targetMap.get(id))
              .filter((t): t is ShuWildernessTargetConfig => Boolean(t))
              .map(buildWildernessTargetPreview),
          }
        : {}),
      snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
    },
  };
}

// ============================================================================
// 3. WORLD_TRAVEL_START（单段相邻道路出发，支持可选 useTalisman，支持幂等）
// ============================================================================
export async function worldTravelStart(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): Promise<ActionSuccessResponse<{
  arrivedImmediately: boolean;
  talismanConsumed: boolean;
  fromLocationId: string;
  toLocationId: string;
  durationSec: number;
  snapshots: AuthoritativeSnapshots;
}>> {
  return withIdempotency<{
    arrivedImmediately: boolean;
    talismanConsumed: boolean;
    fromLocationId: string;
    toLocationId: string;
    durationSec: number;
    snapshots: AuthoritativeSnapshots;
  }>(ctx, 'WORLD_TRAVEL_START', payload, () => {
    if (settleTravelIfArrived(ctx.state, ctx.now)) {
      ctx.markDirty();
    }

    if (ctx.state.world.travel !== null) {
      throw new GameError('TRAVEL_IN_PROGRESS', '当前已在赶路途中，无法重复出发。');
    }

    const targetLocationId = typeof payload.targetLocationId === 'string' ? payload.targetLocationId.trim() : '';
    const useTalisman = Boolean(payload.useTalisman);
    const fromLocationId = ctx.state.world.currentLocationId;

    if (!targetLocationId) {
      throw new GameError('LOCATION_NOT_FOUND', '必须指定目的地 targetLocationId。');
    }
    if (targetLocationId === fromLocationId) {
      throw new GameError('ALREADY_AT_LOCATION', '您当前已位于该地点。');
    }

    const cfg = getShuWorldConfig();
    const fromLoc = cfg.locations.find((l) => l.locationId === fromLocationId);
    const toLoc = cfg.locations.find((l) => l.locationId === targetLocationId);

    if (!fromLoc || !toLoc) {
      throw new GameError('LOCATION_NOT_FOUND', `目的地 ${targetLocationId} 不存在。`);
    }
    if (!toLoc.enabled) {
      throw new GameError('LOCATION_DISABLED', `目的地「${toLoc.name}」暂未开放。`);
    }

    const route = fromLoc.connectedRoutes.find((r) => r.targetId === targetLocationId);
    if (!route) {
      throw new GameError('ROUTE_NOT_CONNECTED', `「${fromLoc.name}」与「${toLoc.name}」之间没有直连道路，需分段前往。`);
    }

    const mountMultBp = getEffectiveMountMultiplierBp(ctx.state, ctx.now);
    const durationSec = computeTravelSec(route.baseTravelSec, mountMultBp);

    if (useTalisman) {
      spendResource(ctx.state, 'travelTalismans', 1, 'NOT_ENOUGH_TRAVEL_TALISMANS');
      ctx.state.world.currentLocationId = targetLocationId;
      ctx.state.world.travel = null;
      if (!ctx.state.world.visitedLocationIds.includes(targetLocationId)) {
        ctx.state.world.visitedLocationIds.push(targetLocationId);
      }
      ctx.markDirty();

      return {
        ok: true,
        action: 'WORLD_TRAVEL_START',
        serverTime: ctx.now,
        stateRevision: ctx.state.meta.stateRevision,
        data: {
          arrivedImmediately: true,
          talismanConsumed: true,
          fromLocationId,
          toLocationId: targetLocationId,
          durationSec: 0,
          snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
        },
      };
    }

    ctx.state.world.travel = {
      fromLocationId,
      toLocationId: targetLocationId,
      departAt: ctx.now,
      arriveAt: ctx.now + durationSec * 1000,
      durationSec,
    };
    ctx.markDirty();

    return {
      ok: true,
      action: 'WORLD_TRAVEL_START',
      serverTime: ctx.now,
      stateRevision: ctx.state.meta.stateRevision,
      data: {
        arrivedImmediately: false,
        talismanConsumed: false,
        fromLocationId,
        toLocationId: targetLocationId,
        durationSec,
        snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
      },
    };
  });
}

// ============================================================================
// 4. WORLD_TRAVEL_INSTANT_ARRIVE（途中神行符瞬达；已自然抵达不扣符；支持幂等）
// ============================================================================
export async function worldTravelInstantArrive(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): Promise<ActionSuccessResponse<{
  arrived: boolean;
  talismanConsumed: boolean;
  reason: 'ALREADY_ARRIVED_NATURALLY' | 'TALISMAN_USED';
  arrivedLocationId: string;
  snapshots: AuthoritativeSnapshots;
}>> {
  return withIdempotency<{
    arrived: boolean;
    talismanConsumed: boolean;
    reason: 'ALREADY_ARRIVED_NATURALLY' | 'TALISMAN_USED';
    arrivedLocationId: string;
    snapshots: AuthoritativeSnapshots;
  }>(ctx, 'WORLD_TRAVEL_INSTANT_ARRIVE', payload, () => {
    const travel = ctx.state.world.travel;
    if (!travel) {
      throw new GameError('NOT_TRAVELING', '当前未处于赶路状态。');
    }

    // 优先检查是否已自然抵达：若已自然抵达，直接结算且绝不扣符！
    if (ctx.now >= travel.arriveAt) {
      settleTravelIfArrived(ctx.state, ctx.now);
      ctx.markDirty();
      return {
        ok: true,
        action: 'WORLD_TRAVEL_INSTANT_ARRIVE',
        serverTime: ctx.now,
        stateRevision: ctx.state.meta.stateRevision,
        data: {
          arrived: true,
          talismanConsumed: false,
          reason: 'ALREADY_ARRIVED_NATURALLY',
          arrivedLocationId: ctx.state.world.currentLocationId,
          snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
        },
      };
    }

    spendResource(ctx.state, 'travelTalismans', 1, 'NOT_ENOUGH_TRAVEL_TALISMANS');
    const destId = travel.toLocationId;
    ctx.state.world.currentLocationId = destId;
    ctx.state.world.travel = null;
    if (!ctx.state.world.visitedLocationIds.includes(destId)) {
      ctx.state.world.visitedLocationIds.push(destId);
    }
    ctx.markDirty();

    return {
      ok: true,
      action: 'WORLD_TRAVEL_INSTANT_ARRIVE',
      serverTime: ctx.now,
      stateRevision: ctx.state.meta.stateRevision,
      data: {
        arrived: true,
        talismanConsumed: true,
        reason: 'TALISMAN_USED',
        arrivedLocationId: destId,
        snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
      },
    };
  });
}

// ============================================================================
// 5. WORLD_MOUNT_BUY（龙泉驿马市买马，支持幂等）
// ============================================================================
export async function worldMountBuy(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): Promise<ActionSuccessResponse<{
  purchasedMount: {
    mountId: string;
    name: string;
    travelTimeMultiplierBp: number;
    iconId: string;
  };
  copperSpent: number;
  snapshots: AuthoritativeSnapshots;
}>> {
  return withIdempotency(ctx, 'WORLD_MOUNT_BUY', payload, () => {
    assertPlayerAtLocationWithService(ctx, 'stable');

    const mountId = typeof payload.mountId === 'string' ? payload.mountId.trim() : '';
    const cfg = getShuWorldConfig();
    const mountCfg = cfg.mounts.find((m) => m.mountId === mountId);
    if (!mountCfg) {
      throw new GameError('MOUNT_NOT_FOUND', `坐骑 ${mountId} 不存在。`);
    }
    if (ctx.state.mount.mountId === mountCfg.mountId) {
      throw new GameError('MOUNT_ALREADY_OWNED', `您当前已骑乘「${mountCfg.name}」。`);
    }

    spendResource(ctx.state, 'copper', mountCfg.priceCopper, 'NOT_ENOUGH_COPPER');

    ctx.state.mount = {
      mountId: mountCfg.mountId,
      name: mountCfg.name,
      tier: mountCfg.mountId,
      timeMultiplierBp: mountCfg.travelTimeMultiplierBp,
      expiresAt: null,
      iconId: mountCfg.iconId,
    };
    ctx.markDirty();

    return {
      ok: true,
      action: 'WORLD_MOUNT_BUY',
      serverTime: ctx.now,
      stateRevision: ctx.state.meta.stateRevision,
      data: {
        purchasedMount: {
          mountId: mountCfg.mountId,
          name: mountCfg.name,
          travelTimeMultiplierBp: mountCfg.travelTimeMultiplierBp,
          iconId: mountCfg.iconId,
        },
        copperSpent: mountCfg.priceCopper,
        snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
      },
    };
  });
}

// ============================================================================
// 6. WORLD_BLACKSMITH_GET / BUY / SELL_MATERIAL（元通古镇铁匠铺）
// ============================================================================
export function worldBlacksmithGet(
  ctx: ActionContext,
  _payload: Record<string, unknown>,
): ActionSuccessResponse<{
  canInteract: boolean;
  unavailableReason?: ServiceUnavailableReason;
  catalog: ReturnType<typeof getShuWorldConfig>['blacksmithCatalog'];
  materialsCatalog: ReturnType<typeof getShuWorldConfig>['materials'];
  snapshots: AuthoritativeSnapshots;
}> {
  if (settleTravelIfArrived(ctx.state, ctx.now)) {
    ctx.markDirty();
  }

  const cfg = getShuWorldConfig();
  const currentLoc = cfg.locations.find((l) => l.locationId === ctx.state.world.currentLocationId);
  let canInteract = false;
  let unavailableReason: ServiceUnavailableReason | undefined;

  if (ctx.state.world.travel !== null) {
    unavailableReason = 'TRAVELING';
  } else if (!currentLoc || !currentLoc.services.includes('blacksmith')) {
    unavailableReason = 'NOT_AT_LOCATION';
  } else if (!currentLoc.enabled) {
    unavailableReason = 'LOCATION_DISABLED';
  } else {
    canInteract = true;
  }

  return {
    ok: true,
    action: 'WORLD_BLACKSMITH_GET',
    serverTime: ctx.now,
    stateRevision: ctx.state.meta.stateRevision,
    data: {
      canInteract,
      ...(unavailableReason ? { unavailableReason } : {}),
      catalog: cfg.blacksmithCatalog,
      materialsCatalog: cfg.materials,
      snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
    },
  };
}

export async function worldBlacksmithBuy(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): Promise<ActionSuccessResponse<{
  purchasedItem: EquipmentItem;
  copperSpent: number;
  snapshots: AuthoritativeSnapshots;
}>> {
  return withIdempotency(ctx, 'WORLD_BLACKSMITH_BUY', payload, () => {
    assertPlayerAtLocationWithService(ctx, 'blacksmith');

    const offerId = typeof payload.offerId === 'string' ? payload.offerId.trim() : '';
    const cfg = getShuWorldConfig();
    const offer = cfg.blacksmithCatalog.find((o) => o.offerId === offerId);
    if (!offer) {
      throw new GameError('BLACKSMITH_OFFER_NOT_FOUND', `铁匠铺商品 ${offerId} 不存在。`);
    }

    const capacity = ctx.state.inventory.capacity ?? 60;
    if (ctx.state.inventory.items.length >= capacity) {
      throw new GameError('INVENTORY_FULL', '背包已满，无法购买新装备。');
    }

    spendResource(ctx.state, 'copper', offer.priceCopper, 'NOT_ENOUGH_COPPER');

    const instanceId = `eq_bs_${offer.offerId}_${ctx.now}_${Math.floor(Math.random() * 10000)}`;
    const baseItem: EquipmentItem = {
      id: instanceId,
      name: offer.name,
      description: offer.description,
      slot: offer.slot,
      rarity: offer.rarity,
      iconId: resolveItemIconId({ slot: offer.slot, itemId: offer.itemId, id: instanceId }),
      sellPrice: Math.max(1, Math.floor(offer.priceCopper * 0.4)),
      bonusAttributes: {},
      itemId: offer.itemId,
      material: offer.material ?? undefined,
      craft: offer.craft ?? null,
      shaft: offer.shaft ?? null,
      upgrade: offer.upgrade ?? null,
    };

    const purchasedItem = enrichEquipmentItem(baseItem);
    ctx.state.inventory.items.push(purchasedItem);
    ctx.markDirty();

    return {
      ok: true,
      action: 'WORLD_BLACKSMITH_BUY',
      serverTime: ctx.now,
      stateRevision: ctx.state.meta.stateRevision,
      data: {
        purchasedItem,
        copperSpent: offer.priceCopper,
        snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
      },
    };
  });
}

export async function worldBlacksmithSellMaterial(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): Promise<ActionSuccessResponse<{
  sold: Array<{ materialId: string; name: string; quantity: number; copperEarned: number }>;
  totalCopperEarned: number;
  snapshots: AuthoritativeSnapshots;
}>> {
  return withIdempotency(ctx, 'WORLD_BLACKSMITH_SELL_MATERIAL', payload, () => {
    assertPlayerAtLocationWithService(ctx, 'blacksmith');

    const cfg = getShuWorldConfig();
    const matMap = new Map(cfg.materials.map((m) => [m.materialId, m]));
    ctx.state.inventory.materials ??= {};
    const bag = ctx.state.inventory.materials;

    const materialId = typeof payload.materialId === 'string' ? payload.materialId.trim() : '';
    const sold: Array<{ materialId: string; name: string; quantity: number; copperEarned: number }> = [];
    let totalCopperEarned = 0;

    if (materialId === 'ALL') {
      for (const [mId, qty] of Object.entries(bag)) {
        if (!qty || qty <= 0) continue;
        const meta = matMap.get(mId);
        if (!meta) continue;
        const earned = qty * meta.sellPriceCopper;
        sold.push({ materialId: mId, name: meta.name, quantity: qty, copperEarned: earned });
        totalCopperEarned += earned;
        delete bag[mId];
      }
      if (sold.length === 0) {
        throw new GameError('NOT_ENOUGH_MATERIAL', '材料袋中没有可出售的材料。');
      }
    } else {
      const meta = matMap.get(materialId);
      if (!meta) {
        throw new GameError('MATERIAL_NOT_FOUND', `材料 ${materialId} 不存在。`);
      }
      const owned = bag[materialId] ?? 0;
      if (owned <= 0) {
        throw new GameError('NOT_ENOUGH_MATERIAL', `您当前没有「${meta.name}」。`);
      }

      let sellQty = owned;
      if (payload.quantity !== undefined && payload.quantity !== 'all') {
        const parsed = Number(payload.quantity);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new GameError('INVALID_QUANTITY', '出售数量必须为正整数。');
        }
        if (parsed > owned) {
          throw new GameError('NOT_ENOUGH_MATERIAL', `「${meta.name}」数量不足（当前拥有 ${owned}）。`);
        }
        sellQty = parsed;
      }

      const earned = sellQty * meta.sellPriceCopper;
      const remaining = owned - sellQty;
      if (remaining <= 0) {
        delete bag[materialId];
      } else {
        bag[materialId] = remaining;
      }

      sold.push({ materialId, name: meta.name, quantity: sellQty, copperEarned: earned });
      totalCopperEarned = earned;
    }

    grantResource(ctx.state, 'copper', totalCopperEarned);
    ctx.markDirty();

    return {
      ok: true,
      action: 'WORLD_BLACKSMITH_SELL_MATERIAL',
      serverTime: ctx.now,
      stateRevision: ctx.state.meta.stateRevision,
      data: {
        sold,
        totalCopperEarned,
        snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
      },
    };
  });
}

// ============================================================================
// 7. WORLD_WILDERNESS_ENGAGE（青城后山野外战斗与采集挑战，统一三才 2.0 时间线）
// ============================================================================
function buildWildernessEnemySnapshot(target: ShuWildernessTargetConfig): CombatantSnapshot {
  const weaponItem: EquipmentItem = enrichEquipmentItem({
    id: `eq_wild_w_${target.targetId}`,
    name: target.isPassive ? target.name : target.weaponId,
    description: target.description,
    slot: 'weapon',
    rarity: 0,
    iconId: resolveItemIconId({ slot: 'weapon', itemId: target.weaponId, id: `eq_wild_w_${target.targetId}` }),
    sellPrice: 0,
    bonusAttributes: {},
    itemId: target.weaponId,
    material: target.weaponMaterial || 'qingtong',
  });

  const bodyItem: EquipmentItem = enrichEquipmentItem({
    id: `eq_wild_b_${target.targetId}`,
    name: target.armorId,
    description: target.description,
    slot: 'body',
    rarity: 0,
    iconId: resolveItemIconId({ slot: 'body', itemId: target.armorId, id: `eq_wild_b_${target.targetId}` }),
    sellPrice: 0,
    bonusAttributes: {},
    itemId: target.armorId,
    upgrade: target.armorUpgrade ?? null,
  });

  const finalW = getWeaponFinal(weaponItem.itemId || target.weaponId, weaponItem.material || 'qingtong', null, null, null);
  const finalA = getArmorFinal(bodyItem.itemId || target.armorId, bodyItem.upgrade ?? null);

  return {
    id: target.targetId,
    displayName: target.name,
    level: target.level,
    classId: target.classId,
    attributes: { ...target.attributes },
    hpMax: target.hp,
    armor: finalA.reduce,
    weaponDamage: {
      min: target.isPassive ? 0 : finalW.dmg,
      max: target.isPassive ? 0 : finalW.dmg,
    },
    avatarId: target.avatarId,
    equipmentSummary: { itemPowerTotal: 0 },
    loadout: {
      weapon: weaponItem,
      offHand: null,
      body: bodyItem,
    },
  };
}

export async function worldWildernessEngage(
  ctx: ActionContext,
  payload: Record<string, unknown>,
): Promise<ActionSuccessResponse<{
  battleContext: 'WILDERNESS_COMBAT' | 'WILDERNESS_GATHERING';
  returnLocationId: string;
  target: {
    targetId: string;
    name: string;
    kind: 'beast' | 'resource';
    level: number;
    avatarId: string;
    isPassive: boolean;
    maxPlayerActions: number;
  };
  outcome: 'VICTORY' | 'DEFEAT' | 'GATHER_SUCCESS' | 'GATHER_TIMEOUT';
  endReason: BattleResultV2['endedBy'];
  playerActionsUsed: number;
  maxPlayerActions: number;
  staminaSpentSec: number;
  rewards: {
    xp: number;
    copper: number;
    materials: Array<{ materialId: string; name: string; quantity: number }>;
  };
  battleResult: BattleResultV2;
  snapshots: AuthoritativeSnapshots;
}>> {
  return withIdempotency(ctx, 'WORLD_WILDERNESS_ENGAGE', payload, () => {
    const loc = assertPlayerAtLocationWithService(ctx, 'wilderness');

    const targetId = typeof payload.targetId === 'string' ? payload.targetId.trim() : '';
    const cfg = getShuWorldConfig();
    const target = cfg.wildernessTargets.find((t) => t.targetId === targetId);
    if (!target) {
      throw new GameError('WILDERNESS_TARGET_NOT_FOUND', `野外目标 ${targetId} 不存在。`);
    }
    if (!loc.wildernessTargetIds.includes(target.targetId)) {
      throw new GameError('WILDERNESS_TARGET_NOT_IN_LOCATION', `「${target.name}」不在当前地点「${loc.name}」。`);
    }

    if (ctx.state.tavern.thirstSecRemaining < target.staminaCostSec) {
      throw new GameError('NOT_ENOUGH_THIRST', `体力不足，需要 ${target.staminaCostSec} 秒精力。`);
    }

    // 扣除体力
    ctx.state.tavern.thirstSecRemaining -= target.staminaCostSec;

    const playerCombat = buildPlayerCombatSnapshot(ctx.state);
    const enemySnapshot = buildWildernessEnemySnapshot(target);
    const battleContext: 'WILDERNESS_COMBAT' | 'WILDERNESS_GATHERING' =
      target.kind === 'resource' ? 'WILDERNESS_GATHERING' : 'WILDERNESS_COMBAT';

    const seed = `wild_${ctx.playerId}_${target.targetId}_${ctx.now}_${ctx.state.meta.stateRevision}`;
    const battleResult = simulateBattleV2({
      player: playerCombat,
      enemy: enemySnapshot,
      seed,
      context: battleContext as BattleContext,
      enemyIsPassive: target.isPassive,
      maxPlayerActions: target.maxPlayerActions,
    });

    let outcome: 'VICTORY' | 'DEFEAT' | 'GATHER_SUCCESS' | 'GATHER_TIMEOUT';
    if (target.kind === 'resource') {
      outcome = battleResult.playerWon ? 'GATHER_SUCCESS' : 'GATHER_TIMEOUT';
    } else {
      outcome = battleResult.playerWon ? 'VICTORY' : 'DEFEAT';
    }

    const grantedRewards = {
      xp: 0,
      copper: 0,
      materials: [] as Array<{ materialId: string; name: string; quantity: number }>,
    };

    if (outcome === 'VICTORY' || outcome === 'GATHER_SUCCESS') {
      if (target.rewards.xp > 0) {
        grantExp(ctx.state, target.rewards.xp);
        grantedRewards.xp = target.rewards.xp;
      }
      if (target.rewards.copper > 0) {
        grantResource(ctx.state, 'copper', target.rewards.copper);
        grantedRewards.copper = target.rewards.copper;
      }

      const dropRng = createSeededRandom(`${seed}:drops`);
      const matMap = new Map(cfg.materials.map((m) => [m.materialId, m]));
      ctx.state.inventory.materials ??= {};

      for (const drop of target.rewards.materials) {
        if (drop.chanceBp >= 10000 || dropRng.int(1, 10000) <= drop.chanceBp) {
          const qty = drop.minQty === drop.maxQty
            ? drop.minQty
            : dropRng.int(drop.minQty, drop.maxQty);
          ctx.state.inventory.materials[drop.materialId] =
            (ctx.state.inventory.materials[drop.materialId] ?? 0) + qty;
          grantedRewards.materials.push({
            materialId: drop.materialId,
            name: matMap.get(drop.materialId)?.name ?? drop.materialId,
            quantity: qty,
          });
        }
      }
    }

    ctx.markDirty();

    return {
      ok: true,
      action: 'WORLD_WILDERNESS_ENGAGE',
      serverTime: ctx.now,
      stateRevision: ctx.state.meta.stateRevision,
      data: {
        battleContext,
        returnLocationId: loc.locationId,
        target: {
          targetId: target.targetId,
          name: target.name,
          kind: target.kind,
          level: target.level,
          avatarId: target.avatarId,
          isPassive: target.isPassive,
          maxPlayerActions: target.maxPlayerActions,
        },
        outcome,
        endReason: battleResult.endedBy,
        playerActionsUsed: battleResult.playerActionsUsed ?? battleResult.totalRounds,
        maxPlayerActions: target.maxPlayerActions,
        staminaSpentSec: target.staminaCostSec,
        rewards: grantedRewards,
        battleResult,
        snapshots: buildAuthoritativeSnapshots(ctx.state, ctx.now),
      },
    };
  });
}
