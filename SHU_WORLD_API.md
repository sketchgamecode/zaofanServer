# 《蜀中行旅》MVP 服务端接口接入文档

> 供 Unity 客户端 / Client Agent 直接接入使用。  
> 所有业务接口统一通过 `POST /api/action` 调用，请求体格式：`{ "action": "<ACTION_NAME>", "payload": { ... } }`。

---

## 一、 核心约定

### 1. 串行锁 + 持久化幂等（`operationId`）
* 服务端同时具备 **`playerLock`（单玩家并发互斥锁）** 与 **持久化幂等缓存（`state.meta.idempotencyCache`，随 `GameState` 原子写入 Supabase，保留最近 50 条）**。
* 所有写操作（出发、神行符瞬达、买马、铁匠铺买卖、野外战斗/采集、客栈饮酒、市集买卖）均支持在 `payload` 中传入稳定字符串 `operationId`：
  * 同一次用户操作若因网络超时重试，**沿用同一个 `operationId`**；
  * 服务端识别后**直接返回首次执行的成功响应**，绝不重复扣铜钱、扣神行符、扣体力或重复发奖；
  * 若将同一 `operationId` 误用于不同的 `action`，返回错误码 `OPERATION_ID_CONFLICT`。

### 2. 全量权威快照 vs 展示增量（防重复累加）
* 所有 `WORLD_*` 响应都在 `data.snapshots` 中返回**完整权威快照**：
  * `snapshots.worldState`: `{ currentLocationId, travel, visitedLocationIds, mount, serverTime }`
  * `snapshots.resources`: `{ copper, tokens, hourglasses, prestige, travelTalismans, thirstSecRemaining }`
  * `snapshots.materials`: `Array<{ materialId: string, quantity: number }>`（Unity `JsonUtility` 友好的数组格式，按 `materialId` 排序，仅含数量 > 0 的材料；服务端内部仍以字典存储）
  * `snapshots.inventoryItems`: `EquipmentItem[]`（完整背包装备列表快照，客户端可直接整体覆盖本地背包，无需按实例 ID 做增量去重合并）
  * `snapshots.inventoryCount`: 当前背包装备总数（与 `inventoryItems.length` 一致）
  * `snapshots.playerSummary`: `{ level, exp }`
* `rewards` / `sold` / `copperSpent` / `purchasedItem` 仅用于弹窗与飘字展示；**客户端状态同步直接用 `snapshots` 覆盖本地状态，并结合外层 `stateRevision` 判断新旧顺序**。
* 持久化幂等缓存中的 `stateRevision` 在落库前与本次实际提交后的 `stateRevision` 同步，确保首次响应、数据库状态与幂等重试响应三者版本号完全一致，不会发生版本号倒退。

### 3. 战斗与采集统一时间线协议
* `WORLD_WILDERNESS_ENGAGE` 100% 沿用擂台的三才 2.0 时间线协议：`battleResult.timelineSchemaVersion (1) + initialState + timelineEvents`。
* 通过顶层 `battleContext` 区分结算表现：
  * `'ARENA'`：擂台（霸气、排名）
  * `'WILDERNESS_COMBAT'`：野外战斗（`outcome: 'VICTORY' | 'DEFEAT'`，含 `returnLocationId`，无霸气/排名字段）
  * `'WILDERNESS_GATHERING'`：采集挑战（`outcome: 'GATHER_SUCCESS' | 'GATHER_TIMEOUT'`，`endReason: 'KNOCKOUT' | 'TIMEOUT'`，`playerActionsUsed / maxPlayerActions`，无霸气/排名字段）
* 采集回合定义：**每次玩家行动机会计 1 次**（攻击、蓄力、调息、跳过均计入；连击/副手不额外计数）。第 N 次内打空血量先判 `GATHER_SUCCESS`，否则判 `GATHER_TIMEOUT`。
* 被动目标（`isPassive: true`）：跳过敌方行动，不触发闪避/格挡/弹反/震慑/破绽；玩家自身暴击与连击正常生效；玩家自身未命中仅记录 `ACTION_MISS`（失手），不记录 `DEF_DODGE`。

