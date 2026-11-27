import type { GameState } from './gameState.js';

export type GameActionName =
  | 'PLAYER_GET_INFO'
  | 'TAVERN_GET_INFO'
  | 'GENERATE_MISSIONS'
  | 'TAVERN_DRINK'
  | 'START_MISSION'
  | 'COMPLETE_MISSION'
  | 'SKIP_MISSION'
  | 'UPGRADE_ATTRIBUTE'
  | 'EQUIP_ITEM'
  | 'UNEQUIP_ITEM'
  | 'BLACK_MARKET_REFRESH'
  | 'BLACK_MARKET_BUY'
  | 'REFRESH_BLACKMARKET'
  | 'BUY_AND_EQUIP_ITEM'
  | 'ARENA_GET_INFO'
  | 'ARENA_REFRESH_CANDIDATES'
  | 'ARENA_FIGHT'
  | 'ARENA_SKIP_COOLDOWN'
  | 'MAIL_GET_BATTLE_REPLAYS'
  | 'MAIL_GET_BATTLE_REPLAY'
  | 'MAIL_SAVE_MISSION_REPLAY'
  | 'MAIL_DELETE_BATTLE_REPLAY'
  | 'GUARD_WORK_START'
  | 'GUARD_WORK_CLAIM'
  | 'DUNGEON_FIGHT'
  | 'DEBUG_CHEAT'
  | 'DEBUG_RESET_SAVE'
  | 'WORLD_GET_MAP'
  | 'WORLD_GET_LOCATION_DETAIL'
  | 'WORLD_TRAVEL_START'
  | 'WORLD_TRAVEL_INSTANT_ARRIVE'
  | 'WORLD_MOUNT_BUY'
  | 'WORLD_BLACKSMITH_GET'
  | 'WORLD_BLACKSMITH_BUY'
  | 'WORLD_BLACKSMITH_SELL_MATERIAL'
  | 'WORLD_WILDERNESS_ENGAGE';

export type GameActionEnvelope = {
  action: string;
  payload?: Record<string, unknown>;
};

export type FeatureDisabledData = {
  status: 'DISABLED';
  feature: string;
  message: string;
};

export type ActionSuccessResponse<T> = {
  ok: true;
  action: string;
  serverTime: number;
  stateRevision: number;
  data: T;
};

export type DisabledActionResponse = ActionSuccessResponse<FeatureDisabledData>;

export type ActionErrorResponse = {
  ok: false;
  action: string;
  serverTime: number;
  stateRevision?: number;
  errorCode: string;
  message: string;
};

export type ActionResponse<T = unknown> = ActionSuccessResponse<T> | ActionErrorResponse;

export type LegacyActionResult = ActionResponse<{ state?: GameState } | FeatureDisabledData>;
