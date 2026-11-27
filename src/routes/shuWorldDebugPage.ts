export function renderShuWorldDebugHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>蜀中行旅 · 在线热配置后台</title>
  <style>
    :root {
      --bg: #0b0f19;
      --card: #151d30;
      --border: #232f48;
      --accent: #f59e0b;
      --accent-hover: #d97706;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --ok: #10b981;
      --danger: #ef4444;
      --cyan: #06b6d4;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 20px; line-height: 1.5; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 16px; flex-wrap: wrap; gap: 10px; }
    .header h1 { font-size: 20px; color: var(--accent); }
    .subtitle { font-size: 12px; color: var(--muted); }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
    .tab-btn { background: #182238; color: var(--muted); border: 1px solid var(--border); padding: 8px 14px; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 13px; }
    .tab-btn.active { background: var(--accent); color: #000; border-color: var(--accent); }
    .panel { display: none; }
    .panel.active { display: block; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 16px; }
    .card-title { font-size: 15px; font-weight: 600; color: var(--accent); margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
    .field { margin-bottom: 10px; }
    .field label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
    input, select, textarea { width: 100%; background: #0f1523; border: 1px solid var(--border); color: var(--text); border-radius: 4px; padding: 7px 9px; font-size: 13px; }
    textarea { font-family: Consolas, Monaco, monospace; resize: vertical; }
    .btn { background: var(--accent); color: #000; border: none; border-radius: 4px; padding: 8px 14px; font-weight: 600; cursor: pointer; font-size: 13px; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
    .btn:hover { background: var(--accent-hover); }
    .btn-secondary { background: #2d3748; color: #fff; }
    .btn-ok { background: var(--ok); color: #000; }
    .btn-cyan { background: var(--cyan); color: #000; }
    .btn-danger { background: var(--danger); color: #fff; }
    .btn-sm { padding: 4px 10px; font-size: 12px; }
    .item-box { background: #0f1523; border: 1px solid var(--border); border-radius: 6px; padding: 12px; margin-bottom: 12px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; background: rgba(245,158,11,0.18); color: var(--accent); }
    .badge-ok { background: rgba(16,185,129,0.2); color: var(--ok); }
    .badge-off { background: rgba(239,68,68,0.2); color: var(--danger); }
    .error-box { background: rgba(239,68,68,0.15); border: 1px solid var(--danger); color: #fecaca; padding: 12px; border-radius: 6px; margin-bottom: 14px; display: none; font-size: 13px; }
    .toast { position: fixed; bottom: 20px; right: 20px; background: var(--card); border: 1px solid var(--accent); padding: 12px 18px; border-radius: 6px; display: none; z-index: 9999; font-size: 13px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>🗺️ 蜀中行旅 · 在线热配置后台</h1>
      <div class="subtitle" id="metaInfo">正在加载配置...</div>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <a href="/debug" class="btn btn-secondary">⬅️ 返回总控制台</a>
      <button class="btn btn-secondary" onclick="loadConfig()">🔄 重新读取</button>
      <button class="btn btn-ok" onclick="saveConfig()">💾 校验并保存热生效</button>
    </div>
  </div>

  <div id="errorBox" class="error-box"></div>

  <div class="tabs">
    <button class="tab-btn active" onclick="switchTab('locations', this)">📍 地点与路网</button>
    <button class="tab-btn" onclick="switchTab('targets', this)">🐗 野外敌人 / 采集物</button>
    <button class="tab-btn" onclick="switchTab('mounts', this)">🐎 龙泉驿坐骑</button>
    <button class="tab-btn" onclick="switchTab('blacksmith', this)">🔨 元通铁匠铺与材料</button>
    <button class="tab-btn" onclick="switchTab('global', this)">⚙️ 全局参数</button>
    <button class="tab-btn" onclick="switchTab('raw', this)">📋 完整 JSON</button>
  </div>

  <div id="panel-locations" class="panel active">
    <div class="card">
      <div class="card-title">
        <span>📍 据点与野外节点（注：已有地点仅允许停用 enabled=false，禁止直接删除）</span>
        <button class="btn btn-cyan btn-sm" onclick="addLocation()">➕ 新增地点</button>
      </div>
      <div id="locationsList"></div>
    </div>
  </div>

  <div id="panel-targets" class="panel">
    <div class="card">
      <div class="card-title">
        <span>🐗 野外敌人与采集目标（统一走三才 2.0 战斗时间线）</span>
        <button class="btn btn-cyan btn-sm" onclick="addTarget()">➕ 新增目标</button>
      </div>
      <div id="targetsList"></div>
    </div>
  </div>

  <div id="panel-mounts" class="panel">
    <div class="card">
      <div class="card-title">
        <span>🐎 龙泉驿马市坐骑（travelTimeMultiplierBp: 10000=原速, 5000=耗时减半）</span>
        <button class="btn btn-cyan btn-sm" onclick="addMount()">➕ 新增坐骑</button>
      </div>
      <div id="mountsList"></div>
    </div>
  </div>

  <div id="panel-blacksmith" class="panel">
    <div class="card">
      <div class="card-title">
        <span>🪨 材料目录与收购价</span>
        <button class="btn btn-cyan btn-sm" onclick="addMaterial()">➕ 新增材料</button>
      </div>
      <div id="materialsList"></div>
    </div>
    <div class="card">
      <div class="card-title">
        <span>🔨 元通铁匠铺特色装备货架</span>
        <button class="btn btn-cyan btn-sm" onclick="addBlacksmithOffer()">➕ 新增商品</button>
      </div>
      <div id="blacksmithList"></div>
    </div>
  </div>

  <div id="panel-global" class="panel">
    <div class="card">
      <div class="card-title">⚙️ 蜀中行旅全局参数</div>
      <div class="grid-2">
        <div class="field">
          <label>默认出生点 (defaultStartLocationId)</label>
          <input id="gStartLoc" oninput="cfg.defaultStartLocationId = this.value.trim()" />
        </div>
        <div class="field">
          <label>创角初始赠送神行符数量 (initialTravelTalismans)</label>
          <input type="number" id="gInitTalismans" oninput="cfg.initialTravelTalismans = Number(this.value) || 0" />
        </div>
      </div>
    </div>
  </div>

  <div id="panel-raw" class="panel">
    <div class="card">
      <div class="card-title">
        <span>📋 完整配置 JSON（编辑后可点击“从 JSON 应用”或直接保存）</span>
        <button class="btn btn-secondary btn-sm" onclick="applyRawJson()">应用 JSON 到表单</button>
      </div>
      <textarea id="rawJson" rows="24"></textarea>
    </div>
  </div>

  <div id="toast" class="toast"></div>

  <script>
    let cfg = null;

    function toast(msg, isErr = false) {
      const el = document.getElementById('toast');
      el.innerText = msg;
      el.style.borderColor = isErr ? 'var(--danger)' : 'var(--ok)';
      el.style.display = 'block';
      setTimeout(() => { el.style.display = 'none'; }, 3500);
    }

    function showErrors(errors) {
      const box = document.getElementById('errorBox');
      if (!errors || !errors.length) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      box.style.display = 'block';
      box.innerHTML = '<strong>❌ 校验未通过（本次修改未生效）：</strong><ul style="margin-left:18px;margin-top:6px;">' +
        errors.map(e => '<li>' + escapeHtml(e) + '</li>').join('') + '</ul>';
    }

    function escapeHtml(s) {
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function switchTab(name, btn) {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('panel-' + name).classList.add('active');
      if (name === 'raw') {
        document.getElementById('rawJson').value = JSON.stringify(cfg, null, 2);
      }
    }

    async function loadConfig() {
      showErrors([]);
      const res = await fetch('/api/debug/config/shu-world');
      const json = await res.json();
      if (!json.ok) {
        toast('读取失败: ' + (json.error || '未知错误'), true);
        return;
      }
      cfg = json.data;
      document.getElementById('metaInfo').innerText =
        '配置版本 v' + cfg.configVersion + ' · 数据源: ' + json.source +
        ' · 地点 ' + cfg.locations.length + ' 个 · 野外目标 ' + cfg.wildernessTargets.length + ' 个';
      renderAll();
      toast('已加载最新配置');
    }

    function renderAll() {
      document.getElementById('gStartLoc').value = cfg.defaultStartLocationId || '';
      document.getElementById('gInitTalismans').value = cfg.initialTravelTalismans ?? 10;
      document.getElementById('rawJson').value = JSON.stringify(cfg, null, 2);
      renderLocations();
      renderTargets();
      renderMounts();
      renderBlacksmith();
    }

    function renderLocations() {
      const container = document.getElementById('locationsList');
      container.innerHTML = cfg.locations.map((loc, idx) => {
        const routesStr = (loc.connectedRoutes || []).map(r => r.targetId + ':' + r.baseTravelSec).join(', ');
        const servicesStr = (loc.services || []).join(', ');
        const targetsStr = (loc.wildernessTargetIds || []).join(', ');
        return \`
          <div class="item-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <div>
                <span class="badge">\${escapeHtml(loc.locationId)}</span>
                <span class="badge \${loc.enabled ? 'badge-ok' : 'badge-off'}">\${loc.enabled ? '已启用' : '已停用'}</span>
              </div>
              <label style="font-size:12px;display:flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" style="width:auto;" \${loc.enabled ? 'checked' : ''} onchange="cfg.locations[\${idx}].enabled = this.checked; renderLocations();" /> 启用此地点
              </label>
            </div>
            <div class="grid-4">
              <div class="field"><label>地点 ID</label><input value="\${escapeHtml(loc.locationId)}" oninput="cfg.locations[\${idx}].locationId = this.value.trim()" /></div>
              <div class="field"><label>名称</label><input value="\${escapeHtml(loc.name)}" oninput="cfg.locations[\${idx}].name = this.value" /></div>
              <div class="field"><label>节点类型</label>
                <select onchange="cfg.locations[\${idx}].nodeType = this.value">
                  <option value="settlement" \${loc.nodeType==='settlement'?'selected':''}>据点 (settlement)</option>
                  <option value="wilderness" \${loc.nodeType==='wilderness'?'selected':''}>野外 (wilderness)</option>
                </select>
              </div>
              <div class="field"><label>坐标 X, Y (0~1000)</label>
                <div style="display:flex;gap:6px;">
                  <input type="number" value="\${loc.x}" oninput="cfg.locations[\${idx}].x = Number(this.value)||0" />
                  <input type="number" value="\${loc.y}" oninput="cfg.locations[\${idx}].y = Number(this.value)||0" />
                </div>
              </div>
            </div>
            <div class="field"><label>风物描述</label><input value="\${escapeHtml(loc.description)}" oninput="cfg.locations[\${idx}].description = this.value" /></div>
            <div class="grid-3">
              <div class="field"><label>挂载服务 (逗号分隔: inn,market,stable,blacksmith,wilderness)</label>
                <input value="\${escapeHtml(servicesStr)}" onchange="cfg.locations[\${idx}].services = this.value.split(',').map(s=>s.trim()).filter(Boolean)" />
              </div>
              <div class="field"><label>连通道路 (格式 targetId:秒数, 逗号分隔)</label>
                <input value="\${escapeHtml(routesStr)}" onchange="cfg.locations[\${idx}].connectedRoutes = this.value.split(',').map(s=>s.trim()).filter(Boolean).map(p=>{const [t,sec]=p.split(':');return {targetId:(t||'').trim(),baseTravelSec:Math.max(1,Number(sec)||60)};})" />
              </div>
              <div class="field"><label>挂载野外目标 ID (逗号分隔)</label>
                <input value="\${escapeHtml(targetsStr)}" onchange="cfg.locations[\${idx}].wildernessTargetIds = this.value.split(',').map(s=>s.trim()).filter(Boolean)" />
              </div>
            </div>
          </div>
        \`;
      }).join('');
    }

    function renderTargets() {
      const container = document.getElementById('targetsList');
      container.innerHTML = cfg.wildernessTargets.map((t, idx) => {
        const dropsStr = (t.rewards.materials || []).map(d => d.materialId + ':' + d.minQty + '-' + d.maxQty + ':' + d.chanceBp).join(', ');
        return \`
          <div class="item-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <div>
                <span class="badge">\${escapeHtml(t.targetId)}</span>
                <span class="badge">\${t.kind === 'resource' ? '采集物' : '野兽/敌人'}</span>
              </div>
              <button class="btn btn-danger btn-sm" onclick="cfg.wildernessTargets.splice(\${idx},1); renderTargets();">删除目标</button>
            </div>
            <div class="grid-4">
              <div class="field"><label>目标 ID</label><input value="\${escapeHtml(t.targetId)}" oninput="cfg.wildernessTargets[\${idx}].targetId = this.value.trim()" /></div>
              <div class="field"><label>名称</label><input value="\${escapeHtml(t.name)}" oninput="cfg.wildernessTargets[\${idx}].name = this.value" /></div>
              <div class="field"><label>类型 (kind)</label>
                <select onchange="cfg.wildernessTargets[\${idx}].kind = this.value; cfg.wildernessTargets[\${idx}].isPassive = (this.value === 'resource'); renderTargets();">
                  <option value="beast" \${t.kind==='beast'?'selected':''}>野兽/敌人 (beast)</option>
                  <option value="resource" \${t.kind==='resource'?'selected':''}>采集物 (resource)</option>
                </select>
              </div>
              <div class="field"><label>被动目标 (0攻无反击无闪避)</label>
                <select onchange="cfg.wildernessTargets[\${idx}].isPassive = (this.value === 'true')">
                  <option value="false" \${!t.isPassive?'selected':''}>否 (主动战斗)</option>
                  <option value="true" \${t.isPassive?'selected':''}>是 (被动采集)</option>
                </select>
              </div>
            </div>
            <div class="field"><label>描述</label><input value="\${escapeHtml(t.description)}" oninput="cfg.wildernessTargets[\${idx}].description = this.value" /></div>
            <div class="grid-4">
              <div class="field"><label>等级</label><input type="number" value="\${t.level}" oninput="cfg.wildernessTargets[\${idx}].level = Number(this.value)||1" /></div>
              <div class="field"><label>生命值 (HP)</label><input type="number" value="\${t.hp}" oninput="cfg.wildernessTargets[\${idx}].hp = Number(this.value)||10" /></div>
              <div class="field"><label>行动机会上限 (maxPlayerActions)</label><input type="number" value="\${t.maxPlayerActions}" oninput="cfg.wildernessTargets[\${idx}].maxPlayerActions = Number(this.value)||10" /></div>
              <div class="field"><label>体力消耗(秒)</label><input type="number" value="\${t.staminaCostSec}" oninput="cfg.wildernessTargets[\${idx}].staminaCostSec = Number(this.value)||0" /></div>
            </div>
            <div class="grid-4">
              <div class="field"><label>武器 ID (weaponId)</label><input value="\${escapeHtml(t.weaponId)}" oninput="cfg.wildernessTargets[\${idx}].weaponId = this.value.trim()" /></div>
              <div class="field"><label>护甲 ID (armorId)</label><input value="\${escapeHtml(t.armorId)}" oninput="cfg.wildernessTargets[\${idx}].armorId = this.value.trim()" /></div>
              <div class="field"><label>经验 / 铜钱奖励</label>
                <div style="display:flex;gap:6px;">
                  <input type="number" value="\${t.rewards.xp}" oninput="cfg.wildernessTargets[\${idx}].rewards.xp = Number(this.value)||0" />
                  <input type="number" value="\${t.rewards.copper}" oninput="cfg.wildernessTargets[\${idx}].rewards.copper = Number(this.value)||0" />
                </div>
              </div>
              <div class="field"><label>材料掉落 (matId:min-max:chanceBp)</label>
                <input value="\${escapeHtml(dropsStr)}" onchange="cfg.wildernessTargets[\${idx}].rewards.materials = this.value.split(',').map(s=>s.trim()).filter(Boolean).map(p=>{const [m,q,c]=p.split(':');const [mn,mx]=(q||'1-1').split('-');return {materialId:(m||'').trim(),minQty:Number(mn)||1,maxQty:Number(mx)||Number(mn)||1,chanceBp:Number(c)||10000};})" />
              </div>
            </div>
          </div>
        \`;
      }).join('');
    }

    function renderMounts() {
      const container = document.getElementById('mountsList');
      container.innerHTML = cfg.mounts.map((m, idx) => \`
        <div class="item-box">
          <div class="grid-4">
            <div class="field"><label>坐骑 ID</label><input value="\${escapeHtml(m.mountId)}" oninput="cfg.mounts[\${idx}].mountId = this.value.trim()" /></div>
            <div class="field"><label>名称</label><input value="\${escapeHtml(m.name)}" oninput="cfg.mounts[\${idx}].name = this.value" /></div>
            <div class="field"><label>铜钱价格</label><input type="number" value="\${m.priceCopper}" oninput="cfg.mounts[\${idx}].priceCopper = Number(this.value)||0" /></div>
            <div class="field"><label>耗时倍率(万分比)</label><input type="number" value="\${m.travelTimeMultiplierBp}" oninput="cfg.mounts[\${idx}].travelTimeMultiplierBp = Number(this.value)||10000" /></div>
          </div>
          <div class="field"><label>描述</label><input value="\${escapeHtml(m.description)}" oninput="cfg.mounts[\${idx}].description = this.value" /></div>
        </div>
      \`).join('');
    }

    function renderBlacksmith() {
      document.getElementById('materialsList').innerHTML = cfg.materials.map((m, idx) => \`
        <div class="item-box">
          <div class="grid-4">
            <div class="field"><label>材料 ID</label><input value="\${escapeHtml(m.materialId)}" oninput="cfg.materials[\${idx}].materialId = this.value.trim()" /></div>
            <div class="field"><label>名称</label><input value="\${escapeHtml(m.name)}" oninput="cfg.materials[\${idx}].name = this.value" /></div>
            <div class="field"><label>收购价(铜钱)</label><input type="number" value="\${m.sellPriceCopper}" oninput="cfg.materials[\${idx}].sellPriceCopper = Number(this.value)||0" /></div>
            <div class="field"><label>图标 ID</label><input value="\${escapeHtml(m.iconId)}" oninput="cfg.materials[\${idx}].iconId = this.value.trim()" /></div>
          </div>
          <div class="field"><label>描述</label><input value="\${escapeHtml(m.description)}" oninput="cfg.materials[\${idx}].description = this.value" /></div>
        </div>
      \`).join('');

      document.getElementById('blacksmithList').innerHTML = cfg.blacksmithCatalog.map((o, idx) => \`
        <div class="item-box">
          <div class="grid-4">
            <div class="field"><label>商品 ID</label><input value="\${escapeHtml(o.offerId)}" oninput="cfg.blacksmithCatalog[\${idx}].offerId = this.value.trim()" /></div>
            <div class="field"><label>名称</label><input value="\${escapeHtml(o.name)}" oninput="cfg.blacksmithCatalog[\${idx}].name = this.value" /></div>
            <div class="field"><label>槽位 / 装备 itemId</label>
              <div style="display:flex;gap:6px;">
                <select onchange="cfg.blacksmithCatalog[\${idx}].slot = this.value">
                  <option value="weapon" \${o.slot==='weapon'?'selected':''}>weapon</option>
                  <option value="body" \${o.slot==='body'?'selected':''}>body</option>
                </select>
                <input value="\${escapeHtml(o.itemId)}" oninput="cfg.blacksmithCatalog[\${idx}].itemId = this.value.trim()" />
              </div>
            </div>
            <div class="field"><label>铜钱价格</label><input type="number" value="\${o.priceCopper}" oninput="cfg.blacksmithCatalog[\${idx}].priceCopper = Number(this.value)||0" /></div>
          </div>
          <div class="field"><label>描述</label><input value="\${escapeHtml(o.description)}" oninput="cfg.blacksmithCatalog[\${idx}].description = this.value" /></div>
        </div>
      \`).join('');
    }

    function addLocation() {
      cfg.locations.push({
        locationId: 'new_loc_' + Date.now().toString(36),
        name: '新景点',
        description: '在这里填写川西风物描述',
        nodeType: 'settlement',
        enabled: true,
        x: 500,
        y: 500,
        services: ['inn'],
        wildernessTargetIds: [],
        connectedRoutes: [{ targetId: cfg.defaultStartLocationId, baseTravelSec: 60 }],
      });
      renderLocations();
    }

    function addTarget() {
      cfg.wildernessTargets.push({
        targetId: 'target_' + Date.now().toString(36),
        name: '新目标',
        description: '描述',
        kind: 'beast',
        level: 3,
        classId: 'CLASS_A',
        avatarId: 'enemy_placeholder',
        staminaCostSec: 60,
        isPassive: false,
        maxPlayerActions: 30,
        hp: 100,
        attributes: { strength: 15, intelligence: 10, agility: 15, constitution: 15, luck: 10 },
        weaponId: 'dao_hengdao',
        weaponMaterial: 'qingtong',
        armorId: 'pijia',
        armorUpgrade: null,
        rewards: { xp: 20, copper: 20, materials: [] },
      });
      renderTargets();
    }

    function addMount() {
      cfg.mounts.push({
        mountId: 'mount_' + Date.now().toString(36),
        name: '新坐骑',
        description: '坐骑描述',
        priceCopper: 300,
        travelTimeMultiplierBp: 7000,
        iconId: 'mount_horse',
      });
      renderMounts();
    }

    function addMaterial() {
      cfg.materials.push({
        materialId: 'mat_' + Date.now().toString(36),
        name: '新材料',
        description: '材料描述',
        sellPriceCopper: 25,
        iconId: 'mat_default',
      });
      renderBlacksmith();
    }

    function addBlacksmithOffer() {
      cfg.blacksmithCatalog.push({
        offerId: 'offer_' + Date.now().toString(36),
        name: '新兵器',
        description: '元通铁匠铺出品',
        slot: 'weapon',
        itemId: 'dao_hengdao',
        material: 'shutie',
        rarity: 1,
        priceCopper: 150,
      });
      renderBlacksmith();
    }

    function applyRawJson() {
      try {
        cfg = JSON.parse(document.getElementById('rawJson').value);
        renderAll();
        toast('已应用 JSON 到表单');
      } catch (e) {
        toast('JSON 解析失败: ' + e.message, true);
      }
    }

    async function saveConfig() {
      showErrors([]);
      const res = await fetch('/api/debug/config/shu-world', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cfg),
      });
      const json = await res.json();
      if (!json.ok) {
        showErrors(json.errors || [json.error || '保存失败']);
        toast('校验失败，未保存', true);
        return;
      }
      cfg = json.data;
      renderAll();
      document.getElementById('metaInfo').innerText =
        '配置版本 v' + cfg.configVersion + ' · 已持久化至数据库: ' + (json.persistedToDb ? '是 (Supabase)' : '否 (仅内存)') +
        ' · 地点 ' + cfg.locations.length + ' 个 · 野外目标 ' + cfg.wildernessTargets.length + ' 个';
      toast('✅ 保存成功并已热生效 (v' + cfg.configVersion + ')');
    }

    loadConfig();
  </script>
</body>
</html>`;
}