### 4. 在地服务鉴权与坐标系
* 坐标系：地点 `x, y` 为 `0 ~ 1000` 归一化画布坐标。
* 复用旧接口已接入位置鉴权：
  * `TAVERN_DRINK`：需位于含 `inn` 服务的据点（成都府、元通古镇）且未赶路。
  * `REFRESH_BLACKMARKET` / `BUY_ITEM` / `BUY_AND_EQUIP_ITEM` / `SELL_ITEM`：需位于含 `market` 服务的据点（成都府）且未赶路。
  * `EQUIP_ITEM` / `UNEQUIP_ITEM` / `UPGRADE_ATTRIBUTE`：个人整备，赶路中照常可用。
* 赶路倒计时归零时，客户端请求 `WORLD_GET_MAP` 由服务端权威确认抵达，不自行宣布抵达。

---

## 二、 请求与响应样例

### 1. `WORLD_GET_MAP`（获取地图、自动结算自然抵达）
**请求：**
```json
{ "action": "WORLD_GET_MAP", "payload": {} }
```
**响应：**
```json
{
  "ok": true,
  "action": "WORLD_GET_MAP",
  "serverTime": 1760000000000,
  "stateRevision": 1,
  "data": {
    "configVersion": 1,
    "locations": [
      {
        "locationId": "chengdu_fu",
        "name": "成都府",
        "description": "天府之国中枢大城...",
        "nodeType": "settlement",
        "enabled": true,
        "x": 580,
        "y": 460,
        "services": ["inn", "market"],
        "serviceAvailability": [
          { "service": "inn", "available": true },
          { "service": "market", "available": true }
        ],
        "isPlayerHere": true,
        "visited": true,
        "connectedRoutes": [
          { "targetId": "longquan_yi", "baseTravelSec": 60, "actualTravelSec": 60 },
          { "targetId": "yuantong_town", "baseTravelSec": 60, "actualTravelSec": 60 }
        ]
      }
    ],
    "snapshots": {
      "worldState": {
        "currentLocationId": "chengdu_fu",
        "travel": null,
        "visitedLocationIds": ["chengdu_fu"],
        "mount": { "mountId": null, "timeMultiplierBp": 10000, "expiresAt": null },
        "serverTime": 1760000000000
      },
      "resources": {
        "copper": 5000,
        "tokens": 60,
        "hourglasses": 50,
        "prestige": 0,
        "travelTalismans": 10,
        "thirstSecRemaining": 6000
      },
      "materials": [
        { "materialId": "qingcheng_ore", "quantity": 2 }
      ],
      "inventoryItems": [
        { "id": "eq_weapon_...", "name": "制式横刀", "slot": "weapon", "itemId": "dao_hengdao" }
      ],
      "inventoryCount": 4,
      "playerSummary": { "level": 1, "exp": 0 }
    }
  }
}
```

### 2. `WORLD_GET_LOCATION_DETAIL`（远程查看任意地点详情与敌情）
**请求：**
```json
{ "action": "WORLD_GET_LOCATION_DETAIL", "payload": { "locationId": "qingcheng_back_mountain" } }
```
**响应摘要：**
* 返回 `location`（含 `isPlayerHere`、`serviceAvailability` 及不可用原因 `NOT_AT_LOCATION` / `TRAVELING` / `LOCATION_DISABLED`）
* 若含 `stable` 附带 `mounts`；若含 `blacksmith` 附带 `blacksmithCatalog` 与 `materialsCatalog`；若含 `wilderness` 附带 `wildernessTargets`（含 `kind`, `isPassive`, `maxPlayerActions`, `hp`, `armorRating`, `dodgePreview`, `rewardsPreview`）。

### 3. `WORLD_TRAVEL_START`（单段相邻道路出发）
**请求（普通出发，默认 `useTalisman: false`）：**
```json
{
  "action": "WORLD_TRAVEL_START",
  "payload": {
    "targetLocationId": "longquan_yi",
    "useTalisman": false,
    "operationId": "op_travel_001"
  }
}
```
**响应：**
```json
{
  "ok": true,
  "action": "WORLD_TRAVEL_START",
  "serverTime": 1760000000000,
  "stateRevision": 2,
  "data": {
    "arrivedImmediately": false,
    "talismanConsumed": false,
    "fromLocationId": "chengdu_fu",
    "toLocationId": "longquan_yi",
    "durationSec": 60,
    "snapshots": {
      "worldState": {
        "currentLocationId": "chengdu_fu",
        "travel": {
          "fromLocationId": "chengdu_fu",
          "toLocationId": "longquan_yi",
          "departAt": 1760000000000,
          "arriveAt": 1760000060000,
          "durationSec": 60
        },
        "visitedLocationIds": ["chengdu_fu"],
        "mount": { "mountId": null, "timeMultiplierBp": 10000, "expiresAt": null },
        "serverTime": 1760000000000
      },
      "resources": { "copper": 5000, "tokens": 60, "hourglasses": 50, "prestige": 0, "travelTalismans": 10, "thirstSecRemaining": 6000 },
      "materials": [
        { "materialId": "qingcheng_ore", "quantity": 2 }
      ],
      "inventoryItems": [
        { "id": "eq_weapon_...", "name": "制式横刀", "slot": "weapon", "itemId": "dao_hengdao" }
      ],
      "inventoryCount": 4,
      "playerSummary": { "level": 1, "exp": 0 }
    }
  }
}
```

