import { supabaseAdmin } from './supabase.js';
import { CORE_SCHEMA_VERSION } from '../config/coreRules.js';
import { createInitialGameState } from '../engine/gameStateFactory.js';
import { GameError } from '../engine/errors.js';
import { isGameState, type GameState } from '../types/gameState.js';
import { normalizeGameStateEquipment } from './equipmentData.js';

export type LoadGameStateResult = {
  state: GameState;
  created: boolean;
  resetInvalid: boolean;
};

export async function loadOrCreateGameState(playerId: string, now: number): Promise<LoadGameStateResult> {
  const { data, error } = await supabaseAdmin
    .from('player_saves')
    .select('game_state')
    .eq('player_id', playerId)
    .single();

  if (error && error.code !== 'PGRST116') {
    throw new GameError('SAVE_READ_FAILED', `Failed to read save: ${error.message}`);
  }

  if (!data?.game_state) {
    const initialState = createInitialGameState({ now, playerId });
    normalizeGameStateEquipment(initialState);
    return {
      state: initialState,
      created: true,
      resetInvalid: false,
    };
  }

  if (!isGameState(data.game_state)) {
    const initialState = createInitialGameState({ now, playerId });
    normalizeGameStateEquipment(initialState);
    return {
      state: initialState,
      created: false,
      resetInvalid: true,
    };
  }

  const state = normalizeGameStateEquipment(data.game_state);
  return {
    state,
    created: false,
    resetInvalid: false,
  };
}

export async function saveGameState(
  playerId: string,
  state: GameState,
  now: number,
  committedOperationId?: string | null,
): Promise<GameState> {
  state.meta.updatedAt = now;
  state.meta.stateRevision += 1;
  if (!state.player.id) {
    state.player.id = playerId;
  }

  // 保证持久化幂等缓存中的 stateRevision 与本次实际提交的版本号完全一致，防止重试时版本号倒退
  if (committedOperationId && state.meta.idempotencyCache?.[committedOperationId]) {
    const cachedResp = state.meta.idempotencyCache[committedOperationId].response as
      | { stateRevision?: number }
      | undefined;
    if (cachedResp && typeof cachedResp === 'object') {
      cachedResp.stateRevision = state.meta.stateRevision;
    }
  }

  const { error } = await supabaseAdmin
    .from('player_saves')
    .upsert(
      {
        player_id: playerId,
        game_state: state,
        save_version: CORE_SCHEMA_VERSION,
        updated_at: new Date(now).toISOString(),
      },
      { onConflict: 'player_id' },
    );

  if (error) {
    throw new GameError('SAVE_WRITE_FAILED', `Failed to write save: ${error.message}`);
  }

  return state;
}

export async function resetGameStateForPlayer(playerId: string, now: number): Promise<GameState> {
  const state = createInitialGameState({ now, playerId });
  return saveGameState(playerId, state, now);
}
