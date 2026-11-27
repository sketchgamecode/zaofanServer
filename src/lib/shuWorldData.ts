import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { baseWeapons, armors } from './equipmentData.js';

async function getSupabaseAdminIfConfigured() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  const mod = await import('./supabase.js');
  return mod.supabaseAdmin;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SHU_WORLD_CONFIG_ROW_ID = 'shu_world_config';

export type ShuNodeType = 'settlement' | 'wilderness';
export type ShuLocationService = 'inn' | 'market' | 'stable' | 'blacksmith' | 'wilderness';
export type WildernessTargetKind = 'beast' | 'resource';

const BaseAttributesSchema = z.object({
  strength: z.number().int().min(1),
  intelligence: z.number().int().min(1),
  agility: z.number().int().min(1),
  constitution: z.number().int().min(1),
  luck: z.number().int().min(1),
});

export const ShuMaterialSchema = z.object({
  materialId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  sellPriceCopper: z.number().int().min(0),
  iconId: z.string().min(1),
});

export const ShuMountSchema = z.object({
  mountId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  priceCopper: z.number().int().min(0),
  /** 赶路耗时倍率(万分比): 10000=原速, 6000=原耗时的60% */
  travelTimeMultiplierBp: z.number().int().min(1000).max(10000),
  iconId: z.string().min(1),
});

export const ShuBlacksmithOfferSchema = z.object({
  offerId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  slot: z.enum(['weapon', 'body']),
  itemId: z.string().min(1),
  material: z.string().nullable().optional(),
  craft: z.string().nullable().optional(),
  shaft: z.string().nullable().optional(),
  upgrade: z.string().nullable().optional(),
  rarity: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).default(1),
  priceCopper: z.number().int().min(0),
});

export const WildernessDropEntrySchema = z.object({
  materialId: z.string().min(1),
  minQty: z.number().int().min(1),
  maxQty: z.number().int().min(1),
  /** 掉落概率万分比 (10000 = 100%) */
  chanceBp: z.number().int().min(0).max(10000),
});

export const ShuWildernessTargetSchema = z.object({
  targetId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  kind: z.enum(['beast', 'resource']),
  level: z.number().int().min(1).max(100),
  classId: z.enum(['CLASS_A', 'CLASS_B', 'CLASS_C', 'CLASS_D', 'CLASS_E']),
  avatarId: z.string().min(1),
  staminaCostSec: z.number().int().min(0),
  isPassive: z.boolean(),
  maxPlayerActions: z.number().int().min(1).max(100),
  hp: z.number().int().min(1),
  attributes: BaseAttributesSchema,
  weaponId: z.string().min(1),
  weaponMaterial: z.string().nullable().optional(),
  armorId: z.string().min(1),
  armorUpgrade: z.string().nullable().optional(),
  rewards: z.object({
    xp: z.number().int().min(0),
    copper: z.number().int().min(0),
    materials: z.array(WildernessDropEntrySchema),
  }),
});

export const ShuConnectedRouteSchema = z.object({
  targetId: z.string().min(1),
  baseTravelSec: z.number().int().min(1),
});

export const ShuLocationSchema = z.object({
  locationId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  nodeType: z.enum(['settlement', 'wilderness']),
  enabled: z.boolean().default(true),
  /** 0 ~ 1000 归一化画布坐标 */
  x: z.number().min(0).max(1000),
  y: z.number().min(0).max(1000),
  services: z.array(z.enum(['inn', 'market', 'stable', 'blacksmith', 'wilderness'])),
  wildernessTargetIds: z.array(z.string()).default([]),
  connectedRoutes: z.array(ShuConnectedRouteSchema),
});

export const ShuWorldConfigSchema = z.object({
  configVersion: z.number().int().min(1).default(1),
  defaultStartLocationId: z.string().min(1),
  initialTravelTalismans: z.number().int().min(0).max(9999),
  materials: z.array(ShuMaterialSchema),
  mounts: z.array(ShuMountSchema),
  blacksmithCatalog: z.array(ShuBlacksmithOfferSchema),
  wildernessTargets: z.array(ShuWildernessTargetSchema),
  locations: z.array(ShuLocationSchema).min(1),
});

export type ShuMaterialConfig = z.infer<typeof ShuMaterialSchema>;
export type ShuMountConfig = z.infer<typeof ShuMountSchema>;
export type ShuBlacksmithOfferConfig = z.infer<typeof ShuBlacksmithOfferSchema>;
export type ShuWildernessTargetConfig = z.infer<typeof ShuWildernessTargetSchema>;
export type ShuLocationConfig = z.infer<typeof ShuLocationSchema>;
export type ShuWorldConfig = z.infer<typeof ShuWorldConfigSchema>;