### 4. `WORLD_TRAVEL_INSTANT_ARRIVE`（途中用神行符瞬达 + 幂等重试样例）
**首次请求：**
```json
{ "action": "WORLD_TRAVEL_INSTANT_ARRIVE", "payload": { "operationId": "op_instant_001" } }
```
**首次响应（途中未自然抵达，消耗 1 张符）：**
```json
{
  "ok": true,
  "action": "WORLD_TRAVEL_INSTANT_ARRIVE",
  "serverTime": 1760000030000,
  "stateRevision": 3,
  "data": {
    "arrived": true,
    "talismanConsumed": true,
    "reason": "TALISMAN_USED",
    "arrivedLocationId": "longquan_yi",
    "snapshots": {
      "worldState": { "currentLocationId": "longquan_yi", "travel": null, "visitedLocationIds": ["chengdu_fu", "longquan_yi"], "mount": { "mountId": null, "timeMultiplierBp": 10000, "expiresAt": null }, "serverTime": 1760000030000 },
      "resources": { "copper": 5000, "tokens": 60, "hourglasses": 50, "prestige": 0, "travelTalismans": 9, "thirstSecRemaining": 6000 },
      "materials": [
        { "materialId": "qingcheng_ore", "quantity": 2 }
      ],
      "inventoryItems": [
        { "id": "eq_weapon_...", "name": "制式横刀", "slot": "weapon", "itemId": "dao_hengdao" }
      ],
      "inventoryCount": 4,
      "playerSummary": { "level": 1, "exp": 0 }
    }
  }
}
```
**网络超时后客户端携带同一 `operationId: "op_instant_001"` 重试：**
* 服务端命中持久化幂等缓存，**直接原样返回上方首次响应**，`travelTalismans` 仍为 `9`，不会二次扣符，也不会报 `NOT_TRAVELING`。
* 若玩家点击瞬达时服务端时间已 `>= arriveAt`，返回 `"talismanConsumed": false, "reason": "ALREADY_ARRIVED_NATURALLY"`，同样不扣符。

### 5. `WORLD_MOUNT_BUY`（龙泉驿买马）
**请求：**
```json
{ "action": "WORLD_MOUNT_BUY", "payload": { "mountId": "mount_longquan_steed", "operationId": "op_mount_001" } }
```
**响应：** 返回 `purchasedMount`、`copperSpent` 及最新 `snapshots`（`worldState.mount` 已更新）。

### 6. `WORLD_BLACKSMITH_GET` / `WORLD_BLACKSMITH_BUY` / `WORLD_BLACKSMITH_SELL_MATERIAL`（元通古镇铁匠铺）
* 购买特色装备：`{ "action": "WORLD_BLACKSMITH_BUY", "payload": { "offerId": "yt_chui_guduo", "operationId": "op_bs_001" } }` -> 返回 `purchasedItem`、`copperSpent`、`snapshots`。
* 出售材料：`{ "action": "WORLD_BLACKSMITH_SELL_MATERIAL", "payload": { "materialId": "qingcheng_ore", "quantity": 2, "operationId": "op_sell_001" } }`（`materialId: "ALL"` 可一键全卖，`quantity` 省略或 `"all"` 卖该材料全部）-> 返回 `sold`、`totalCopperEarned`、`snapshots`。

