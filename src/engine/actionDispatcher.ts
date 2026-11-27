import type { ActionResponse, GameActionEnvelope } from '../types/action.js';
import type { ActionContext } from './actionContext.js';
import { buildDisabledActionResponse } from './disabledActions.js';
import { upgradeAttribute } from './attributes.js';
import { getPlayerInfo } from './character.js';
import { createCharacter } from './createCharacter.js';
import { debugResetSave } from './debugActions.js';
import { GameError, toActionErrorResponse } from './errors.js';
import { withIdempotency } from './idempotency.js';
import { equipItem, unequipItem } from './inventory.js';
import { completeMission, skipMission, startMission } from './missions.js';
import { getTavernInfo, tavernDrink, generateMissions } from './tavern.js';
import { refreshBlackMarket, buyAndEquipItem, buyItem, sellItem } from './blackMarket.js';
import { arenaFight, arenaGetInfo, arenaRefreshCandidates, arenaSkipCooldown } from './arena.js';
import { mailDeleteBattleReplay, mailGetBattleReplay, mailGetBattleReplays, mailSaveMissionReplay } from './mail.js';
import { dungeonFight } from './dungeon.js';
import {
  worldGetMap,
  worldGetLocationDetail,
  worldTravelStart,
  worldTravelInstantArrive,
  worldMountBuy,
  worldBlacksmithGet,
  worldBlacksmithBuy,
  worldBlacksmithSellMaterial,
  worldWildernessEngage,
} from './shuWorld.js';

type Handler = (ctx: ActionContext, payload: Record<string, unknown>) => Promise<ActionResponse> | ActionResponse;

const DISABLED_ACTIONS: Record<string, string> = {
  // 旧版黑市 API（已废弃，保留以防客户端未升级时报 UNKNOWN_ACTION）
  BLACK_MARKET_REFRESH: 'blackMarket',
  BLACK_MARKET_BUY: 'blackMarket',
  GUARD_WORK_START: 'guardWork',
  GUARD_WORK_CLAIM: 'guardWork',
  DEBUG_CHEAT: 'debugCheat',
};

const ACTION_HANDLERS: Record<string, Handler> = {
  'DEBUG_RESET_SAVE': debugResetSave,
  'CREATE_CHARACTER': createCharacter,
  'PLAYER_GET_INFO': getPlayerInfo,
  'UPGRADE_ATTRIBUTE': upgradeAttribute,
  'EQUIP_ITEM': equipItem,
  'UNEQUIP_ITEM': unequipItem,
  'TAVERN_GET_INFO': getTavernInfo,
  'GENERATE_MISSIONS': generateMissions,
  'TAVERN_DRINK': tavernDrink,
  'START_MISSION': startMission,
  'COMPLETE_MISSION': completeMission,
  'SKIP_MISSION': skipMission,
  // 黑市系统
  'REFRESH_BLACKMARKET': refreshBlackMarket,
  'BUY_AND_EQUIP_ITEM': buyAndEquipItem,
  'BUY_ITEM': buyItem,
  'SELL_ITEM': sellItem,
  'ARENA_GET_INFO': arenaGetInfo,
  'ARENA_REFRESH_CANDIDATES': arenaRefreshCandidates,
  'ARENA_FIGHT': arenaFight,
  'ARENA_SKIP_COOLDOWN': arenaSkipCooldown,
  'MAIL_GET_BATTLE_REPLAYS': mailGetBattleReplays,
  'MAIL_GET_BATTLE_REPLAY': mailGetBattleReplay,
  'MAIL_SAVE_MISSION_REPLAY': mailSaveMissionReplay,
  'MAIL_DELETE_BATTLE_REPLAY': mailDeleteBattleReplay,
  'DUNGEON_FIGHT': dungeonFight,
  // 蜀中行旅世界系统
  'WORLD_GET_MAP': worldGetMap,
  'WORLD_GET_LOCATION_DETAIL': worldGetLocationDetail,
  'WORLD_TRAVEL_START': worldTravelStart,
  'WORLD_TRAVEL_INSTANT_ARRIVE': worldTravelInstantArrive,
  'WORLD_MOUNT_BUY': worldMountBuy,
  'WORLD_BLACKSMITH_GET': worldBlacksmithGet,
  'WORLD_BLACKSMITH_BUY': worldBlacksmithBuy,
  'WORLD_BLACKSMITH_SELL_MATERIAL': worldBlacksmithSellMaterial,
  'WORLD_WILDERNESS_ENGAGE': worldWildernessEngage,
};

export async function dispatchAction(
  ctx: ActionContext,
  actionEnvelope: GameActionEnvelope,
): Promise<ActionResponse> {
  const action = actionEnvelope.action;
  const payload = actionEnvelope.payload ?? {};

  try {
    console.log('Registered actions:', Object.keys(ACTION_HANDLERS));
    const handler = ACTION_HANDLERS[action];
    if (handler) {
      return await withIdempotency(ctx, action, payload, async () => {
        const res = await handler(ctx, payload);
        if (!res.ok) {
          throw new GameError(res.errorCode as any, res.message);
        }
        return res;
      });
    }

    const disabledFeature = DISABLED_ACTIONS[action];
    if (disabledFeature) {
      return buildDisabledActionResponse(action, disabledFeature, ctx.state, ctx.now);
    }

    throw new GameError('UNKNOWN_ACTION', `Unknown action: ${action}`);
  } catch (error) {
    return toActionErrorResponse({
      action,
      serverTime: ctx.now,
      error,
      stateRevision: ctx.state.meta.stateRevision,
    });
  }
}
