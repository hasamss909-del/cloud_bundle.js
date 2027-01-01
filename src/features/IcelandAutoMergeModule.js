// === ICELAND / MG3 SMART AUTO-MERGE ENGINE (Clean Rewrite, v3.0) ===
// Strictly verified against v1.0.692 base game source:
// MG3MergeController, MG3MergeModel, MG3MergeView, MG3MergeItem,
// MG3MergeOrderItem, MG3TaskModel, MG3MergeTypeConst, MG3MergeStorageType,
// MGMergeKindConst, and MG3GreeceMergeController / MG3GreeceMergeView.
(function () {
    'use strict';

    const _win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    // Clean teardown of any previous instance (including old v2 listeners/hooks)
    try {
        if (_win.__travelIslandMergeBot1) {
            if (typeof _win.__travelIslandMergeBot1.destroy === 'function') {
                _win.__travelIslandMergeBot1.destroy();
            } else if (typeof _win.__travelIslandMergeBot1.stop === 'function') {
                _win.__travelIslandMergeBot1.stop(true);
            }
        }
    } catch (_e) {}

    // ─── Verified Game Constants (MG3MergeTypeConst / MG3MergeStorageType / MGMergeKindConst) ───
    const TYPE_MAKER = 'maker';
    const TYPE_MAKER_AUTO = 'maker_auto';
    const TYPE_MAKER_ONCE = 'maker_once';
    const TYPE_MERGE_ITEM = 'merge_item';
    const TYPE_HELP_ITEM = 'help_item';
    const TYPE_TOOL = 'tool';
    const TYPE_TOOL_USE = 'tool_use';
    const TYPE_SPLIT_ITEM = 'split_item';
    const TYPE_MIX_ITEM = 'mix_item';
    const STORAGE_ITEM = 'item';
    const STORAGE_TOOL = 'tool';
    const STORAGE_RARE = 'rare_item';

    const NO_ENERGY_TYPES = new Set([
        'maker_auto', 'energybox1', 'energybox2', 'order_box',
        'box1', 'box2', 'box3', 'toolbox1', 'toolbox2'
    ]);
    const BOX_TYPES = new Set([
        'box1', 'box2', 'box3', 'mixbox1', 'mixbox2', 'mixbox3',
        'toolbox1', 'toolbox2', 'energybox1', 'energybox2', 'order_box'
    ]);
    const PRODUCER_INIT_TYPES = new Set([
        'maker', 'maker_auto', 'maker_once',
        'energybox1', 'energybox2', 'order_box',
        'box1', 'box2', 'box3', 'toolbox1', 'toolbox2',
        'mixbox1', 'mixbox2', 'mixbox3'
    ]);
    const BUILDING_KINDS = new Set([
        'Brickwork', 'Woodplank', 'Masnory', 'IironNails', 'Paint',
        'ToolsBox1', 'ToolsBox2'
    ]);

    const STORAGE_KEY = 'sf_iceland_smart_merge_v3';
    const HOOK_FLAG = '__sfImv3Hooked';

    // ─── Configuration (persisted in localStorage) ───
    const cfg = {
        mode: 'both',                // 'orders' | 'merge' (clouds) | 'both'
        orderPriority: 'tasks',      // 'tasks' | 'coins' | 'building' | 'easy' | 'bingo' | 'all'
        rewardPriority: 'coins',     // 'coins' | 'building'
        energyLimit: 0,
        autoCollectRewards: true,
        autoUseRewards: true,
        autoStoreExcess: true,
        autoMergeDuplicates: true,   // Merge ALL safe duplicate pairs across board (not just 1 type!)
        autoPopBubbles: true,
        autoFinishTasks: true,
        autoWithdrawStorage: true,
        prioritizeDevTasks: true,
        useMakers: true,
        autoFinishOrders: true,
        actionDelayMs: 65,
        idleDelayMs: 160
    };

    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem('sf_iceland_smart_merge_v2') || 'null');
        if (saved && typeof saved === 'object') {
            for (const k of Object.keys(cfg)) {
                if (Object.prototype.hasOwnProperty.call(saved, k)) cfg[k] = saved[k];
            }
            if (typeof saved.autoMergeBoxOutput === 'boolean' && saved.autoMergeDuplicates === undefined) {
                cfg.autoMergeDuplicates = saved.autoMergeBoxOutput;
            }
        }
    } catch (_e) {}

    function saveCfg() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
        } catch (_e) {}
    }

    // ─── Runtime State ───
    let running = false;
    let tickTimer = null;
    let destroyed = false;
    let actionCount = 0;
    let manualOrderIndex = null;     // null = auto select by priority
    let activeOrderIndex = null;
    let lastStatus = 'متوقف';
    let lastRewardAt = 0;
    let lastOrderFinishAt = 0;
    let sellsSinceProgress = 0;
    const MAX_CONSECUTIVE_SELLS = 2;
    let rewardBusy = false;
    let mergeBusy = false;
    let rootEl = null;
    let panelVisible = false;
    const unhookFns = [];

    // Lightweight O(1) lineage & multi-hop producer caches
    const lineageCache = new Map();
    const distCache = new Map();
    let producerGraphRef = null;
    const directProducersByOutKind = new Map();
    const makerOnceByOutKind = new Map();
    const lastStoredAt = new Map();
    const lastWithdrawnAt = new Map();
    const STORAGE_COOLDOWN_MS = 12000;

    // Cached DOM refs (zero repeated querySelector per tick)
    const ui = {
        toggle: null, status: null, ord: null, eng: null, brd: null,
        modeBtns: [], rewBtns: [], body: null
    };

    // ─── Core Game Binding ───
    function getGameWin() {
        try {
            if (_win.SF && typeof _win.SF.getTargetWin === 'function') {
                return _win.SF.getTargetWin() || _win;
            }
            if (window.SF && typeof window.SF.getTargetWin === 'function') {
                return window.SF.getTargetWin() || _win;
            }
        } catch (_e) {}
        return _win;
    }

    function getCtx() {
        const gf = getGameWin().GF;
        if (!gf) return null;
        const cands = [];
        if (gf.mg3MergeController) cands.push(gf.mg3MergeController);
        if (gf.mG3GreeceMergeController) cands.push(gf.mG3GreeceMergeController);

        for (let i = 0; i < cands.length; i++) {
            const c = cands[i];
            const v = c && (c.mainView || c.selfModel?.mainView);
            if (v && typeof v.isShow === 'function' && v.isShow()) {
                return {
                    ctrl: c,
                    model: c.selfModel,
                    view: v,
                    isGreece: c === gf.mG3GreeceMergeController
                };
            }
        }
        return null;
    }

    function isBoardOpen(ctx) {
        if (!ctx || !ctx.model || !ctx.view || !ctx.model.boardData || !ctx.view.boardItemDic) return false;
        if (typeof ctx.view.isShow === 'function') return !!ctx.view.isShow();
        return ctx.view.visible !== false && !!ctx.view.parent;
    }

    function isNetBusy(ctx) {
        if (!ctx || !ctx.model) return true;
        if (mergeBusy || rewardBusy) return true;
        if (ctx.model.isSendMessage || ctx.model.isSysPooling || ctx.model.isPowerBoosting) return true;
        return false;
    }

    function nowSec() {
        try {
            if (_win.ServerTime && _win.ServerTime.timestamp) return Number(_win.ServerTime.timestamp);
            if (typeof ServerTime !== 'undefined' && ServerTime.timestamp) return Number(ServerTime.timestamp);
        } catch (_e) {}
        return Math.floor(Date.now() / 1000);
    }

    function getEnergy() {
        try {
            const m = _win.GF?.merge3Model;
            if (!m) return null;
            const e = Number(m.Energy);
            return Number.isFinite(e) ? Math.max(0, e) : null;
        } catch (_e) {
            return null;
        }
    }

    function getStorageCapacity(ctx) {
        try {
            if (ctx && ctx.isGreece) {
                return Number(ctx.model?.mgData?.item_storage_level) || 0;
            }
            return Number(_win.GF?.merge3Model?.mData?.player?.item_storage_level) ||
                Number(ctx?.model?.mgData?.item_storage_level) || 0;
        } catch (_e) {
            return 0;
        }
    }

    // ─── Item & Lineage Helpers ───
    function getConf(model, id) {
        try {
            return model.getItemConfigById(Number(id)) || null;
        } catch (_e) {
            return null;
        }
    }

    function isBuildingItem(model, id) {
        const conf = getConf(model, id);
        if (!conf) return false;
        const t = String(conf.type || '');
        return BUILDING_KINDS.has(String(conf.kind || '')) ||
            t === TYPE_TOOL_USE || t === TYPE_TOOL ||
            t === 'toolbox1' || t === 'toolbox2';
    }

    function canLineage(model, fromId, targetId) {
        fromId = Number(fromId);
        targetId = Number(targetId);
        if (!fromId || !targetId) return false;
        if (fromId === targetId) return true;
        const key = fromId + '>' + targetId;
        if (lineageCache.has(key)) return lineageCache.get(key);

        const a = getConf(model, fromId);
        const b = getConf(model, targetId);
        if (!a || !b || !a.kind || a.kind !== b.kind) {
            lineageCache.set(key, false);
            return false;
        }
        let cur = fromId;
        for (let step = 0; step < 30; step++) {
            if (cur === targetId) {
                lineageCache.set(key, true);
                return true;
            }
            const next = Number(model.getNextLevelId(cur));
            if (!next || next === cur) break;
            cur = next;
        }
        lineageCache.set(key, false);
        return false;
    }

    function lineageDist(model, fromId, targetId) {
        fromId = Number(fromId);
        targetId = Number(targetId);
        if (fromId === targetId) return 0;
        const key = fromId + '>' + targetId;
        if (distCache.has(key)) return distCache.get(key);
        let cur = fromId;
        for (let step = 1; step <= 30; step++) {
            const next = Number(model.getNextLevelId(cur));
            if (!next || next === cur) break;
            cur = next;
            if (cur === targetId) {
                distCache.set(key, step);
                return step;
            }
        }
        distCache.set(key, 999);
        return 999;
    }

    function parseProduceList(conf, boost) {
        if (!conf) return [];
        const raw = (boost && conf['produce_' + boost]) || conf.produce_1 || '';
        if (!raw) return [];
        return String(raw).split(',').map(Number).filter(n => n > 0);
    }

    // Build O(1) reverse producer index once per config reference (zero per-tick overhead)
    function ensureProducerGraph(model) {
        const items = model?.config?.Item;
        if (!items || items === producerGraphRef) return;
        producerGraphRef = items;
        directProducersByOutKind.clear();
        makerOnceByOutKind.clear();
        lineageCache.clear();
        distCache.clear();
        for (const k in items) {
            if (!Object.prototype.hasOwnProperty.call(items, k)) continue;
            const c = items[k];
            if (!c || !isMakerType(c)) continue;
            const seenKinds = new Set();
            const keys = ['produce_1', 'produce_2', 'produce_4'];
            for (let ki = 0; ki < keys.length; ki++) {
                const raw = c[keys[ki]];
                if (!raw) continue;
                const parts = String(raw).split(',');
                for (let pi = 0; pi < parts.length; pi++) {
                    const outId = Number(parts[pi]);
                    if (!outId) continue;
                    const outConf = items[outId];
                    if (!outConf || !outConf.kind || seenKinds.has(outConf.kind)) continue;
                    seenKinds.add(outConf.kind);
                    let arr = directProducersByOutKind.get(outConf.kind);
                    if (!arr) { arr = []; directProducersByOutKind.set(outConf.kind, arr); }
                    arr.push(c);
                    if (String(c.type || '') === TYPE_MAKER_ONCE) {
                        let mo = makerOnceByOutKind.get(outConf.kind);
                        if (!mo) { mo = []; makerOnceByOutKind.set(outConf.kind, mo); }
                        mo.push(c);
                    }
                }
            }
        }
    }

    // Expand target IDs through multi-hop maker_once chains (e.g. FlowerPlants -> Seeds lvl 9)
    function expandTargetGoals(ctx, snap, targetIds) {
        if (!targetIds || !targetIds.length) return [];
        ensureProducerGraph(ctx.model);
        const out = [];
        const seen = new Set();
        const stack = targetIds.map(id => ({ id: Number(id), depth: 0 }));
        while (stack.length) {
            const { id, depth } = stack.shift();
            if (!id || seen.has(id)) continue;
            seen.add(id);
            out.push(id);
            if (depth >= 3) continue;
            const conf = getConf(ctx.model, id);
            if (!conf || !conf.kind) continue;
            // If an unlocked maker already outputs this kind directly on board, no need to build maker_once
            const mos = makerOnceByOutKind.get(conf.kind);
            if (!mos || !mos.length) continue;
            let hasDirectUnlocked = false;
            for (let i = 0; i < snap.unlocked.length; i++) {
                const e = snap.unlocked[i];
                if (e.isBubble || !isMakerType(e.conf)) continue;
                const p1 = parseProduceList(e.conf, 1);
                const pb = parseProduceList(e.conf, Number(ctx.model.power_boost || 1));
                if (p1.some(o => canLineage(ctx.model, o, id)) || pb.some(o => canLineage(ctx.model, o, id))) {
                    hasDirectUnlocked = true;
                    break;
                }
            }
            if (!hasDirectUnlocked) {
                for (let i = 0; i < mos.length; i++) {
                    const mId = Number(mos[i].id);
                    if (mId > 0 && !seen.has(mId)) {
                        stack.push({ id: mId, depth: depth + 1 });
                    }
                }
            }
        }
        return out;
    }

    function isItemUsableHelp(conf) {
        if (!conf) return false;
        return String(conf.type || '') === TYPE_HELP_ITEM && Number(conf.use || 0) > 0;
    }

    function isMakerType(conf) {
        if (!conf) return false;
        const t = String(conf.type || '');
        return t === TYPE_MAKER || t === TYPE_MAKER_AUTO || t === TYPE_MAKER_ONCE;
    }

    function isBoxType(conf) {
        if (!conf) return false;
        return BOX_TYPES.has(String(conf.type || ''));
    }

    function isSafeDuplicateMergeType(conf) {
        if (!conf) return false;
        const t = String(conf.type || '');
        // Allow merge_item, tool, help_item (Energy/Coin/Diamond), and mergeable makers (maker/maker_auto)
        // Verified in MG3MergeView.js:L383 — merging makers resets qty to new higher limit & clears cooldown.
        return t === TYPE_MERGE_ITEM || t === TYPE_TOOL || t === TYPE_HELP_ITEM ||
            t === TYPE_MAKER || t === TYPE_MAKER_AUTO;
    }

    function isReadyOutput(ctx, key, data, conf, allowEnergyMaker, noSideEffect) {
        const viewItem = ctx.view.boardItemDic?.[key];
        if (!data || !conf || !viewItem) return false;
        try {
            if (viewItem.isLocked() || viewItem.isDeepLocked() || viewItem.isBubbleItem()) return false;
        } catch (_e) {
            return false;
        }
        const t = String(conf.type || '');
        const isFree = NO_ENERGY_TYPES.has(t);
        if (!allowEnergyMaker && !isFree) return false;
        if (Number(data.qty || 0) <= 0) return false;
        if (data.ts && Number(data.ts) > nowSec()) return false;
        if (noSideEffect) {
            if (t !== 'order_box') {
                const b = t === TYPE_MAKER ? String(ctx.model.power_boost || 1) : '1';
                if (typeof ctx.model.isPoolSyncing === 'function' && ctx.model.isPoolSyncing(Number(data.id) + '_' + b)) {
                    return false;
                }
                const q = ctx.model.production_pool?.[String(data.id)]?.[b];
                if (!Array.isArray(q) || q.length === 0) return false;
            }
            return true;
        }
        try {
            if (typeof ctx.model.isCanOutputId === 'function' && !ctx.model.isCanOutputId(Number(data.id))) {
                return false;
            }
        } catch (_e) {
            return false;
        }
        return true;
    }

    function peekNextPoolId(model, makerId, conf) {
        try {
            const t = String(conf?.type || '');
            const b = t === TYPE_MAKER ? String(model.power_boost || 1) : '1';
            const q = model.production_pool?.[String(makerId)]?.[b];
            if (Array.isArray(q) && q.length > 0) return Number(q[0]) || 0;
        } catch (_e) {}
        return 0;
    }

    // ─── Board Snapshot (Single O(N) Pass per Tick) ───
    function scanBoard(ctx) {
        const bd = ctx.model.boardData || {};
        const dic = ctx.view.boardItemDic || {};
        const unlocked = [];
        const locked = [];
        const unlockedById = new Map();
        let totalItems = 0;

        for (const key in bd) {
            if (!Object.prototype.hasOwnProperty.call(bd, key)) continue;
            const data = bd[key];
            if (!data || !data.id) continue;
            const id = Number(data.id);
            if (!id) continue;
            const conf = getConf(ctx.model, id);
            if (!conf) continue;
            const vi = dic[key];
            if (!vi) continue;
            totalItems++;

            let isLocked = false, isDeep = false, isBubble = false;
            try {
                isDeep = !!vi.isDeepLocked();
                isLocked = !!vi.isLocked();
                isBubble = !!(vi.isBubbleItem && vi.isBubbleItem());
            } catch (_e) {
                continue;
            }

            const entry = { key, id, data, conf, vi, isLocked, isDeep, isBubble };
            if (isLocked || isDeep) {
                locked.push(entry);
            } else {
                unlocked.push(entry);
                let arr = unlockedById.get(id);
                if (!arr) { arr = []; unlockedById.set(id, arr); }
                arr.push(entry);
            }
        }
        return { unlocked, locked, unlockedById, totalItems };
    }

    function getStorageCounts(model, ctx) {
        const m = new Map();
        const arr = model?.mgData?.item_storage;
        if (Array.isArray(arr)) {
            const cap = getStorageCapacity(ctx) || arr.length;
            for (let i = 0; i < cap; i++) {
                const it = arr[i];
                if (it && Number(it.id) > 0) {
                    const id = Number(it.id);
                    m.set(id, (m.get(id) || 0) + 1);
                }
            }
        }
        const rare = model?.mgData?.rare_storage;
        if (rare && typeof rare === 'object') {
            for (const k in rare) {
                if (!Object.prototype.hasOwnProperty.call(rare, k)) continue;
                const id = Number(k);
                const q = Number(rare[k]) || 0;
                if (id > 0 && q > 0) m.set(id, (m.get(id) || 0) + q);
            }
        }
        return m;
    }

    // ─── Development Tasks & Full Round Planner (Verified MG3TaskModel) ───
    function getPartialToolUnits(ctx, targetId, snap, storageCounts) {
        const targetConf = getConf(ctx.model, targetId);
        if (!targetConf || !targetConf.kind) return 0;
        const targetLvl = Number(targetConf.level) || 5;
        let frac = 0;
        const addByMap = (id, count) => {
            if (id === targetId || count <= 0) return;
            const c = getConf(ctx.model, id);
            if (!c || c.kind !== targetConf.kind) return;
            const lvl = Number(c.level) || 1;
            if (lvl < targetLvl) frac += count * Math.pow(2, lvl - targetLvl);
        };
        if (snap && snap.unlockedById) {
            for (const [id, list] of snap.unlockedById.entries()) {
                let usable = 0;
                for (let i = 0; i < list.length; i++) if (!list[i].isBubble) usable++;
                if (usable > 0) addByMap(id, usable);
            }
        }
        if (storageCounts) {
            for (const [id, q] of storageCounts.entries()) {
                addByMap(id, q);
            }
        }
        return frac;
    }

    function getDevTaskNeeds(ctx, snap, storageCounts) {
        const info = {
            needsTools: false, missingToolQty: 0, needsCoins: false, missingCoins: 0, toolIds: new Map(),
            currNeedsTools: false, currNeedsCoins: false, currMissingCoins: 0, currToolIds: new Map(),
            roundNeedsTools: false, roundNeedsCoins: false, roundMissingCoins: 0, roundToolIds: new Map()
        };
        if (!cfg.prioritizeDevTasks || ctx.isGreece) return info;
        try {
            const tm = _win.GF?.mG3TaskModel;
            if (!tm || !Array.isArray(tm.currTasks) || typeof tm.getTaskConfById !== 'function') return info;
            const curCoins = Number(_win.GF?.merge3Model?.Coins) || 0;
            const currToolReq = new Map();
            const roundToolReq = new Map();
            let currCoinReq = 0;
            let roundCoinReq = 0;

            // 1. Current ready tasks (respecting tConf.pre, matching executeFinishTask)
            for (let i = 0; i < tm.currTasks.length; i++) {
                const tConf = tm.getTaskConfById(tm.currTasks[i]);
                if (!tConf) continue;
                if (tConf.pre && typeof tm.isFinishTaskById === 'function' && !tm.isFinishTaskById(tConf.pre)) continue;
                if (tConf.tool_spend) {
                    String(tConf.tool_spend).split(',').forEach(part => {
                        const [idStr, qtyStr] = String(part).split(':');
                        const id = Number(idStr);
                        const qty = Number(qtyStr) || 1;
                        if (id > 0) currToolReq.set(id, (currToolReq.get(id) || 0) + qty);
                    });
                }
                currCoinReq += Number(tConf.coin_spend) || 0;
            }

            // 2. Entire remaining round (all unfinished tasks in tm.taskConf)
            const tc = tm.taskConf;
            if (tc && typeof tc === 'object') {
                const finishSet = new Set(Array.isArray(tm.finishTasks) ? tm.finishTasks.map(Number) : []);
                for (const key in tc) {
                    if (!Object.prototype.hasOwnProperty.call(tc, key)) continue;
                    const tConf = tc[key];
                    const tid = Number(tConf?.id || key);
                    if (!tConf || !tid || finishSet.has(tid)) continue;
                    if (tConf.tool_spend) {
                        String(tConf.tool_spend).split(',').forEach(part => {
                            const [idStr, qtyStr] = String(part).split(':');
                            const id = Number(idStr);
                            const qty = Number(qtyStr) || 1;
                            if (id > 0) roundToolReq.set(id, (roundToolReq.get(id) || 0) + qty);
                        });
                    }
                    roundCoinReq += Number(tConf.coin_spend) || 0;
                }
            }

            const evalTools = (reqMap, outMap) => {
                let totalDeficit = 0;
                for (const [id, reqQty] of reqMap.entries()) {
                    const owned = (ctx.model && typeof ctx.model.getItemNum === 'function')
                        ? (Number(ctx.model.getItemNum(id)) || 0)
                        : 0;
                    const partial = getPartialToolUnits(ctx, id, snap, storageCounts);
                    const effOwned = owned + partial;
                    const deficit = Math.max(0, reqQty - effOwned);
                    if (Math.floor(effOwned + 1e-9) < reqQty) {
                        totalDeficit += Math.max(1, Math.ceil(deficit));
                        outMap.set(id, deficit);
                    }
                }
                return totalDeficit;
            };

            const currDef = evalTools(currToolReq, info.currToolIds);
            const roundDef = evalTools(roundToolReq, info.roundToolIds);

            info.currNeedsTools = currDef > 0;
            info.roundNeedsTools = roundDef > 0;
            info.currMissingCoins = Math.max(0, currCoinReq - curCoins);
            info.currNeedsCoins = info.currMissingCoins > 0;
            info.roundMissingCoins = Math.max(0, roundCoinReq - curCoins);
            info.roundNeedsCoins = info.roundMissingCoins > 0;

            info.needsTools = info.currNeedsTools || info.roundNeedsTools;
            info.missingToolQty = info.currNeedsTools ? currDef : roundDef;
            info.needsCoins = info.currNeedsCoins || info.roundNeedsCoins;
            info.missingCoins = info.currNeedsCoins ? info.currMissingCoins : info.roundMissingCoins;
            info.toolIds = info.currNeedsTools ? info.currToolIds : info.roundToolIds;
        } catch (_e) {}
        return info;
    }

    // ─── Reward Classification (Verified MG3MergeOrderItem & MergeGame.json) ───
    function parseOrderReward(model, order) {
        const raw = String(order?.reward || '').trim();
        if (!raw) return { category: 'other', amount: 0 };
        const entries = raw.split(',');
        let coinTotal = 0;
        let buildScore = 0;
        let otherTotal = 0;
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i].trim();
            if (!entry) continue;
            const parts = entry.split(':');
            const head = String(parts[0] || '').trim();
            const qty = Number(parts[1]) || 1;
            const headLow = head.toLowerCase();
            if (headLow === 'coins' || headLow === 'coin' || headLow.indexOf('coin') >= 0) {
                coinTotal += (Number(parts[1]) || 0);
                continue;
            }
            const numId = Number(head);
            if ((numId > 0 && isBuildingItem(model, numId)) || /brick|wood|nail|paint|masn|build|toolbox/.test(headLow)) {
                // Weight ToolsBox2 (20) slightly higher than ToolsBox1 (19) so larger boxes win ties
                const weight = numId === 20 ? 2 : 1;
                buildScore += qty * weight;
                continue;
            }
            otherTotal += qty;
        }
        if (buildScore > 0) return { category: 'building', amount: buildScore };
        if (coinTotal > 0) return { category: 'coins', amount: coinTotal };
        return { category: 'other', amount: otherTotal };
    }

    // ─── Active Orders ───
    function getActiveOrders(ctx) {
        const model = ctx.model;
        if (cfg.orderPriority === 'bingo' && !ctx.isGreece) {
            const bm = _win.GF?.mg3BingoModel;
            const bList = bm?.bgData?.board || bm?.board || [];
            if (Array.isArray(bList)) {
                return bList
                    .filter(x => x && !x.finish && Number(x.item) > 0)
                    .map(x => ({
                        index: Number(x.index),
                        id: Number(x.index),
                        type: 0,
                        items: [Number(x.item)],
                        reward: 'coins:' + (Number(x.coins) || 0),
                        isBingo: true,
                        raw: x
                    }));
            }
        }
        const arr = model.currOrder;
        if (!Array.isArray(arr)) return [];
        const out = [];
        for (let i = 0; i < arr.length; i++) {
            const o = arr[i];
            if (!o) continue;
            let done = false;
            try { done = !!model.isFinishOrder(o); } catch (_e) { done = !!o.finish; }
            if (done) continue;
            try {
                if (typeof model.isCanMakeOrder === 'function' && !model.isCanMakeOrder(o.type, o.id)) continue;
            } catch (_e) {}
            const items = String(o.item || '').split(',').map(Number).filter(n => n > 0);
            if (!items.length) continue;
            const idx = Number(o.index);
            if (!Number.isFinite(idx)) continue;
            out.push({
                index: idx,
                id: Number(o.id) || 0,
                type: Number(o.type) || 0,
                items,
                reward: String(o.reward || ''),
                isBingo: false,
                raw: o
            });
        }
        return out;
    }

    function computeOrderMissing(order, snap, storageCounts) {
        const boardAvail = new Map();
        const totalAvail = new Map();
        for (const [id, list] of snap.unlockedById.entries()) {
            let usable = 0;
            for (let i = 0; i < list.length; i++) if (!list[i].isBubble) usable++;
            if (usable > 0) {
                boardAvail.set(id, usable);
                totalAvail.set(id, usable);
            }
        }
        for (const [id, q] of storageCounts.entries()) {
            totalAvail.set(id, (totalAvail.get(id) || 0) + q);
        }
        const missing = [];
        const missingOnBoard = [];
        let have = 0;
        let haveOnBoard = 0;
        for (let i = 0; i < order.items.length; i++) {
            const needId = order.items[i];
            const bCnt = boardAvail.get(needId) || 0;
            if (bCnt > 0) {
                boardAvail.set(needId, bCnt - 1);
                haveOnBoard++;
            } else {
                missingOnBoard.push(needId);
            }
            const tCnt = totalAvail.get(needId) || 0;
            if (tCnt > 0) {
                totalAvail.set(needId, tCnt - 1);
                have++;
            } else {
                missing.push(needId);
            }
        }
        return { missing, missingOnBoard, have, haveOnBoard, total: order.items.length };
    }

    function canOrderFinishOnBoard(order, snap) {
        const used = new Set();
        const tags = [];
        for (let i = 0; i < order.items.length; i++) {
            const needId = order.items[i];
            const list = snap.unlockedById.get(needId) || [];
            let found = null;
            for (let j = 0; j < list.length; j++) {
                const e = list[j];
                if (e.isBubble || e.isLocked || e.isDeep) continue;
                // Verified in MG3MergeOrderItem.js:L38: type 7 enforces distinct positions
                if (order.type === 7 && used.has(e.key)) continue;
                found = e;
                break;
            }
            if (!found) return null;
            used.add(found.key);
            tags.push(found.key);
        }
        return tags;
    }

    // Estimate remaining merge/energy cost in lvl-1 equivalents after crediting existing board/storage items
    function estimateMissingCost(ctx, missingIds, snap, storageCounts) {
        if (!missingIds || !missingIds.length) return 0;
        const poolUnits = new Map();
        const addKindUnits = (id, cnt) => {
            if (cnt <= 0) return;
            const c = getConf(ctx.model, id);
            if (!c || !c.kind) return;
            const lvl = Math.min(12, Math.max(1, Number(c.level) || 1));
            const u = cnt * Math.pow(2, lvl - 1);
            const cur = poolUnits.get(c.kind) || [];
            cur.push({ lvl, u });
            poolUnits.set(c.kind, cur);
        };
        for (const [id, list] of snap.unlockedById.entries()) {
            let usable = 0;
            for (let i = 0; i < list.length; i++) if (!list[i].isBubble) usable++;
            if (usable > 0) addKindUnits(id, usable);
        }
        for (const [id, q] of storageCounts.entries()) {
            addKindUnits(id, q);
        }
        const usedByKind = new Map();
        let total = 0;
        const expanded = expandTargetGoals(ctx, snap, missingIds);
        for (let i = 0; i < missingIds.length; i++) {
            const c = getConf(ctx.model, missingIds[i]);
            if (!c || !c.kind) { total += 16; continue; }
            const lvl = Math.min(12, Math.max(1, Number(c.level) || 1));
            let need = Math.pow(2, lvl - 1);
            const avail = poolUnits.get(c.kind) || [];
            let availSum = 0;
            for (let j = 0; j < avail.length; j++) {
                if (avail[j].lvl < lvl) availSum += avail[j].u;
            }
            const used = usedByKind.get(c.kind) || 0;
            const credit = Math.max(0, Math.min(need, availSum - used));
            usedByKind.set(c.kind, used + credit);
            total += Math.max(1, need - credit);
        }
        // Small extra cost for unbuilt intermediate maker_once targets (e.g. Seeds lvl 9)
        if (expanded.length > missingIds.length) {
            const baseSet = new Set(missingIds);
            for (let i = 0; i < expanded.length; i++) {
                const mId = expanded[i];
                if (baseSet.has(mId)) continue;
                const c = getConf(ctx.model, mId);
                if (!c || !c.kind) continue;
                const lvl = Math.min(12, Math.max(1, Number(c.level) || 1));
                let need = Math.pow(2, lvl - 1);
                const avail = poolUnits.get(c.kind) || [];
                let availSum = 0;
                for (let j = 0; j < avail.length; j++) {
                    if (avail[j].lvl <= lvl) availSum += avail[j].u;
                }
                total += Math.max(1, need - availSum);
            }
        }
        return total;
    }

    function rankOrders(ctx, orders, snap, storageCounts) {
        if (!orders.length) {
            activeOrderIndex = null;
            return [];
        }
        const taskNeeds = getDevTaskNeeds(ctx, snap, storageCounts);
        const mode = cfg.orderPriority || 'tasks';
        const rewPref = cfg.rewardPriority === 'building' ? 'building' : 'coins';

        const scored = orders.map(order => {
            const info = computeOrderMissing(order, snap, storageCounts);
            const reward = parseOrderReward(ctx.model, order);
            let taskMatches = 0;
            for (let i = 0; i < order.items.length; i++) {
                const id = order.items[i];
                if (taskNeeds.toolIds.has(id)) taskMatches += 2000 * Math.ceil(taskNeeds.toolIds.get(id));
            }
            // Priority 1: Current ready task deficit (highest urgency)
            if (taskNeeds.currNeedsTools && reward.category === 'building') {
                taskMatches += 1000;
            } else if (taskNeeds.currNeedsCoins && reward.category === 'coins') {
                taskMatches += taskNeeds.currNeedsTools ? 600 : 1000;
            } else if (taskNeeds.roundNeedsTools && reward.category === 'building') {
                // Priority 2: Entire remaining round needs tools (e.g. 25k coins already covers current task!)
                taskMatches += 500;
            } else if (taskNeeds.roundNeedsCoins && reward.category === 'coins') {
                taskMatches += taskNeeds.roundNeedsTools ? 200 : 500;
            }

            let hasReadyMaker = false;
            let hasAnyMaker = info.missing.length === 0;
            let allHaveMaker = true;
            if (info.missing.length > 0) {
                hasAnyMaker = false;
                for (let i = 0; i < info.missing.length; i++) {
                    const mAny = findBestMakerForTarget(ctx, snap, info.missing[i], false, true);
                    if (mAny) {
                        hasAnyMaker = true;
                    } else {
                        allHaveMaker = false;
                    }
                    if (!mAny && findStoredMakerEntry(ctx, snap, [info.missing[i]])) {
                        hasAnyMaker = true;
                    }
                    if (!hasReadyMaker && findBestMakerForTarget(ctx, snap, info.missing[i], true, true)) {
                        hasReadyMaker = true;
                    }
                }
            }
            const estCost = estimateMissingCost(ctx, info.missing, snap, storageCounts);
            const rewardRank = reward.category === rewPref ? 0 : (reward.category === 'other' ? 1 : 2);
            const canProgress = info.missing.length === 0 || (hasReadyMaker && (info.missing.length === 1 || allHaveMaker)) ? 1 : (hasReadyMaker ? 1 : 0);
            return { order, info, reward, taskMatches, rewardRank, canProgress, hasAnyMaker, allHaveMaker, estCost };
        });

        scored.sort((a, b) => {
            if (manualOrderIndex !== null) {
                const am = a.order.index === Number(manualOrderIndex) ? 1 : 0;
                const bm = b.order.index === Number(manualOrderIndex) ? 1 : 0;
                if (am !== bm) return bm - am;
            }
            if (mode === 'tasks') {
                // In tasks mode: round/task need strictly leads, then cheapest/fastest order wins!
                if (a.taskMatches !== b.taskMatches) return b.taskMatches - a.taskMatches;
                const aDone = a.info.missingOnBoard.length === 0 ? 1 : 0;
                const bDone = b.info.missingOnBoard.length === 0 ? 1 : 0;
                if (aDone !== bDone) return bDone - aDone;
                if (a.canProgress !== b.canProgress) return b.canProgress - a.canProgress;
                if (a.estCost !== b.estCost) return a.estCost - b.estCost;
                if (a.reward.amount !== b.reward.amount) return b.reward.amount - a.reward.amount;
                return a.order.index - b.order.index;
            }

            const aDone = a.info.missingOnBoard.length === 0 ? 1 : 0;
            const bDone = b.info.missingOnBoard.length === 0 ? 1 : 0;
            if (aDone !== bDone) return bDone - aDone;

            if (mode === 'coins') {
                const aC = a.reward.category === 'coins' ? 1 : 0;
                const bC = b.reward.category === 'coins' ? 1 : 0;
                if (aC !== bC) return bC - aC;
            }
            if (mode === 'building') {
                const aB = a.reward.category === 'building' ? 1 : 0;
                const bB = b.reward.category === 'building' ? 1 : 0;
                if (aB !== bB) return bB - aB;
            }
            if (mode === 'easy') {
                if (a.canProgress !== b.canProgress) return b.canProgress - a.canProgress;
                if (a.estCost !== b.estCost) return a.estCost - b.estCost;
                if (a.info.missing.length !== b.info.missing.length) return a.info.missing.length - b.info.missing.length;
                if (a.rewardRank !== b.rewardRank) return a.rewardRank - b.rewardRank;
            } else if (mode === 'all') {
                if (a.canProgress !== b.canProgress) return b.canProgress - a.canProgress;
                if (a.taskMatches !== b.taskMatches) return b.taskMatches - a.taskMatches;
                if (a.estCost !== b.estCost) return a.estCost - b.estCost;
                if (a.rewardRank !== b.rewardRank) return a.rewardRank - b.rewardRank;
            } else {
                if (a.rewardRank !== b.rewardRank) return a.rewardRank - b.rewardRank;
                if (a.canProgress !== b.canProgress) return b.canProgress - a.canProgress;
                if (a.estCost !== b.estCost) return a.estCost - b.estCost;
            }
            if (a.reward.amount !== b.reward.amount) return b.reward.amount - a.reward.amount;
            return a.order.index - b.order.index;
        });

        activeOrderIndex = scored[0].order.index;
        return scored;
    }

    // Build exact item demand map across ALL active orders so we never merge away an exact needed item
    function buildProtectedCounts(orders) {
        const counts = new Map();
        for (let i = 0; i < orders.length; i++) {
            const items = orders[i].items;
            for (let j = 0; j < items.length; j++) {
                const id = items[j];
                counts.set(id, (counts.get(id) || 0) + 1);
            }
        }
        return counts;
    }

    // ─── Actions (Exact Verified Base Game Methods) ───
    function setStatus(text) {
        lastStatus = text;
    }

    function executeFinishTask(ctx) {
        if (!cfg.autoFinishTasks || ctx.isGreece) return false;
        try {
            const tm = _win.GF?.mG3TaskModel;
            if (!tm || !Array.isArray(tm.currTasks)) return false;
            for (let i = 0; i < tm.currTasks.length; i++) {
                const tid = tm.currTasks[i];
                const tConf = tm.getTaskConfById?.(tid);
                if (!tConf) continue;
                if (tConf.pre && !tm.isFinishTaskById?.(tConf.pre)) continue;
                if (!tm.isTaskCanUpgrageById?.(tid)) continue;
                const tags = tm.spendMaterialsByTaskId(tid);
                ctx.model.callServerFinishTask(tid, tags);
                sellsSinceProgress = 0;
                actionCount++;
                setStatus('🏆 تسليم مهمة التطوير #' + tid);
                return true;
            }
        } catch (_e) {}
        return false;
    }

    function executeFinishOrders(ctx, rankedOrders, snap) {
        if (!cfg.autoFinishOrders) return false;
        if (Date.now() - lastOrderFinishAt < 200) return false;
        const pMode = cfg.orderPriority || 'tasks';
        for (let i = 0; i < rankedOrders.length; i++) {
            const entry = rankedOrders[i];
            const o = entry && entry.order ? entry.order : entry;
            if (!o || o.isBingo) continue;
            const tags = canOrderFinishOnBoard(o, snap);
            if (!tags) continue;
            // Prevent a lower-priority order (e.g. coins) from stealing a shared item from a higher-priority task order (e.g. ToolsBox)
            if (pMode === 'tasks' && entry && entry.order && i > 0) {
                const needMap = new Map();
                for (let x = 0; x < o.items.length; x++) {
                    const id = o.items[x];
                    needMap.set(id, (needMap.get(id) || 0) + 1);
                }
                let stealsShared = false;
                for (let h = 0; h < i && !stealsShared; h++) {
                    const higher = rankedOrders[h];
                    if (!higher || !higher.order || higher.taskMatches <= entry.taskMatches) continue;
                    for (const [id, myNeed] of needMap.entries()) {
                        let hiNeed = 0;
                        for (let y = 0; y < higher.order.items.length; y++) {
                            if (higher.order.items[y] === id) hiNeed++;
                        }
                        if (hiNeed > 0) {
                            const list = snap.unlockedById.get(id) || [];
                            let usable = 0;
                            for (let u = 0; u < list.length; u++) if (!list[u].isBubble) usable++;
                            if (usable < hiNeed + myNeed) {
                                stealsShared = true;
                                break;
                            }
                        }
                    }
                }
                if (stealsShared) continue;
            }
            try {
                // Verified in MG3MergeOrderItem.js:L73-L84
                ctx.model.callServerFinishOrder(o.index, tags);
                const raw = ctx.model.getOrderByIndex?.(o.index) || o.raw;
                if (raw) raw.finish = true;
                if (Array.isArray(ctx.model.mgData?.order_history) && o.id) {
                    ctx.model.mgData.order_history.push(o.id);
                }
                if (o.reward.indexOf('coins') >= 0) {
                    ctx.model.addRewardList(o.reward);
                } else {
                    o.reward.split(',').forEach(r => { if (r) ctx.model.addRewardList(r); });
                }
                ctx.ctrl.finishOrderItem?.(o.index);
                for (let k = 0; k < tags.length; k++) {
                    const pos = tags[k];
                    ctx.model.boardData[pos] = ctx.model.getNullDataByPos();
                    ctx.ctrl.updateMainItem?.(pos);
                }
                lastOrderFinishAt = Date.now();
                sellsSinceProgress = 0;
                actionCount++;
                setStatus('✅ تسليم الطلب #' + o.index);
                return true;
            } catch (_e) {}
        }
        return false;
    }

    function executeUseHelpItems(ctx, snap) {
        if (!cfg.autoUseRewards) return false;
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (e.isBubble || !isItemUsableHelp(e.conf)) continue;
            const isLast = !!(ctx.model.isLastId && ctx.model.isLastId(e.id));
            // Always merge Energy / Diamond / MergeCoin up to max level 5 before consuming
            if (!isLast) continue;
            try {
                ctx.model.callServerUse(e.key, e.id);
                sellsSinceProgress = 0;
                actionCount++;
                setStatus('✨ استخدام جائزة ' + e.conf.kind);
                return true;
            } catch (_e) {}
        }
        return false;
    }

    function executeStoreTools(ctx, snap) {
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (e.isBubble || String(e.conf.type || '') !== TYPE_TOOL_USE) continue;
            try {
                if (e.vi.canToToolStorage && e.vi.canToToolStorage()) {
                    ctx.model.callServerMoveToStorage(e.key, STORAGE_TOOL, e.data, 0);
                    actionCount++;
                    setStatus('🧰 تخزين أداة بناء #' + e.id);
                    return true;
                }
            } catch (_e) {}
        }
        return false;
    }

    function executeBreakBubbles(ctx, snap) {
        if (!cfg.autoPopBubbles) return false;
        const ts = nowSec();
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (!e.isBubble) continue;
            if (e.data.ts && Number(e.data.ts) > ts) continue;
            try {
                const useId = Number(ctx.model.popCfg?.use || 0);
                if (useId > 0) {
                    ctx.model.boardData[e.key] = ctx.model.getNewDataById(useId, false, e.key);
                } else {
                    ctx.model.boardData[e.key] = ctx.model.getNullDataByPos(e.key);
                }
                ctx.ctrl.updateMainItem?.(e.key);
                ctx.model.callServerBreakPop?.(e.key);
                actionCount++;
                setStatus('🫧 إزالة فقاعة منتهية');
                return true;
            } catch (_e) {}
        }
        return false;
    }

    function executeCollectReward(ctx) {
        if (!cfg.autoCollectRewards) return false;
        if (Date.now() - lastRewardAt < 80) return false;
        const rew = ctx.model?.mgData?.reward;
        if (!Array.isArray(rew) || !rew.length) return false;
        if (!ctx.model.getEmptyGrid || !ctx.model.getEmptyGrid()) return false;
        if (typeof ctx.view.onItemReward !== 'function') return false;
        try {
            const before = rew.length;
            rewardBusy = true;
            setTimeout(() => { rewardBusy = false; }, 1200);
            ctx.view.onItemReward();
            if (rew.length < before) {
                lastRewardAt = Date.now();
                rewardBusy = false;
                actionCount++;
                setStatus('🎁 سحب جائزة (' + rew.length + ' متبقية)');
                return true;
            }
            rewardBusy = false;
        } catch (_e) {
            rewardBusy = false;
        }
        return false;
    }

    function executeMerge(ctx, fromEntry, toEntry, label) {
        try {
            const fromKey = fromEntry.key;
            const toKey = toEntry.key;
            const nextId = Number(ctx.model.getNextLevelId(fromEntry.id));
            if (!nextId || nextId === fromEntry.id) return false;

            const ts = nowSec();
            const nextData = ctx.model.getNewDataById(nextId, false, toKey);
            nextData.lock = false;
            nextData.addTime = ts;

            // Verified in MG3MergeView.js:L383 — initialize qty & ts for newly merged producers/boxes
            const nextConf = getConf(ctx.model, nextId);
            if (nextConf && PRODUCER_INIT_TYPES.has(String(nextConf.type || ''))) {
                nextData.qty = Number(nextConf.limit || 1);
                nextData.ts = ts;
            }

            ctx.model.boardData[fromKey] = ctx.model.getNullDataByPos(fromKey);
            ctx.model.boardData[toKey] = nextData;

            ctx.ctrl.updateMainItem?.(fromKey);
            ctx.ctrl.updateMainItem?.(toKey);
            if (typeof ctx.view.updataBoradRoundItem === 'function') {
                ctx.view.updataBoradRoundItem(toKey);
            }
            ctx.model.addItemHistory?.(nextId);

            // CRITICAL FIX: MG3MergeModel.callServerMerge checks `o && n && o.call(n, r)` (line 637)!
            // Passing the 5th argument `ctx.model` ensures the callback actually fires immediately.
            mergeBusy = true;
            const release = setTimeout(() => { mergeBusy = false; }, 900);
            ctx.model.callServerMerge(fromKey, toKey, '', function () {
                clearTimeout(release);
                mergeBusy = false;
            }, ctx.model);

            if (typeof ctx.view.checkMakerAuto === 'function') {
                ctx.view.checkMakerAuto();
            }

            sellsSinceProgress = 0;
            actionCount++;
            setStatus(label || ('🔗 دمج #' + fromEntry.id + ' → #' + nextId));
            return true;
        } catch (_e) {
            mergeBusy = false;
            return false;
        }
    }

    function executeProduce(ctx, makerEntry, reasonLabel) {
        try {
            const toKey = ctx.model.getEmptyGrid();
            if (!toKey) return false;

            const fromKey = makerEntry.key;
            const conf = makerEntry.conf;
            const t = String(conf.type || '');
            const isFree = NO_ENERGY_TYPES.has(t);
            const cost = isFree ? 0 : (t === TYPE_MAKER_ONCE ? 1 : Number(ctx.model.power_boost || 1));
            if (cost > 0) {
                const curEnergy = getEnergy();
                if (curEnergy !== null && (curEnergy < cost || (curEnergy - cost) < Number(cfg.energyLimit || 0))) {
                    return false;
                }
            }
            const outId = Number(ctx.model.getOutputId(makerEntry.id));
            if (!outId) return false;

            ctx.model.boardData[toKey] = ctx.model.getNewDataById(outId, false, toKey);
            ctx.model.boardData[fromKey].qty = Number(ctx.model.boardData[fromKey].qty || 1) - 1;

            if (ctx.model.boardData[fromKey].qty <= 0) {
                if (t === TYPE_MAKER_ONCE || BOX_TYPES.has(t)) {
                    const useId = Number(conf.use || 0);
                    if (useId > 0) {
                        ctx.model.boardData[fromKey] = ctx.model.getNewDataById(useId, false, fromKey);
                    } else {
                        ctx.model.boardData[fromKey] = ctx.model.getNullDataByPos(fromKey);
                    }
                } else if (t === TYPE_MAKER || t === TYPE_MAKER_AUTO) {
                    ctx.model.boardData[fromKey].ts = nowSec() + Number(conf.cd || 0);
                    ctx.model.boardData[fromKey].qty = Number(conf.limit || 1);
                }
            }

            ctx.ctrl.updateMainItem?.(fromKey);
            ctx.ctrl.updateMainItem?.(toKey);
            ctx.model.addItemHistory?.(outId);
            ctx.model.callServerProduction(fromKey, toKey, outId);

            // Verified in MG3MergeView.js:L501-L504 — deduct client energy accurately
            if (cost > 0 && _win.GF?.merge3Model) {
                const m3m = _win.GF.merge3Model;
                if (m3m.Energy >= m3m.energy_max && m3m.Energy - cost < m3m.energy_max && m3m.mData?.player) {
                    m3m.mData.player.energy_time = nowSec() + 5;
                }
                m3m.costEnergy?.(cost);
                _win.GF.merge3Controller?.updateTokenNum?.();
            }

            if (typeof ctx.view.checkMakerAuto === 'function') {
                ctx.view.checkMakerAuto();
            }

            actionCount++;
            setStatus(reasonLabel || ('🏭 إنتاج #' + outId + ' من #' + makerEntry.id));
            return true;
        } catch (_e) {
            return false;
        }
    }

    // ─── Free Cloud Unlock & Multi-Type Merge Logic (0 Energy) ───
    function tryUnlockLockedMerge(ctx, snap) {
        if (!snap.locked.length) return false;
        for (let i = 0; i < snap.locked.length; i++) {
            const target = snap.locked[i];
            if (target.isDeep || target.isBubble) continue;
            if (ctx.model.isLastId && ctx.model.isLastId(target.id)) continue;
            const list = snap.unlockedById.get(target.id);
            if (!list) continue;
            const src = list.find(e => !e.isBubble && e.key !== target.key);
            if (src) {
                return executeMerge(ctx, src, target, '🔓 فتح غيمة #' + target.id);
            }
        }
        return false;
    }

    function tryFreeBoxOrAutoMaker(ctx, snap) {
        if (!ctx.model.getEmptyGrid()) return false;
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (!NO_ENERGY_TYPES.has(String(e.conf.type || ''))) continue;
            if (isReadyOutput(ctx, e.key, e.data, e.conf, false)) {
                return executeProduce(ctx, e, '📦 فتح مجاني #' + e.id);
            }
        }
        return false;
    }

    // Merge duplicates that advance toward ANY active order's missing items (prioritized by ranked order)
    function tryMergeTowardTargets(ctx, snap, targetIds, protectedCounts) {
        if (!targetIds || !targetIds.length) return false;
        let best = null;
        for (const [id, list] of snap.unlockedById.entries()) {
            if (ctx.model.isLastId && ctx.model.isLastId(id)) continue;
            const usable = list.filter(e => !e.isBubble);
            if (usable.length < 2) continue;
            // Never merge away exact items already needed by active orders
            const exactNeed = protectedCounts ? (protectedCounts.get(id) || 0) : 0;
            if (usable.length - exactNeed < 2) continue;
            const nextId = Number(ctx.model.getNextLevelId(id));
            if (!nextId || nextId === id) continue;
            for (let i = 0; i < targetIds.length; i++) {
                const tId = targetIds[i];
                if (!canLineage(ctx.model, nextId, tId)) continue;
                const d = lineageDist(ctx.model, nextId, tId);
                if (!best || d < best.dist || (d === best.dist && nextId > best.nextId)) {
                    best = { from: usable[0], to: usable[1], dist: d, nextId, targetId: tId };
                }
            }
        }
        if (best) {
            return executeMerge(ctx, best.from, best.to, '🔗 دمج للهدف #' + best.targetId);
        }
        return false;
    }

    // Always merge matching Energy, Diamond, MergeCoin, and maker/maker_auto pairs (0 energy, always beneficial)
    function tryMergeMakersAndHelpItems(ctx, snap) {
        let best = null;
        for (const [id, list] of snap.unlockedById.entries()) {
            if (ctx.model.isLastId && ctx.model.isLastId(id)) continue;
            const usable = list.filter(e => !e.isBubble);
            if (usable.length < 2) continue;
            const conf = usable[0].conf;
            const t = String(conf.type || '');
            const isHelp = t === TYPE_HELP_ITEM;
            const isMergeableMaker = t === TYPE_MAKER || t === TYPE_MAKER_AUTO;
            if (!isHelp && !isMergeableMaker) continue;
            const nextId = Number(ctx.model.getNextLevelId(id));
            if (!nextId || nextId === id) continue;
            const score = (isMergeableMaker ? 1000 : 500) + (usable.length * 50) - Number(conf.level || 1);
            if (!best || score > best.score) {
                best = { from: usable[0], to: usable[1], score, id, kind: conf.kind || '', isMergeableMaker };
            }
        }
        if (best) {
            const tag = best.isMergeableMaker ? '⚙️ دمج مولد ' : '✨ دمج ';
            return executeMerge(ctx, best.from, best.to, tag + (best.kind || ('#' + best.id)));
        }
        return false;
    }

    // Merge ALL safe duplicate pairs across ALL item types on the board (not just 1 type!)
    function tryMergeAllDuplicates(ctx, snap, protectedCounts, includeMakersOrBoxesWhenFull) {
        let best = null;
        for (const [id, list] of snap.unlockedById.entries()) {
            if (ctx.model.isLastId && ctx.model.isLastId(id)) continue;
            const usable = list.filter(e => !e.isBubble);
            if (usable.length < 2) continue;
            const conf = usable[0].conf;
            const t = String(conf.type || '');

            // Never merge mix_item or split_item or maker_once automatically
            if (t === TYPE_MIX_ITEM || t === TYPE_SPLIT_ITEM || t === TYPE_MAKER_ONCE) continue;
            if (!includeMakersOrBoxesWhenFull && !isSafeDuplicateMergeType(conf)) continue;

            // Keep exact items directly required by active orders
            const exactNeed = protectedCounts ? (protectedCounts.get(id) || 0) : 0;
            if (usable.length - exactNeed < 2) continue;

            const isHelp = isItemUsableHelp(conf);
            const isMergeableMaker = t === TYPE_MAKER || t === TYPE_MAKER_AUTO;
            const isTool = t === TYPE_TOOL;
            const score = (isMergeableMaker ? 700 : (isHelp ? 500 : (isTool ? 400 : 0))) + (usable.length * 50) - Number(conf.level || 1);
            if (!best || score > best.score) {
                best = { from: usable[0], to: usable[1], score, id, kind: conf.kind || '' };
            }
        }
        if (best) {
            return executeMerge(ctx, best.from, best.to, '🔗 دمج ' + (best.kind || ('#' + best.id)));
        }
        return false;
    }

    function getItemStorageTarget(entry) {
        try {
            if (entry?.vi && typeof entry.vi.getStorageTarget === 'function') {
                const t = entry.vi.getStorageTarget();
                if (t) return t;
            }
        } catch (_e) {}
        const t = String(entry?.conf?.type || '');
        if (t === TYPE_TOOL_USE) return STORAGE_TOOL;
        if (t === TYPE_SPLIT_ITEM || t === TYPE_MIX_ITEM || BOX_TYPES.has(t)) return STORAGE_RARE;
        return STORAGE_ITEM;
    }

    function getEmptySlotCount(ctx, snap) {
        const h = Number(ctx?.model?.constructor?.H_MAX) || 7;
        const l = Number(ctx?.model?.constructor?.L_MAX) || 9;
        return Math.max(0, (h * l) - (snap ? snap.totalItems : 0));
    }

    function canWithdrawRare(model, id) {
        const qty = Number(model?.mgData?.rare_storage?.[id]) || 0;
        if (qty <= 0) return false;
        if (typeof model.getRareItemStorageIndex === 'function') {
            return !!model.getRareItemStorageIndex(id);
        }
        return true;
    }

    function isStoredMakerProducingTargets(ctx, conf, targetIds) {
        if (!conf || !isMakerType(conf) || !targetIds.length) return false;
        const boost = Number(ctx.model.power_boost || 1);
        const outs = parseProduceList(conf, boost);
        const outs1 = boost > 1 ? parseProduceList(conf, 1) : outs;
        for (let i = 0; i < targetIds.length; i++) {
            const gId = targetIds[i];
            if (outs.some(o => canLineage(ctx.model, o, gId)) || outs1.some(o => canLineage(ctx.model, o, gId))) {
                return true;
            }
        }
        return false;
    }

    function findStoredMakerEntry(ctx, snap, targetIds) {
        if (!cfg.autoWithdrawStorage || !targetIds || !targetIds.length) return null;
        const arr = ctx.model?.mgData?.item_storage;
        if (!Array.isArray(arr)) return null;
        const cap = getStorageCapacity(ctx) || arr.length;
        const now = nowSec();
        const goals = expandTargetGoals(ctx, snap, targetIds);
        // Only look in storage for goals that have NO ready unlocked maker on the board
        const needGoals = [];
        const hasAnyBoardMaker = new Set();
        for (let i = 0; i < goals.length; i++) {
            const gId = goals[i];
            if (findDirectMakerForTarget(ctx, snap, gId, true, true, 0)) continue;
            if (findDirectMakerForTarget(ctx, snap, gId, false, true, 0)) hasAnyBoardMaker.add(gId);
            needGoals.push(gId);
        }
        if (!needGoals.length) return null;

        let best = null;
        for (let i = 0; i < cap; i++) {
            const it = arr[i];
            if (!it || !Number(it.id)) continue;
            const id = Number(it.id);
            const conf = getConf(ctx.model, id);
            if (!conf || !isMakerType(conf)) continue;
            const matchedGoals = needGoals.filter(gId => isStoredMakerProducingTargets(ctx, conf, [gId]));
            if (!matchedGoals.length) continue;
            const isReady = (!it.ts || Number(it.ts) <= now) && (it.qty === undefined || Number(it.qty) > 0);
            const boardAlreadyHasCooling = matchedGoals.every(gId => hasAnyBoardMaker.has(gId));
            // Do not pull a cooling spare maker if the board already has one cooling for the same goal
            if (!isReady && boardAlreadyHasCooling) continue;
            const score = (isReady ? 1000 : 0) + (boardAlreadyHasCooling ? 0 : 200) + Number(conf.level || 0);
            if (!best || score > best.score) {
                best = { id, index: i, score, target: STORAGE_ITEM, isMaker: true };
            }
        }
        return best;
    }

    function buildActiveKeepSets(ctx, ranked, snap, protectedCounts) {
        const activeKinds = new Set();
        const activeMaxLvl = new Map();
        const allOrderKinds = new Set();
        const activeGoals = [];
        const allOrderGoals = [];
        const lockedIds = new Set();

        const addGoalList = (goals, targetSet, maxLvlMap) => {
            for (let i = 0; i < goals.length; i++) {
                const c = getConf(ctx.model, goals[i]);
                if (!c || !c.kind) continue;
                targetSet.add(c.kind);
                if (maxLvlMap) {
                    const lvl = Number(c.level) || 1;
                    if (lvl > (maxLvlMap.get(c.kind) || 0)) maxLvlMap.set(c.kind, lvl);
                }
            }
        };

        if (Array.isArray(ranked) && ranked.length) {
            const top = ranked[0];
            for (let i = 0; i < ranked.length; i++) {
                const r = ranked[i];
                const miss = r.info?.missing || [];
                if (!miss.length) continue;
                const goals = expandTargetGoals(ctx, snap, miss);
                for (let g = 0; g < goals.length; g++) allOrderGoals.push(goals[g]);
                addGoalList(goals, allOrderKinds, null);
                const isTopTier = i === 0 || (top.taskMatches > 0 && r.taskMatches === top.taskMatches);
                if (isTopTier) {
                    for (let g = 0; g < goals.length; g++) activeGoals.push(goals[g]);
                    addGoalList(goals, activeKinds, activeMaxLvl);
                }
            }
        }

        if ((cfg.mode === 'merge' || cfg.mode === 'both') && snap && snap.locked) {
            for (let i = 0; i < snap.locked.length; i++) {
                const l = snap.locked[i];
                if (!l.isDeep && !l.isBubble) lockedIds.add(l.id);
            }
        }

        const activeMakerKeys = new Set();
        const allOrderMakerKeys = new Set();
        if (snap && snap.unlocked) {
            for (let i = 0; i < snap.unlocked.length; i++) {
                const e = snap.unlocked[i];
                if (e.isBubble || !isMakerType(e.conf)) continue;
                if (activeGoals.length && isStoredMakerProducingTargets(ctx, e.conf, activeGoals)) {
                    activeMakerKeys.add(e.key);
                    allOrderMakerKeys.add(e.key);
                } else if (allOrderGoals.length && isStoredMakerProducingTargets(ctx, e.conf, allOrderGoals)) {
                    allOrderMakerKeys.add(e.key);
                }
            }
        }

        return {
            exactNeededCounts: protectedCounts || new Map(),
            activeKinds,
            activeMaxLvl,
            allOrderKinds,
            activeMakerKeys,
            allOrderMakerKeys,
            lockedIds
        };
    }

    function trySmartStore(ctx, snap, activeKeep, emergencyFull) {
        if (!cfg.autoStoreExcess || !snap || !snap.unlocked.length) return false;
        const freeItemSlot = typeof ctx.model.getPosInItemStorage === 'function' ? ctx.model.getPosInItemStorage() : -1;
        const nowMs = Date.now();
        const emptySlots = getEmptySlotCount(ctx, snap);
        const keep = activeKeep || buildActiveKeepSets(ctx, [], snap, new Map());

        const usableCounts = new Map();
        for (const [id, list] of snap.unlockedById.entries()) {
            let u = 0;
            for (let i = 0; i < list.length; i++) if (!list[i].isBubble) u++;
            usableCounts.set(id, u);
        }

        const cands = [];
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (e.isBubble || e.isLocked || e.isDeep) continue;
            const t = String(e.conf.type || '');
            if (t === TYPE_TOOL_USE) continue;
            if (isItemUsableHelp(e.conf)) continue;

            const target = getItemStorageTarget(e);
            if (target === STORAGE_ITEM && freeItemSlot < 0) continue;

            // Never store exact items required by active orders (unless excess copy)
            const exactNeed = keep.exactNeededCounts.get(e.id) || 0;
            const usable = usableCounts.get(e.id) || 0;
            if (exactNeed > 0 && usable <= exactNeed) continue;

            // Protect direct cloud-unlock twins in merge/both mode
            if (keep.lockedIds.has(e.id)) continue;

            // Anti-ping-pong cooldown unless board is completely full
            if (!emergencyFull) {
                const wAt = lastWithdrawnAt.get(e.id) || 0;
                if (wAt && (nowMs - wAt) < STORAGE_COOLDOWN_MS) continue;
            }

            const kind = String(e.conf.kind || '');
            const lvl = Number(e.conf.level) || 1;
            const isMaker = isMakerType(e.conf);
            const isRare = target === STORAGE_RARE;
            const isActiveLineage = keep.activeKinds.has(kind) && lvl <= (keep.activeMaxLvl.get(kind) || 99);
            const isOtherOrderLineage = !isActiveLineage && keep.allOrderKinds.has(kind);

            if (isRare) {
                // Rare storage is unlimited — safe to park unused split_item/mix_item/cooling boxes
                if (!emergencyFull && emptySlots > 12) continue;
                const isCooling = !!(e.data.ts && Number(e.data.ts) > nowSec());
                const isUnopenedFreeBox = NO_ENERGY_TYPES.has(t) && !isCooling && Number(e.data.qty || 0) > 0;
                if (isUnopenedFreeBox) continue;
                cands.push({ entry: e, target: STORAGE_RARE, score: 5000 + lvl });
                continue;
            }

            if (isMaker) {
                // Keep makers needed for active/all orders, maker_auto, and maker_once unless emergency
                if (keep.activeMakerKeys.has(e.key)) continue;
                if (t === TYPE_MAKER_AUTO) continue;
                if (!emergencyFull && (emptySlots > 4 || t === TYPE_MAKER_ONCE || keep.allOrderMakerKeys.has(e.key))) continue;
                if (emergencyFull && keep.allOrderMakerKeys.has(e.key)) continue;
                cands.push({ entry: e, target: STORAGE_ITEM, score: 1500 + (keep.allOrderMakerKeys.has(e.key) ? -1000 : 0) + lvl });
                continue;
            }

            // Never proactively store items that actively feed the current top order
            if (isActiveLineage && !emergencyFull) continue;
            // Only store secondary-order lineage items when board is very tight
            if (isOtherOrderLineage && !emergencyFull && emptySlots > 2) continue;

            // Avoid storing unrelated items that already have a mergeable twin (Phase 2 handles them)
            if (!emergencyFull && usable >= 2 && isSafeDuplicateMergeType(e.conf) && !(ctx.model.isLastId && ctx.model.isLastId(e.id))) continue;

            let score = 0;
            if (!isActiveLineage && !isOtherOrderLineage) {
                score = 3000 + (usable === 1 ? 200 : 0) + lvl;
            } else if (isOtherOrderLineage) {
                score = 1000 + lvl;
            } else {
                score = 100 + lvl;
            }
            cands.push({ entry: e, target: STORAGE_ITEM, score });
        }

        if (!cands.length) return false;
        cands.sort((a, b) => b.score - a.score);
        const pick = cands[0];
        const e = pick.entry;
        const pos = pick.target === STORAGE_ITEM ? freeItemSlot : 0;
        try {
            ctx.model.callServerMoveToStorage(e.key, pick.target, e.data, pos);
            lastStoredAt.set(e.id, nowMs);
            actionCount++;
            setStatus(pick.target === STORAGE_RARE ? ('🌟 تخزين ذكي (نادر) #' + e.id) : ('📦 تخزين ذكي #' + e.id));
            return true;
        } catch (_e) {
            return false;
        }
    }

    function tryWithdrawStorageForOrder(ctx, missingIds, snap, protectedCounts, allowPairMerge) {
        if (!cfg.autoWithdrawStorage) return false;
        const arr = ctx.model?.mgData?.item_storage;
        if (!Array.isArray(arr) && !missingIds?.length) return false;
        const toKey = ctx.model.getEmptyGrid();
        if (!toKey) return false;
        const cap = Array.isArray(arr) ? (getStorageCapacity(ctx) || arr.length) : 0;
        const nowMs = Date.now();

        const doWithdraw = (target, id, slotIndex, label) => {
            try {
                ctx.model.callServerMoveOutStorage(toKey, target, id, slotIndex);
                lastWithdrawnAt.set(id, nowMs);
                actionCount++;
                setStatus(label || ('📤 سحب من المخزن #' + id));
                return true;
            } catch (_e) {
                return false;
            }
        };

        if (missingIds && missingIds.length) {
            // Pass 1: exact item match in item_storage or rare_item_storage
            for (let i = 0; i < cap; i++) {
                const it = arr[i];
                if (!it || !Number(it.id)) continue;
                const id = Number(it.id);
                if (missingIds.indexOf(id) >= 0) {
                    if (doWithdraw(STORAGE_ITEM, id, i, '📤 سحب مطلوب #' + id)) return true;
                }
            }
            for (let i = 0; i < missingIds.length; i++) {
                const mId = Number(missingIds[i]);
                if (mId > 0 && canWithdrawRare(ctx.model, mId)) {
                    if (doWithdraw(STORAGE_RARE, mId, 0, '📤 سحب نادر مطلوب #' + mId)) return true;
                }
            }

            // Pass 2: maker/producer in item_storage needed for missing targets
            if (snap) {
                const mk = findStoredMakerEntry(ctx, snap, missingIds);
                if (mk && doWithdraw(mk.target, mk.id, mk.index, '📤 سحب مولد #' + mk.id)) return true;
            }

            // Pass 3: closest (highest-level) lower-level lineage match in item_storage
            let bestLin = null;
            for (let i = 0; i < cap; i++) {
                const it = arr[i];
                if (!it || !Number(it.id)) continue;
                const id = Number(it.id);
                const conf = getConf(ctx.model, id);
                if (!conf || isMakerType(conf)) continue;
                for (let j = 0; j < missingIds.length; j++) {
                    const mId = missingIds[j];
                    if (id === mId || !canLineage(ctx.model, id, mId)) continue;
                    const dist = lineageDist(ctx.model, id, mId);
                    if (!bestLin || dist < bestLin.dist || (dist === bestLin.dist && id > bestLin.id)) {
                        bestLin = { id, index: i, dist, mId };
                    }
                }
            }
            if (bestLin && doWithdraw(STORAGE_ITEM, bestLin.id, bestLin.index, '📤 سحب للهدف #' + bestLin.mId)) {
                return true;
            }
        }

        // Pass 4: pull mergeable twin from item_storage when board has room to merge immediately (frees 1 storage slot)
        if (allowPairMerge && cfg.autoMergeDuplicates && snap && snap.unlockedById && Array.isArray(arr)) {
            for (let i = 0; i < cap; i++) {
                const it = arr[i];
                if (!it || !Number(it.id)) continue;
                const id = Number(it.id);
                const sAt = lastStoredAt.get(id) || 0;
                if (sAt && (nowMs - sAt) < STORAGE_COOLDOWN_MS) continue;
                if (ctx.model.isLastId && ctx.model.isLastId(id)) continue;
                const conf = getConf(ctx.model, id);
                if (!conf || !isSafeDuplicateMergeType(conf)) continue;
                const t = String(conf.type || '');
                if (t === TYPE_MIX_ITEM || t === TYPE_SPLIT_ITEM || t === TYPE_MAKER_ONCE) continue;
                const list = snap.unlockedById.get(id);
                if (!list) continue;
                let usable = 0;
                for (let j = 0; j < list.length; j++) if (!list[j].isBubble) usable++;
                if (usable < 1) continue;
                const exactNeed = protectedCounts ? (protectedCounts.get(id) || 0) : 0;
                // Do not pull a twin if merging would consume an exact single order item on the board
                if (exactNeed > 0 && usable <= exactNeed) continue;
                if (doWithdraw(STORAGE_ITEM, id, i, '📤 سحب لدمج #' + id)) return true;
            }
        }
        return false;
    }

    function trySpaceRecovery(ctx, snap, protectedCounts, activeKeep) {
        // 1. Merge any safe duplicate first (0 energy, zero loss)
        if (tryMergeAllDuplicates(ctx, snap, protectedCounts, true)) return true;
        // 2. Store excess non-needed item into proper storage (rare_item for boxes/rare, item for normal)
        if (trySmartStore(ctx, snap, activeKeep, true)) return true;
        // 3. Strictly protected last resort: never sell order/cloud items, never sell at energy limit, never loop sells
        const curEnergy = getEnergy();
        if (curEnergy !== null && curEnergy <= Number(cfg.energyLimit || 0)) return false;
        if (sellsSinceProgress >= MAX_CONSECUTIVE_SELLS) return 'stop';
        const sellables = snap.unlocked.filter(e => {
            if (e.isBubble || isMakerType(e.conf) || isBoxType(e.conf) || isItemUsableHelp(e.conf)) return false;
            if (String(e.conf.type || '') !== TYPE_MERGE_ITEM) return false;
            if (isBuildingItem(ctx.model, e.id)) return false;
            if (protectedCounts && (protectedCounts.get(e.id) || 0) > 0) return false;
            if (activeKeep) {
                if (activeKeep.lockedIds && activeKeep.lockedIds.has(e.id)) return false;
                const kind = String(e.conf.kind || '');
                const lvl = Number(e.conf.level) || 1;
                if (kind && activeKeep.activeKinds && activeKeep.activeKinds.has(kind) && lvl <= (activeKeep.activeMaxLvl.get(kind) || 99)) return false;
                if (kind && activeKeep.allOrderKinds && activeKeep.allOrderKinds.has(kind)) return false;
            }
            return Number(e.conf.sale || 0) > 0;
        });
        sellables.sort((a, b) => Number(a.conf.level || 1) - Number(b.conf.level || 1) || Number(a.conf.sale || 0) - Number(b.conf.sale || 0));
        if (sellables.length) {
            const pick = sellables[0];
            try {
                ctx.model.callServerSell(pick.key, pick.id);
                sellsSinceProgress++;
                actionCount++;
                setStatus('🧹 بيع عنصر منخفض #' + pick.id + ' لفتح خانة');
                return true;
            } catch (_e) {}
        }
        const ts = nowSec();
        const hasPendingBubble = snap.unlocked.some(e => e.isBubble && e.data.ts && Number(e.data.ts) > ts);
        return hasPendingBubble ? false : 'stop';
    }

    // ─── Energy-Saving Multi-Hop Maker Picker (Peeks production_pool + resolves maker_once chains!) ───
    function findDirectMakerForTarget(ctx, snap, targetId, requireReady, noSideEffect, hopPenalty) {
        const boost = Number(ctx.model.power_boost || 1);
        let best = null;
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (!isMakerType(e.conf)) continue;
            const outs = parseProduceList(e.conf, boost);
            const outs1 = boost > 1 ? parseProduceList(e.conf, 1) : outs;
            const matchesCurrent = outs.some(o => canLineage(ctx.model, o, targetId));
            const matchesX1 = outs1.some(o => canLineage(ctx.model, o, targetId));
            if (!matchesCurrent && !matchesX1) continue;

            const ready = isReadyOutput(ctx, e.key, e.data, e.conf, true, noSideEffect);
            if (requireReady && !ready) continue;

            const nextDrop = peekNextPoolId(ctx.model, e.id, e.conf);
            const nextMatches = nextDrop > 0 && canLineage(ctx.model, nextDrop, targetId);
            const evalOuts = matchesCurrent ? outs : outs1;
            const minDist = evalOuts.reduce((acc, o) => Math.min(acc, lineageDist(ctx.model, o, targetId)), 999);
            const score = (ready ? 10000 : 0) + (nextMatches ? 5000 : 0) + (matchesCurrent ? 1000 : 0) - (hopPenalty || 0) - (minDist * 10) + Number(e.conf.level || 0);
            if (!best || score > best.score) {
                best = { entry: e, needsX1: !matchesCurrent && matchesX1, ready, nextMatches, goalId: targetId, score };
            }
        }
        return best;
    }

    function findBestMakerForTarget(ctx, snap, targetId, requireReady, noSideEffect, depth, visited) {
        const d = depth || 0;
        const direct = findDirectMakerForTarget(ctx, snap, targetId, requireReady, noSideEffect, d * 500);
        if (direct || d >= 3) return direct;
        ensureProducerGraph(ctx.model);
        const conf = getConf(ctx.model, targetId);
        if (!conf || !conf.kind) return null;
        const mos = makerOnceByOutKind.get(conf.kind);
        if (!mos || !mos.length) return null;
        const seen = visited || new Set();
        if (seen.has(targetId)) return null;
        seen.add(targetId);
        let best = null;
        for (let i = 0; i < mos.length; i++) {
            const mId = Number(mos[i].id);
            if (!mId || seen.has(mId)) continue;
            const sub = findBestMakerForTarget(ctx, snap, mId, requireReady, noSideEffect, d + 1, seen);
            if (sub && (!best || sub.score > best.score)) best = sub;
        }
        return best;
    }

    function isAnyMakerSyncingForTarget(ctx, snap, targetId) {
        if (typeof ctx.model.isPoolSyncing !== 'function') return false;
        const boost = Number(ctx.model.power_boost || 1);
        const goals = expandTargetGoals(ctx, snap, [targetId]);
        for (let i = 0; i < snap.unlocked.length; i++) {
            const e = snap.unlocked[i];
            if (!isMakerType(e.conf)) continue;
            const outs = parseProduceList(e.conf, boost);
            const outs1 = boost > 1 ? parseProduceList(e.conf, 1) : outs;
            const hit = goals.some(g => outs.some(o => canLineage(ctx.model, o, g)) || outs1.some(o => canLineage(ctx.model, o, g)));
            if (!hit) continue;
            const b = String(e.conf.type || '') === TYPE_MAKER ? String(boost) : '1';
            if (ctx.model.isPoolSyncing(e.id + '_' + b)) return true;
        }
        return false;
    }

    function ensurePowerBoostForTarget(ctx, makerPick) {
        if (!makerPick || !makerPick.needsX1) return false;
        if (Number(ctx.model.power_boost || 1) <= 1) return false;
        if (ctx.model.isSendMessage || ctx.model.isPowerBoosting || typeof ctx.model.callServerPowerBoost !== 'function') return false;
        try {
            let called = false;
            ctx.model.callServerPowerBoost(1, function () {
                called = true;
                if (running) scheduleTick(cfg.actionDelayMs);
            }, ctx.model);
            setTimeout(() => {
                if (!called && running && !destroyed) scheduleTick(cfg.idleDelayMs);
            }, 1500);
            setStatus('⚡ خفض المضاعف إلى x1 لتوفير الطاقة');
            return true;
        } catch (_e) {
            return false;
        }
    }

    // ─── Main Decision Tick (Strict Priority, Multi-Type Merging, Zero Stall) ───
    function scheduleTick(delayMs) {
        if (tickTimer) { clearTimeout(tickTimer); tickTimer = null; }
        if (!running || destroyed) return;
        tickTimer = setTimeout(runTick, Math.max(45, Number(delayMs) || cfg.idleDelayMs));
    }

    function runTick() {
        tickTimer = null;
        if (!running || destroyed) return;
        try {
            const ctx = getCtx();
            if (!isBoardOpen(ctx)) {
                // Auto-stop and hide when user leaves the merge view
                setPanelVisible(false);
                stop(true);
                return;
            }
            if (isNetBusy(ctx)) {
                scheduleTick(70);
                return;
            }

            const snap = scanBoard(ctx);
            const storageCounts = getStorageCounts(ctx.model, ctx);
            const orders = getActiveOrders(ctx);
            const ranked = rankOrders(ctx, orders, snap, storageCounts);
            const picked = ranked[0] || null;
            const protectedCounts = buildProtectedCounts(orders);
            const activeKeep = buildActiveKeepSets(ctx, ranked, snap, protectedCounts);
            const emptySlots = getEmptySlotCount(ctx, snap);

            // ── Phase 1: Zero-Energy Free Actions ──
            if (executeFinishTask(ctx)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeFinishOrders(ctx, ranked, snap)) { scheduleTick(cfg.actionDelayMs + 40); return; }
            if (tryMergeMakersAndHelpItems(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeUseHelpItems(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeStoreTools(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeBreakBubbles(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeCollectReward(ctx)) { scheduleTick(100); return; }
            if (tryFreeBoxOrAutoMaker(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }

            // ── Phase 2: Free Merges (0 Energy) ──
            // 2a. Unlock clouds directly with matching unlocked twins
            if (cfg.mode === 'merge' || cfg.mode === 'both') {
                if (tryUnlockLockedMerge(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            }
            // 2b. Merge toward ANY active order in priority order (including multi-hop maker_once goals!)
            if (cfg.mode === 'orders' || cfg.mode === 'both') {
                for (let i = 0; i < ranked.length; i++) {
                    const r = ranked[i];
                    if (r.info.missing.length) {
                        const goals = expandTargetGoals(ctx, snap, r.info.missing);
                        if (tryMergeTowardTargets(ctx, snap, goals, protectedCounts)) {
                            scheduleTick(cfg.actionDelayMs);
                            return;
                        }
                    }
                }
            }
            // 2c. Merge toward unlockable cloud items in 'merge' or 'both' mode
            if ((cfg.mode === 'merge' || cfg.mode === 'both') && snap.locked.length) {
                const lockedIds = snap.locked.filter(e => !e.isDeep && !e.isBubble).map(e => e.id);
                if (lockedIds.length && tryMergeTowardTargets(ctx, snap, lockedIds, protectedCounts)) {
                    scheduleTick(cfg.actionDelayMs);
                    return;
                }
            }
            // 2d. Merge ALL safe duplicate pairs across ALL types (merge_item, tool, help_item)
            if (cfg.autoMergeDuplicates && tryMergeAllDuplicates(ctx, snap, protectedCounts, false)) {
                scheduleTick(cfg.actionDelayMs);
                return;
            }

            // ── Phase 3: Smart Withdraw from Storage (exact, needed makers, closest lineage, mergeable twins) ──
            if (cfg.autoWithdrawStorage) {
                const hasEmpty = !!ctx.model.getEmptyGrid();
                for (let i = 0; i < ranked.length; i++) {
                    const r = ranked[i];
                    if (!r.info.missingOnBoard.length) continue;
                    const goals = expandTargetGoals(ctx, snap, r.info.missingOnBoard);
                    if (hasEmpty) {
                        if (tryWithdrawStorageForOrder(ctx, goals, snap, protectedCounts, false)) {
                            scheduleTick(cfg.actionDelayMs);
                            return;
                        }
                    } else if (cfg.autoStoreExcess) {
                        // Board is full: store an unused item first so a needed item/maker can come out
                        const hasNeededInStorage = goals.some(g => (storageCounts.get(g) || 0) > 0) || !!findStoredMakerEntry(ctx, snap, goals);
                        if (hasNeededInStorage && trySmartStore(ctx, snap, activeKeep, true)) {
                            scheduleTick(cfg.actionDelayMs);
                            return;
                        }
                    }
                }
                if (hasEmpty && emptySlots >= 2 && tryWithdrawStorageForOrder(ctx, [], snap, protectedCounts, true)) {
                    scheduleTick(cfg.actionDelayMs);
                    return;
                }
            }

            // ── Phase 3b: Proactive Smart Store (clear unused items when board gets crowded) ──
            if (cfg.autoStoreExcess && emptySlots <= 12 && trySmartStore(ctx, snap, activeKeep, false)) {
                scheduleTick(cfg.actionDelayMs);
                return;
            }

            // ── Phase 4: Space Recovery if Full ──
            if (!ctx.model.getEmptyGrid()) {
                const rec = trySpaceRecovery(ctx, snap, protectedCounts, activeKeep);
                if (rec === true) {
                    scheduleTick(cfg.actionDelayMs);
                    return;
                }
                if (rec === 'stop') {
                    stop(false);
                    setStatus('🛑 اللوحة ممتلئة — توقف لحماية العناصر والطاقة');
                    updateUI();
                    return;
                }
            }

            // ── Phase 5: Energy Limit Check ──
            const energy = getEnergy();
            if (energy !== null && energy <= Number(cfg.energyLimit || 0)) {
                stop(false);
                setStatus('⚡ وصلت لحد الطاقة (' + energy + ') — تم الإيقاف');
                updateUI();
                return;
            }

            // ── Phase 6: Energy-Spending Maker Execution (strict priority lock — no wasting energy on unrelated orders!) ──
            if (cfg.useMakers) {
                if (cfg.mode === 'orders' || cfg.mode === 'both') {
                    const pMode = cfg.orderPriority || 'tasks';
                    const top = ranked[0] || null;
                    const strictTop = top && top.info.missing.length > 0 && top.hasAnyMaker && (
                        manualOrderIndex !== null ||
                        (pMode === 'tasks' && top.taskMatches > 0) ||
                        (pMode === 'building' && top.reward.category === 'building') ||
                        (pMode === 'coins' && top.reward.category === 'coins')
                    );

                    for (let rIdx = 0; rIdx < ranked.length; rIdx++) {
                        const ord = ranked[rIdx];
                        if (!ord.info.missing.length) continue;
                        if (strictTop && rIdx > 0) {
                            if (manualOrderIndex !== null) break;
                            if (pMode === 'tasks' && ord.taskMatches !== top.taskMatches) break;
                            if (pMode === 'building' && ord.reward.category !== 'building') break;
                            if (pMode === 'coins' && ord.reward.category !== 'coins') break;
                        }
                        let chosen = null;
                        let chosenTarget = 0;
                        let waitingSync = false;
                        for (let i = 0; i < ord.info.missing.length; i++) {
                            const tId = ord.info.missing[i];
                            const mk = findBestMakerForTarget(ctx, snap, tId, true, false);
                            if (mk && (!chosen || mk.score > chosen.score)) {
                                chosen = mk;
                                chosenTarget = tId;
                            } else if (!mk && isAnyMakerSyncingForTarget(ctx, snap, tId)) {
                                waitingSync = true;
                            }
                        }
                        if (chosen) {
                            if (ensurePowerBoostForTarget(ctx, chosen)) return;
                            if (executeProduce(ctx, chosen.entry, '🏭 للطلب #' + ord.order.index + ' → #' + chosenTarget)) {
                                scheduleTick(cfg.actionDelayMs);
                                return;
                            }
                        }
                        if (waitingSync && (rIdx === 0 || strictTop)) {
                            setStatus('⏳ مزامنة مولد الطلب #' + ord.order.index);
                            scheduleTick(90);
                            return;
                        }
                    }
                    if (strictTop) {
                        setStatus('⏳ انتظار مولد الطلب #' + top.order.index);
                        scheduleTick(cfg.idleDelayMs);
                        return;
                    }
                }

                // Fallback to cloud targets in 'merge' or 'both' mode
                // In 'tasks' priority mode, avoid spending energy on unrelated random clouds
                if (cfg.mode === 'merge' || cfg.mode === 'both') {
                    const isTasksMode = (cfg.orderPriority || 'tasks') === 'tasks' && cfg.mode === 'both';
                    const taskGoalSet = new Set();
                    if (isTasksMode) {
                        for (let r = 0; r < ranked.length; r++) {
                            if (ranked[r].taskMatches > 0 || r === 0) {
                                const gs = expandTargetGoals(ctx, snap, ranked[r].info.missing);
                                for (let g = 0; g < gs.length; g++) taskGoalSet.add(gs[g]);
                            }
                        }
                    }
                    const lockedList = snap.locked.filter(e => {
                        if (e.isDeep || e.isBubble) return false;
                        if (!isTasksMode) return true;
                        if (isMakerType(e.conf) || isBuildingItem(ctx.model, e.id)) return true;
                        for (const gId of taskGoalSet) {
                            if (canLineage(ctx.model, e.id, gId)) return true;
                        }
                        return false;
                    });
                    for (let i = 0; i < lockedList.length; i++) {
                        const lId = lockedList[i].id;
                        const mk = findBestMakerForTarget(ctx, snap, lId, true);
                        if (mk) {
                            if (ensurePowerBoostForTarget(ctx, mk)) return;
                            if (executeProduce(ctx, mk.entry, '☁️ للغيمة #' + lId)) {
                                scheduleTick(cfg.actionDelayMs);
                                return;
                            }
                        }
                    }
                }
            }

            setStatus(picked ? ('⏸️ الطلب #' + picked.order.index + ' في الانتظار') : '✅ لا توجد طلبات متاحة');
            scheduleTick(cfg.idleDelayMs);
        } catch (_err) {
            scheduleTick(cfg.idleDelayMs);
        } finally {
            updateUI();
        }
    }

    function start() {
        if (running || destroyed) return;
        const ctx = getCtx();
        if (!isBoardOpen(ctx)) {
            setStatus('⏳ افتح مهمة الدمج أولاً');
            updateUI();
            return;
        }
        sellsSinceProgress = 0;
        running = true;
        setStatus('▶️ جاري التشغيل...');
        updateUI();
        scheduleTick(50);
    }

    function stop(silent) {
        running = false;
        if (tickTimer) { clearTimeout(tickTimer); tickTimer = null; }
        if (!silent) setStatus('⏸️ متوقف');
        updateUI();
    }

    // ─── Event-Driven Lifecycle Hooks (ZERO background polling!) ───
    function setPanelVisible(show) {
        panelVisible = !!show;
        if (show) {
            if (!rootEl) buildUI();
            if (rootEl) rootEl.style.display = 'block';
            updateUI();
        } else {
            if (rootEl) rootEl.style.display = 'none';
            if (running) stop(true);
        }
    }

    function wrapMethod(proto, methodName, afterFn) {
        if (!proto || typeof proto[methodName] !== 'function') return;
        const orig = proto[methodName];
        if (orig[HOOK_FLAG]) return;
        const wrapped = function () {
            const ret = orig.apply(this, arguments);
            try { afterFn.call(this, arguments); } catch (_e) {}
            return ret;
        };
        wrapped[HOOK_FLAG] = true;
        proto[methodName] = wrapped;
        unhookFns.push(() => {
            if (proto[methodName] === wrapped) proto[methodName] = orig;
        });
    }

    function resolveCls(name) {
        try {
            const sf = _win.SF || window.SF;
            if (sf && typeof sf.resolveClass === 'function') {
                const c = sf.resolveClass(name);
                if (c) return c;
            }
        } catch (_e) {}
        const gw = getGameWin();
        return gw[name] || (gw.egret?.getDefinitionByName ? gw.egret.getDefinitionByName(name) : null) || null;
    }

    function installLifecycleHooks() {
        const gw = getGameWin();
        const gf = gw.GF;
        const viewPairs = [
            resolveCls('MG3MergeView'),
            resolveCls('MG3GreeceMergeView'),
            gf?.mg3MergeController?.mainView?.constructor,
            gf?.mG3GreeceMergeController?.mainView?.constructor
        ];
        const ctrlPairs = [
            resolveCls('MG3MergeController'),
            resolveCls('MG3GreeceMergeController'),
            gf?.mg3MergeController?.constructor,
            gf?.mG3GreeceMergeController?.constructor
        ];

        let hookedView = false;
        const seen = new Set();
        for (const Cls of viewPairs) {
            if (!Cls || !Cls.prototype || seen.has(Cls.prototype)) continue;
            seen.add(Cls.prototype);
            wrapMethod(Cls.prototype, 'open', () => {
                if (!destroyed) setPanelVisible(true);
            });
            wrapMethod(Cls.prototype, 'onClose', () => {
                if (!destroyed && running) stop(true);
                if (!destroyed) setTimeout(() => {
                    if (!destroyed && !isBoardOpen(getCtx())) setPanelVisible(false);
                }, 0);
            });
            wrapMethod(Cls.prototype, 'doClose', () => {
                if (!destroyed && running) stop(true);
                if (!destroyed) setTimeout(() => {
                    if (!destroyed && !isBoardOpen(getCtx())) setPanelVisible(false);
                }, 0);
            });
            wrapMethod(Cls.prototype, 'close', () => {
                if (!destroyed && running) stop(true);
                if (!destroyed) setTimeout(() => {
                    if (!destroyed && !isBoardOpen(getCtx())) setPanelVisible(false);
                }, 0);
            });
            hookedView = true;
        }
        for (const Cls of ctrlPairs) {
            if (!Cls || !Cls.prototype || seen.has(Cls.prototype)) continue;
            seen.add(Cls.prototype);
            wrapMethod(Cls.prototype, 'openMainView', () => {
                if (!destroyed) setTimeout(() => {
                    if (!destroyed && isBoardOpen(getCtx())) setPanelVisible(true);
                }, 60);
            });
            wrapMethod(Cls.prototype, 'closeAll', () => {
                if (!destroyed && running) stop(true);
                if (!destroyed) setTimeout(() => {
                    if (!destroyed && !isBoardOpen(getCtx())) setPanelVisible(false);
                }, 0);
            });
        }
        return hookedView;
    }

    function destroy() {
        destroyed = true;
        stop(true);
        while (unhookFns.length) {
            try { unhookFns.pop()(); } catch (_e) {}
        }
        lineageCache.clear();
        distCache.clear();
        lastStoredAt.clear();
        lastWithdrawnAt.clear();
        if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
        rootEl = null;
        if (_win.__travelIslandMergeBot1 === api) delete _win.__travelIslandMergeBot1;
    }

    // ─── GPU-Lightweight RTL UI (Zero backdrop-filter, Zero heavy shadows) ───
    function injectStyles() {
        if (document.getElementById('sf-imv3-style')) return;
        const st = document.createElement('style');
        st.id = 'sf-imv3-style';
        st.textContent = [
            '#sf-imv3-panel{position:fixed;top:64px;right:12px;width:236px;z-index:2147483000;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:12px;font-family:Segoe UI,Tahoma,sans-serif;font-size:11px;direction:rtl;user-select:none;display:none}',
            '#sf-imv3-hdr{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:#1e293b;border-bottom:1px solid #334155;border-radius:12px 12px 0 0;cursor:move;font-weight:700}',
            '#sf-imv3-body{padding:8px 10px;display:flex;flex-direction:column;gap:7px}',
            '.sf-imv3-row{display:flex;align-items:center;justify-content:space-between;gap:6px}',
            '.sf-imv3-btn{flex:1;padding:6px 8px;border:1px solid #334155;border-radius:8px;background:#1e293b;color:#e2e8f0;font-weight:700;font-size:11px;cursor:pointer;text-align:center}',
            '.sf-imv3-btn.active{background:#2563eb;border-color:#60a5fa;color:#fff}',
            '.sf-imv3-btn.green{background:#16a34a;border-color:#4ade80;color:#fff}',
            '.sf-imv3-btn.amber{background:#ca8a04;border-color:#facc15;color:#fff}',
            '.sf-imv3-btn.danger{background:#dc2626;border-color:#f87171;color:#fff}',
            '.sf-imv3-sel,.sf-imv3-inp{flex:1;min-width:0;padding:4px 6px;border-radius:6px;border:1px solid #475569;background:#0b1220;color:#e2e8f0;font-size:11px}',
            '.sf-imv3-chk{display:flex;align-items:center;justify-content:space-between;font-size:10px;color:#cbd5e1;cursor:pointer}',
            '.sf-imv3-stat{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;text-align:center}',
            '.sf-imv3-card{background:#1e293b;border:1px solid #334155;border-radius:6px;padding:4px}',
            '.sf-imv3-card b{display:block;font-size:12px;color:#f8fafc}',
            '.sf-imv3-card span{font-size:9px;color:#94a3b8}',
            '#sf-imv3-status{background:#0b1220;border:1px solid #1e293b;border-radius:6px;padding:5px 7px;font-size:10px;color:#93c5fd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        ].join('');
        document.head.appendChild(st);
    }

    function buildUI() {
        if (rootEl || !document.body) return;
        injectStyles();
        const el = document.createElement('div');
        el.id = 'sf-imv3-panel';
        el.innerHTML = [
            '<div id="sf-imv3-hdr">',
            '<span>🧩 الدمج الذكي v3</span>',
            '<button id="sf-imv3-min" class="sf-imv3-btn" style="flex:0 0 auto;padding:2px 7px">_</button>',
            '</div>',
            '<div id="sf-imv3-body">',
            '<div class="sf-imv3-row">',
            '<button id="sf-imv3-toggle" class="sf-imv3-btn green">تشغيل</button>',
            '<button id="sf-imv3-reset" class="sf-imv3-btn" style="flex:0 0 auto;padding:6px 9px" title="إعادة تعيين">↺</button>',
            '</div>',
            '<div id="sf-imv3-status">متوقف</div>',
            '<div class="sf-imv3-row">',
            '<button data-mode="orders" class="sf-imv3-btn">طلبات فقط</button>',
            '<button data-mode="merge" class="sf-imv3-btn">غيوم فقط</button>',
            '<button data-mode="both" class="sf-imv3-btn">شامل</button>',
            '</div>',
            '<div class="sf-imv3-row">',
            '<button data-rew="coins" class="sf-imv3-btn">Coins</button>',
            '<button data-rew="building" class="sf-imv3-btn">أدوات البناء</button>',
            '</div>',
            '<div class="sf-imv3-row">',
            '<span style="font-size:10px;color:#94a3b8;white-space:nowrap">الأولوية:</span>',
            '<select id="sf-imv3-prio" class="sf-imv3-sel">',
            '<option value="tasks">مهام التطوير أولاً</option>',
            '<option value="coins">مكافآت العملات</option>',
            '<option value="building">مواد البناء</option>',
            '<option value="easy">الأسهل إنجازاً</option>',
            '<option value="bingo">مهام البينجو</option>',
            '<option value="all">توازن ذكي</option>',
            '</select>',
            '</div>',
            '<div class="sf-imv3-row">',
            '<span style="font-size:10px;color:#94a3b8;white-space:nowrap">حد الطاقة:</span>',
            '<input id="sf-imv3-elimit" class="sf-imv3-inp" type="number" min="0" max="9999" value="0">',
            '</div>',
            '<label class="sf-imv3-chk"><span>استخدام الجوائز تلقائياً</span><input id="sf-imv3-use" type="checkbox"></label>',
            '<label class="sf-imv3-chk"><span>دمج جميع المكررات</span><input id="sf-imv3-mdup" type="checkbox"></label>',
            '<label class="sf-imv3-chk"><span>التخزين الذكي</span><input id="sf-imv3-store" type="checkbox"></label>',
            '<label class="sf-imv3-chk"><span>السحب من المخزن</span><input id="sf-imv3-wdraw" type="checkbox"></label>',
            '<label class="sf-imv3-chk"><span>تسليم مهام التطوير</span><input id="sf-imv3-tasks" type="checkbox"></label>',
            '<label class="sf-imv3-chk"><span>إزالة الفقاعات المنتهية</span><input id="sf-imv3-bub" type="checkbox"></label>',
            '<div class="sf-imv3-stat">',
            '<div class="sf-imv3-card"><b id="sf-imv3-s-ord">—</b><span>الطلب</span></div>',
            '<div class="sf-imv3-card"><b id="sf-imv3-s-eng">—</b><span>الطاقة</span></div>',
            '<div class="sf-imv3-card"><b id="sf-imv3-s-brd">—</b><span>اللوحة</span></div>',
            '</div>',
            '</div>'
        ].join('');
        document.body.appendChild(el);
        rootEl = el;

        ui.toggle = el.querySelector('#sf-imv3-toggle');
        ui.status = el.querySelector('#sf-imv3-status');
        ui.ord = el.querySelector('#sf-imv3-s-ord');
        ui.eng = el.querySelector('#sf-imv3-s-eng');
        ui.brd = el.querySelector('#sf-imv3-s-brd');
        ui.body = el.querySelector('#sf-imv3-body');
        ui.modeBtns = Array.from(el.querySelectorAll('[data-mode]'));
        ui.rewBtns = Array.from(el.querySelectorAll('[data-rew]'));

        // Dragging
        const hdr = el.querySelector('#sf-imv3-hdr');
        let drag = null;
        hdr.addEventListener('mousedown', e => {
            if (e.target.tagName === 'BUTTON') return;
            drag = { sx: e.clientX, sy: e.clientY, left: el.offsetLeft, top: el.offsetTop };
            e.preventDefault();
        });
        const onMove = e => {
            if (!drag) return;
            el.style.right = 'auto';
            el.style.left = Math.max(0, drag.left + (e.clientX - drag.sx)) + 'px';
            el.style.top = Math.max(0, drag.top + (e.clientY - drag.sy)) + 'px';
        };
        const onUp = () => { drag = null; };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        unhookFns.push(() => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        });

        el.querySelector('#sf-imv3-min').addEventListener('click', () => {
            ui.body.style.display = ui.body.style.display === 'none' ? 'flex' : 'none';
        });

        ui.toggle.addEventListener('click', () => {
            if (running) stop(false); else start();
        });

        el.querySelector('#sf-imv3-reset').addEventListener('click', () => {
            manualOrderIndex = null;
            activeOrderIndex = null;
            lineageCache.clear();
            distCache.clear();
            lastStoredAt.clear();
            lastWithdrawnAt.clear();
            sellsSinceProgress = 0;
            actionCount = 0;
            setStatus('↺ تمت إعادة التعيين');
            updateUI();
        });

        ui.modeBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                cfg.mode = btn.getAttribute('data-mode');
                saveCfg();
                updateUI();
            });
        });

        ui.rewBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                cfg.rewardPriority = btn.getAttribute('data-rew');
                manualOrderIndex = null;
                activeOrderIndex = null;
                saveCfg();
                updateUI();
            });
        });

        const prioSel = el.querySelector('#sf-imv3-prio');
        prioSel.value = cfg.orderPriority;
        prioSel.addEventListener('change', () => {
            cfg.orderPriority = prioSel.value || 'tasks';
            manualOrderIndex = null;
            activeOrderIndex = null;
            saveCfg();
            updateUI();
        });

        const eInp = el.querySelector('#sf-imv3-elimit');
        eInp.value = String(cfg.energyLimit || 0);
        eInp.addEventListener('change', () => {
            const v = parseInt(eInp.value, 10);
            cfg.energyLimit = Number.isFinite(v) && v > 0 ? v : 0;
            eInp.value = String(cfg.energyLimit);
            saveCfg();
        });

        const bindChk = (id, key) => {
            const c = el.querySelector('#' + id);
            c.checked = !!cfg[key];
            c.addEventListener('change', () => {
                cfg[key] = !!c.checked;
                saveCfg();
            });
        };
        bindChk('sf-imv3-use', 'autoUseRewards');
        bindChk('sf-imv3-mdup', 'autoMergeDuplicates');
        bindChk('sf-imv3-store', 'autoStoreExcess');
        bindChk('sf-imv3-wdraw', 'autoWithdrawStorage');
        bindChk('sf-imv3-tasks', 'autoFinishTasks');
        bindChk('sf-imv3-bub', 'autoPopBubbles');

        el.style.display = panelVisible ? 'block' : 'none';
        updateUI();
    }

    function updateUI() {
        if (!rootEl || !panelVisible) return;
        const tTxt = running ? 'إيقاف' : 'تشغيل';
        if (ui.toggle.textContent !== tTxt) ui.toggle.textContent = tTxt;
        const tCls = 'sf-imv3-btn ' + (running ? 'danger' : 'green');
        if (ui.toggle.className !== tCls) ui.toggle.className = tCls;

        if (ui.status.textContent !== lastStatus) ui.status.textContent = lastStatus;

        for (let i = 0; i < ui.modeBtns.length; i++) {
            const b = ui.modeBtns[i];
            b.classList.toggle('active', b.getAttribute('data-mode') === cfg.mode);
        }
        for (let i = 0; i < ui.rewBtns.length; i++) {
            const b = ui.rewBtns[i];
            const r = b.getAttribute('data-rew');
            b.classList.remove('green', 'amber');
            if (r === cfg.rewardPriority) b.classList.add(r === 'coins' ? 'amber' : 'green');
        }

        const ordTxt = activeOrderIndex !== null ? ('#' + activeOrderIndex) : '—';
        if (ui.ord.textContent !== ordTxt) ui.ord.textContent = ordTxt;

        const eng = getEnergy();
        const engTxt = eng !== null ? String(eng) : '—';
        if (ui.eng.textContent !== engTxt) ui.eng.textContent = engTxt;

        try {
            const ctx = getCtx();
            if (isBoardOpen(ctx)) {
                const bd = ctx.model.boardData || {};
                let cnt = 0;
                for (const k in bd) { if (bd[k] && bd[k].id) cnt++; }
                const brdTxt = cnt + '/63';
                if (ui.brd.textContent !== brdTxt) ui.brd.textContent = brdTxt;
            }
        } catch (_e) {}
    }

    const api = {
        version: '3.0.0',
        start,
        stop,
        destroy,
        show: () => setPanelVisible(true),
        hide: () => setPanelVisible(false),
        getConfig: () => Object.assign({}, cfg),
        setConfig: (patch) => {
            Object.assign(cfg, patch || {});
            manualOrderIndex = null;
            activeOrderIndex = null;
            saveCfg();
            updateUI();
        }
    };

    _win.__travelIslandMergeBot1 = api;

    // Bind ONLY to game lifecycle events via SF.whenReady — NEVER show outside the merge task, ZERO polling!
    const syncNow = () => {
        if (destroyed) return;
        if (isBoardOpen(getCtx())) {
            if (document.body) setPanelVisible(true);
            else document.addEventListener('DOMContentLoaded', () => {
                if (!destroyed && isBoardOpen(getCtx())) setPanelVisible(true);
            }, { once: true });
        } else {
            setPanelVisible(false);
        }
    };

    const sfRef = _win.SF || window.SF;
    if (sfRef && typeof sfRef.whenReady === 'function') {
        sfRef.whenReady(installLifecycleHooks, syncNow);
    } else {
        installLifecycleHooks();
        syncNow();
    }
})();