### 7. `WORLD_WILDERNESS_ENGAGE`（青城后山野外战斗 / 采集挑战）
**请求：**
```json
{ "action": "WORLD_WILDERNESS_ENGAGE", "payload": { "targetId": "qingcheng_ore", "operationId": "op_wild_001" } }
```
**响应（采集成功 / 超时示例）：**
```json
{
  "ok": true,
  "action": "WORLD_WILDERNESS_ENGAGE",
  "serverTime": 1760000100000,
  "stateRevision": 6,
  "data": {
    "battleContext": "WILDERNESS_GATHERING",
    "returnLocationId": "qingcheng_back_mountain",
    "target": {
      "targetId": "qingcheng_ore",
      "name": "青城寒铁矿脉",
      "kind": "resource",
      "level": 4,
      "avatarId": "resource_qingcheng_ore",
      "isPassive": true,
      "maxPlayerActions": 10
    },
    "outcome": "GATHER_SUCCESS",
    "endReason": "KNOCKOUT",
    "playerActionsUsed": 6,
    "maxPlayerActions": 10,
    "staminaSpentSec": 90,
    "rewards": {
      "xp": 16,
      "copper": 8,
      "materials": [{ "materialId": "qingcheng_ore", "name": "青城寒铁矿", "quantity": 2 }]
    },
    "battleResult": {
      "schemaVersion": 2,
      "timelineSchemaVersion": 1,
      "initialState": { "...": "与擂台完全一致" },
      "timelineEvents": [ "...与擂台完全一致..." ],
      "endedBy": "KNOCKOUT",
      "playerActionsUsed": 6,
      "maxPlayerActions": 10
    },
    "snapshots": { "...全量最新状态..." }
  }
}
```
*(若 10 次行动机会内未敲碎，返回 `"outcome": "GATHER_TIMEOUT", "endReason": "TIMEOUT", "rewards": { "xp": 0, "copper": 0, "materials": [] }`。)*

---

## 三、 错误码清单

| 错误码 (`errorCode`) | 触发场景 |
| :--- | :--- |
| `LOCATION_NOT_FOUND` | 地点 ID 不存在 |
| `LOCATION_DISABLED` | 目的地或当前地点已被后台停用 (`enabled: false`) |
| `LOCATION_SERVICE_UNAVAILABLE` | 当前所在地点不提供该服务（如在成都府调买马、在龙泉驿调黑市） |
| `NOT_AT_LOCATION` | 未处于操作要求的地点 |
| `TRAVEL_IN_PROGRESS` | 正在赶路途中，尝试重复出发或调用在地服务 |
| `NOT_TRAVELING` | 未在赶路时调用 `WORLD_TRAVEL_INSTANT_ARRIVE` |
| `ROUTE_NOT_CONNECTED` | 目的地与当前地点无直接相邻道路（首版仅允许单段出发） |
| `ALREADY_AT_LOCATION` | 出发目的地与当前所在地点相同 |
| `NOT_ENOUGH_TRAVEL_TALISMANS` | 神行符数量不足 |
| `MOUNT_NOT_FOUND` | 坐骑 ID 不存在 |
| `MOUNT_ALREADY_OWNED` | 已拥有并骑乘该坐骑 |
| `BLACKSMITH_OFFER_NOT_FOUND` | 铁匠铺商品 ID 不存在 |
| `MATERIAL_NOT_FOUND` | 材料 ID 不存在 |
| `NOT_ENOUGH_MATERIAL` | 材料袋中对应材料不足或为空 |
| `INVALID_QUANTITY` | 出售数量非正整数 |
| `WILDERNESS_TARGET_NOT_FOUND` | 野外目标 ID 不存在 |
| `WILDERNESS_TARGET_NOT_IN_LOCATION` | 该野外目标不在当前野外地点 |
| `NOT_ENOUGH_THIRST` | 体力（精力秒数）不足 |
| `NOT_ENOUGH_COPPER` | 铜钱不足 |
| `INVENTORY_FULL` | 背包装备格已满 |
| `OPERATION_ID_CONFLICT` | 同一 `operationId` 被重复用于不同的 `action` |

---

## 四、 热配置后台地址

* **可视化热配置页面**：`GET /debug/shu-world`
* **配置读写 API**：`GET /api/debug/config/shu-world`、`POST /api/debug/config/shu-world`（原子校验、禁止删除已有地点、持久化到 Supabase `world_state(id='shu_world_config')` 防重部署覆盖）
* **手动给捐赠玩家增发神行符**：`POST /api/debug/player/:id/resources` 支持传入 `{ "travelTalismans": 50 }`