function resolveDefaultDataPath(): string {
  const candidates = [
    path.resolve(__dirname, '../data/shu_world_data.json'),
    path.resolve(process.cwd(), 'src/data/shu_world_data.json'),
    path.resolve(process.cwd(), 'dist/data/shu_world_data.json'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

function loadDefaultConfigFromDisk(): ShuWorldConfig {
  const filePath = resolveDefaultDataPath();
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const parsed = ShuWorldConfigSchema.parse(raw);
  return parsed;
}

let activeConfig: ShuWorldConfig = loadDefaultConfigFromDisk();
let configSource: 'default_json' | 'supabase' = 'default_json';

export function getShuWorldConfig(): ShuWorldConfig {
  return activeConfig;
}

export function getShuWorldConfigSource(): 'default_json' | 'supabase' {
  return configSource;
}

/**
 * 强校验配置完整性：
 * 1. Schema 格式合法
 * 2. 禁止删除已存在的地点（只允许 enabled: false 停用）
 * 3. 所有道路指向、野外目标、掉落材料、装备 ID 引用完整
 * 4. 默认出生点必须存在且处于启用状态
 */
export function validateShuWorldConfig(
  rawInput: unknown,
  existingConfig?: ShuWorldConfig,
): { ok: true; data: ShuWorldConfig } | { ok: false; errors: string[] } {
  const parsed = ShuWorldConfigSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }

  const cfg = parsed.data;
  const errors: string[] = [];

  const locationMap = new Map<string, ShuLocationConfig>();
  for (const loc of cfg.locations) {
    if (locationMap.has(loc.locationId)) {
      errors.push(`重复的地点 ID: ${loc.locationId}`);
    }
    locationMap.set(loc.locationId, loc);
  }

  // 禁止删除已有地点（只允许停用 enabled: false）
  if (existingConfig) {
    for (const oldLoc of existingConfig.locations) {
      if (!locationMap.has(oldLoc.locationId)) {
        errors.push(`禁止直接删除已有地点「${oldLoc.locationId}」，请将 enabled 设为 false 停用。`);
      }
    }
  }

  // 默认出生点必须存在且启用
  const startLoc = locationMap.get(cfg.defaultStartLocationId);
  if (!startLoc) {
    errors.push(`默认出生点 ${cfg.defaultStartLocationId} 不存在于 locations 中`);
  } else if (!startLoc.enabled) {
    errors.push(`默认出生点 ${cfg.defaultStartLocationId} 不能被停用`);
  }

  // 材料 ID 唯一性
  const materialIds = new Set<string>();
  for (const mat of cfg.materials) {
    if (materialIds.has(mat.materialId)) {
      errors.push(`重复的材料 ID: ${mat.materialId}`);
    }
    materialIds.add(mat.materialId);
  }

  // 坐骑 ID 唯一性
  const mountIds = new Set<string>();
  for (const m of cfg.mounts) {
    if (mountIds.has(m.mountId)) {
      errors.push(`重复的坐骑 ID: ${m.mountId}`);
    }
    mountIds.add(m.mountId);
  }

  // 铁匠铺商品引用校验
  const weaponIdSet = new Set(baseWeapons.map((w) => w.id));
  const armorIdSet = new Set(armors.map((a) => a.id));
  const offerIds = new Set<string>();
  for (const offer of cfg.blacksmithCatalog) {
    if (offerIds.has(offer.offerId)) {
      errors.push(`重复的铁匠铺商品 ID: ${offer.offerId}`);
    }
    offerIds.add(offer.offerId);
    if (offer.slot === 'weapon' && !weaponIdSet.has(offer.itemId)) {
      errors.push(`铁匠铺商品 ${offer.offerId} 引用了不存在的武器 itemId: ${offer.itemId}`);
    }
    if (offer.slot === 'body' && !armorIdSet.has(offer.itemId)) {
      errors.push(`铁匠铺商品 ${offer.offerId} 引用了不存在的甲胄 itemId: ${offer.itemId}`);
    }
  }

  // 野外目标引用校验
  const targetIds = new Set<string>();
  for (const t of cfg.wildernessTargets) {
    if (targetIds.has(t.targetId)) {
      errors.push(`重复的野外目标 ID: ${t.targetId}`);
    }
    targetIds.add(t.targetId);
    if (!weaponIdSet.has(t.weaponId)) {
      errors.push(`野外目标 ${t.targetId} 引用了不存在的武器 weaponId: ${t.weaponId}`);
    }
    if (!armorIdSet.has(t.armorId)) {
      errors.push(`野外目标 ${t.targetId} 引用了不存在的甲胄 armorId: ${t.armorId}`);
    }
    for (const drop of t.rewards.materials) {
      if (!materialIds.has(drop.materialId)) {
        errors.push(`野外目标 ${t.targetId} 掉落引用了不存在的材料 materialId: ${drop.materialId}`);
      }
      if (drop.minQty > drop.maxQty) {
        errors.push(`野外目标 ${t.targetId} 掉落 ${drop.materialId} 的 minQty 大于 maxQty`);
      }
    }
  }

  // 地点连通道路与野外目标挂载校验
  for (const loc of cfg.locations) {
    for (const route of loc.connectedRoutes) {
      if (route.targetId === loc.locationId) {
        errors.push(`地点 ${loc.locationId} 的道路不能指向自身`);
      } else if (!locationMap.has(route.targetId)) {
        errors.push(`地点 ${loc.locationId} 的道路指向了不存在的地点: ${route.targetId}`);
      }
    }
    for (const tid of loc.wildernessTargetIds) {
      if (!targetIds.has(tid)) {
        errors.push(`地点 ${loc.locationId} 挂载了不存在的野外目标: ${tid}`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, data: cfg };
}

/**
 * 服务启动时初始化：优先从 Supabase world_state(id='shu_world_config') 加载，
 * 若无记录或环境无库则回退使用本地默认 JSON。
 */
export async function initShuWorldConfig(): Promise<ShuWorldConfig> {
  try {
    const supabaseAdmin = await getSupabaseAdminIfConfigured();
    if (supabaseAdmin) {
      const { data, error } = await supabaseAdmin
        .from('world_state')
        .select('world_state')
        .eq('id', SHU_WORLD_CONFIG_ROW_ID)
        .single();

      if (!error && data?.world_state) {
        const checked = validateShuWorldConfig(data.world_state);
        if (checked.ok) {
          activeConfig = checked.data;
          configSource = 'supabase';
          console.log(`[SHU_WORLD] ✅ Loaded hot config from Supabase (v${activeConfig.configVersion}, ${activeConfig.locations.length} locations)`);
          return activeConfig;
        } else {
          console.warn('[SHU_WORLD] ⚠️ Supabase config failed validation, falling back to default JSON:', checked.errors);
        }
      }
    }
  } catch (err) {
    console.warn('[SHU_WORLD] ⚠️ Could not read Supabase config on startup, using default JSON:', err instanceof Error ? err.message : err);
  }

  activeConfig = loadDefaultConfigFromDisk();
  configSource = 'default_json';
  return activeConfig;
}

/**
 * 热保存配置：
 * 1. 先原子校验（包含禁止删除地点 & 全引用完整性）
 * 2. 持久化到 Supabase（保证重部署不覆盖）
 * 3. 更新内存配置（立即生效）
 */
export async function saveShuWorldConfig(
  rawInput: unknown,
  options?: { persistToDb?: boolean; persistToDisk?: boolean },
): Promise<{ ok: true; data: ShuWorldConfig; persistedToDb: boolean } | { ok: false; errors: string[] }> {
  const checked = validateShuWorldConfig(rawInput, activeConfig);
  if (!checked.ok) {
    return checked;
  }

  const nextConfig: ShuWorldConfig = {
    ...checked.data,
    configVersion: (activeConfig.configVersion || 1) + 1,
  };

  let persistedToDb = false;
  if (options?.persistToDb !== false) {
    try {
      const supabaseAdmin = await getSupabaseAdminIfConfigured();
      if (supabaseAdmin) {
        const { error } = await supabaseAdmin
          .from('world_state')
          .upsert(
            {
              id: SHU_WORLD_CONFIG_ROW_ID,
              world_state: nextConfig,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'id' },
          );
        if (!error) {
          persistedToDb = true;
          configSource = 'supabase';
        } else {
          console.warn('[SHU_WORLD] ⚠️ Failed to persist config to Supabase:', error.message);
        }
      }
    } catch (err) {
      console.warn('[SHU_WORLD] ⚠️ Supabase persist exception:', err instanceof Error ? err.message : err);
    }
  }

  if (options?.persistToDisk) {
    try {
      const diskPath = resolveDefaultDataPath();
      fs.writeFileSync(diskPath, JSON.stringify(nextConfig, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[SHU_WORLD] ⚠️ Disk write skipped:', err instanceof Error ? err.message : err);
    }
  }

  activeConfig = nextConfig;
  return { ok: true, data: activeConfig, persistedToDb };
}

/** 仅供测试使用的重置函数 */
export function resetShuWorldConfigForTest(custom?: ShuWorldConfig): void {
  activeConfig = custom ? structuredClone(custom) : loadDefaultConfigFromDisk();
  configSource = 'default_json';
}
