// === ICELAND / MG3 SMART AUTO-MERGE ENGINE (Clean Rewrite, v2.0) ===
// Strictly bound to verified MG3MergeModel / MG3MergeController / MG3MergeView /
// MG3MergeItem / MG3MergeOrderItem / MG3TaskModel APIs.
(function () {
    'use strict';

    const _win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    // Cleanup previous instance cleanly
    try {
        if (_win.__travelIslandMergeBot1) {
            if (typeof _win.__travelIslandMergeBot1.destroy === 'function') {
                _win.__travelIslandMergeBot1.destroy();
            } else if (typeof _win.__travelIslandMergeBot1.stop === 'function') {
                _win.__travelIslandMergeBot1.stop(true);
            }
        }
    } catch (_e) {}

    // ─── Verified Game Constants (MG3MergeTypeConst / MG3MergeKindConst / MG3MergeStorageType) ───
    const TYPE_MAKER = 'maker';
    const TYPE_MAKER_AUTO = 'maker_auto';
    const TYPE_MAKER_ONCE = 'maker_once';
    const TYPE_HELP_ITEM = 'help_item';
    const TYPE_TOOL_USE = 'tool_use';
    const TYPE_SPLIT_ITEM = 'split_item';
    const TYPE_MIX_ITEM = 'mix_item';
    const NO_ENERGY_TYPES = new Set([
        'maker_auto', 'energybox1', 'energybox2', 'order_box',
        'box1', 'box2', 'box3', 'toolbox1', 'toolbox2'
    ]);
    const BOX_TYPES = new Set([
        'box1', 'box2', 'box3', 'mixbox1', 'mixbox2', 'mixbox3',
        'toolbox1', 'toolbox2', 'energybox1', 'energybox2', 'order_box'
    ]);
    const BUILDING_KINDS = new Set([
        'Brickwork', 'Woodplank', 'Masnory', 'IironNails', 'Paint'
    ]);
    const STORAGE_KEY = 'sf_iceland_smart_merge_v2';

    // ─── Configuration (persisted in localStorage) ───
    const cfg = {
        mode: 'both',                // 'orders' | 'merge' (clouds) | 'both'
        orderPriority: 'tasks',      // 'tasks' | 'coins' | 'building' | 'easy' | 'bingo' | 'all'
        rewardPriority: 'coins',     // 'coins' | 'building'
        energyLimit: 0,
        autoCollectRewards: true,
        autoUseRewards: true,
        autoStoreExcess: true,
        autoMergeBoxOutput: true,
        autoPopBubbles: true,
        autoFinishTasks: true,
        autoWithdrawStorage: true,
        prioritizeDevTasks: true,
        useMakers: true,
        autoFinishOrders: true,
        actionDelayMs: 65,
        idleDelayMs: 140
    };

    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        if (saved && typeof saved === 'object') {
            for (const k of Object.keys(cfg)) {
                if (Object.prototype.hasOwnProperty.call(saved, k)) cfg[k] = saved[k];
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
    let lastLog = '';
    let lastRewardAt = 0;
    let lastOrderFinishAt = 0;
    let lastCloudScanAt = 0;
    let rewardBusy = false;
    let mergeBusy = false;
    let uiSyncTimer = null;
    let rootEl = null;

    // Lightweight O(1) caches (cleared whenever board changes or every tick)
    const lineageCache = new Map();
    const distCache = new Map();

    // ─── Core Game Binding ───
    function getCtx() {
        const gf = _win.GF;
        if (!gf) return null;
        const m3 = gf.merge3Controller;
        const cands = [];
        if (gf.mg3MergeController) cands.push(gf.mg3MergeController);
        if (gf.mG3GreeceMergeController) cands.push(gf.mG3GreeceMergeController);

        for (let i = 0; i < cands.length; i++) {
            const c = cands[i];
            const v = c && (c.mainView || c.selfModel?.mainView);
            if (v && typeof v.isShow === 'function' && v.isShow()) {
                return { ctrl: c, model: c.selfModel, view: v, isGreece: c === gf.mG3GreeceMergeController };
            }
        }
        const mt = Number(m3?.selectMapType);
        const pick = (mt === 103 && gf.mG3GreeceMergeController)
            ? gf.mG3GreeceMergeController
            : (gf.mg3MergeController || gf.mG3GreeceMergeController);
        if (!pick || !pick.selfModel) return null;
        const view = pick.mainView || pick.selfModel.mainView || null;
        return { ctrl: pick, model: pick.selfModel, view, isGreece: pick === gf.mG3GreeceMergeController };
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
            if (typeof ServerTime !== 'undefined' && ServerTime.timestamp) {
                return Number(ServerTime.timestamp);
            }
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

    function getStorageCapacity() {
        try {
            return Number(_win.GF?.merge3Model?.mData?.player?.item_storage_level) || 0;
        } catch (_e) {
            return 0;
        }
    }

    function getStorageUsed(model) {
        const arr = model?.mgData?.item_storage;
        if (!Array.isArray(arr)) return 0;
        const cap = getStorageCapacity() || arr.length;
        let used = 0;
        for (let i = 0; i < cap; i++) {
            if (arr[i] && Number(arr[i].id) > 0) used++;
        }
        return used;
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
        const kind = String(conf.kind || '');
        const type = String(conf.type || '');
        return BUILDING_KINDS.has(kind) || type === TYPE_TOOL_USE;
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

    function isItemUsableHelp(conf) {
        if (!conf) return false;
        if (String(conf.type || '') !== TYPE_HELP_ITEM) return false;
        return Number(conf.use || 0) > 0;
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

    function isReadyOutput(ctx, key, data, conf, allowEnergyMaker) {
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
        const counts = new Map();
        const unlockedById = new Map();
        const lockedById = new Map();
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
            counts.set(id, (counts.get(id) || 0) + 1);
            if (isLocked || isDeep) {
                locked.push(entry);
                if (!lockedById.has(id)) lockedById.set(id, []);
                lockedById.get(id).push(entry);
            } else {
                unlocked.push(entry);
                if (!unlockedById.has(id)) unlockedById.set(id, []);
                unlockedById.get(id).push(entry);
            }
        }
        return { unlocked, locked, counts, unlockedById, lockedById, totalItems };
    }

    function getStorageCounts(model) {
        const m = new Map();
        const arr = model?.mgData?.item_storage;
        if (!Array.isArray(arr)) return m;
        const cap = getStorageCapacity() || arr.length;
        for (let i = 0; i < cap; i++) {
            const it = arr[i];
            if (it && Number(it.id) > 0) {
                const id = Number(it.id);
                m.set(id, (m.get(id) || 0) + 1);
            }
        }
        return m;
    }

    // ─── Development Tasks (Verified MG3TaskModel) ───
    function getDevTaskNeeds(ctx) {
        const needs = new Map();
        if (!cfg.prioritizeDevTasks || ctx.isGreece) return needs;
        try {
            const tm = _win.GF?.mG3TaskModel;
            if (!tm || !Array.isArray(tm.currTasks) || typeof tm.getTaskConfById !== 'function') return needs;
            for (let i = 0; i < tm.currTasks.length; i++) {
                const tConf = tm.getTaskConfById(tm.currTasks[i]);
                if (!tConf || !tConf.tool_spend) continue;
                String(tConf.tool_spend).split(',').forEach(part => {
                    const [idStr, qtyStr] = String(part).split(':');
                    const id = Number(idStr);
                    const qty = Number(qtyStr) || 1;
                    if (id > 0) needs.set(id, (needs.get(id) || 0) + qty);
                });
            }
        } catch (_e) {}
        return needs;
    }

    // ─── Reward Classification (Verified MG3MergeOrderItem) ───
    function parseOrderReward(model, order) {
        const raw = String(order?.reward || '');
        if (!raw) return { category: 'other', amount: 0 };
        const first = raw.split(',')[0].trim();
        const parts = first.split(':');
        const head = String(parts[0] || '').trim();
        const amount = Number(parts[1]) || 0;
        const headLow = head.toLowerCase();
        if (headLow === 'coins' || headLow === 'coin' || headLow.indexOf('coin') >= 0) {
            return { category: 'coins', amount };
        }
        const numId = Number(head);
        if (numId > 0 && isBuildingItem(model, numId)) {
            return { category: 'building', amount: amount || 1 };
        }
        if (/brick|wood|nail|paint|masn|build/.test(headLow)) {
            return { category: 'building', amount: amount || 1 };
        }
        return { category: 'other', amount };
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
        const avail = new Map();
        for (const [id, list] of snap.unlockedById.entries()) {
            const usable = list.filter(e => !e.isBubble).length;
            if (usable > 0) avail.set(id, usable);
        }
        for (const [id, q] of storageCounts.entries()) {
            avail.set(id, (avail.get(id) || 0) + q);
        }
        const missing = [];
        let have = 0;
        for (let i = 0; i < order.items.length; i++) {
            const needId = order.items[i];
            const cnt = avail.get(needId) || 0;
            if (cnt > 0) {
                avail.set(needId, cnt - 1);
                have++;
            } else {
                missing.push(needId);
            }
        }
        return { missing, have, total: order.items.length };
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

    function selectPriorityOrder(ctx, orders, snap, storageCounts) {
        if (!orders.length) {
            activeOrderIndex = null;
            return null;
        }
        if (manualOrderIndex !== null) {
            const manual = orders.find(o => o.index === Number(manualOrderIndex));
            if (manual) {
                activeOrderIndex = manual.index;
                return { order: manual, info: computeOrderMissing(manual, snap, storageCounts), reward: parseOrderReward(ctx.model, manual) };
            }
            manualOrderIndex = null;
        }

        const taskNeeds = getDevTaskNeeds(ctx);
        const mode = cfg.orderPriority || 'tasks';
        const rewPref = cfg.rewardPriority === 'building' ? 'building' : 'coins';

        const scored = orders.map(order => {
            const info = computeOrderMissing(order, snap, storageCounts);
            const reward = parseOrderReward(ctx.model, order);
            let taskMatches = 0;
            for (const itemId of order.items) {
                if (taskNeeds.has(itemId)) taskMatches += taskNeeds.get(itemId);
            }
            // Count ready makers that can produce something missing
            let hasReadyMaker = false;
            for (const mId of info.missing) {
                if (findBestMakerForTarget(ctx, snap, mId, true)) {
                    hasReadyMaker = true;
                    break;
                }
            }
            const rewardRank = reward.category === rewPref ? 0 : (reward.category === 'other' ? 1 : 2);
            const canProgress = info.missing.length === 0 || hasReadyMaker ? 1 : 0;
            return { order, info, reward, taskMatches, rewardRank, canProgress };
        });

        scored.sort((a, b) => {
            // 1. Complete orders first (0 missing)
            const aDone = a.info.missing.length === 0 ? 1 : 0;
            const bDone = b.info.missing.length === 0 ? 1 : 0;
            if (aDone !== bDone) return bDone - aDone;

            // 2. Strict Mode Priority (never skip a higher-tier priority order!)
            if (mode === 'tasks' && a.taskMatches !== b.taskMatches) return b.taskMatches - a.taskMatches;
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

            // 3. Reward preference button (Coins vs Construction Tools)
            if (a.rewardRank !== b.rewardRank) return a.rewardRank - b.rewardRank;

            // 4. Progressability (don't stall on an impossible order if another in same tier has a ready maker)
            if (a.canProgress !== b.canProgress) return b.canProgress - a.canProgress;

            // 5. Fewest missing items
            if (a.info.missing.length !== b.info.missing.length) return a.info.missing.length - b.info.missing.length;

            // 6. Highest reward amount
            if (a.reward.amount !== b.reward.amount) return b.reward.amount - a.reward.amount;

            // 7. Stable tie-break
            return a.order.index - b.order.index;
        });

        const best = scored[0];
        activeOrderIndex = best.order.index;
        return best;
    }

    // ─── Actions (Exact Verified Game Methods) ───
    function setStatus(text) {
        lastStatus = text;
        if (text !== lastLog) lastLog = text;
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
                actionCount++;
                setStatus('🏆 تسليم مهمة التطوير #' + tid);
                return true;
            }
        } catch (_e) {}
        return false;
    }

    function executeFinishOrders(ctx, orders, snap) {
        if (!cfg.autoFinishOrders) return false;
        if (Date.now() - lastOrderFinishAt < 200) return false;
        for (let i = 0; i < orders.length; i++) {
            const o = orders[i];
            if (o.isBingo) continue;
            const tags = canOrderFinishOnBoard(o, snap);
            if (!tags) continue;
            try {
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
            // Prefer merging lower-level Energy/Coin/Diamond if a pair exists!
            const hasPair = (snap.unlockedById.get(e.id) || []).filter(x => !x.isBubble).length >= 2;
            const isLast = !!(ctx.model.isLastId && ctx.model.isLastId(e.id));
            if (hasPair && !isLast) continue;
            try {
                ctx.model.callServerUse(e.key, e.id);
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
                    ctx.model.callServerMoveToStorage(e.key, 'tool', e.data, 0);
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
        if (Date.now() - lastRewardAt < 220) return false;
        const rew = ctx.model?.mgData?.reward;
        if (!Array.isArray(rew) || !rew.length) return false;
        if (!ctx.model.getEmptyGrid || !ctx.model.getEmptyGrid()) return false;
        if (typeof ctx.view.onItemReward !== 'function') return false;
        try {
            const before = rew.length;
            rewardBusy = true;
            setTimeout(() => { rewardBusy = false; }, 1500);
            ctx.view.onItemReward();
            if (rew.length < before) {
                lastRewardAt = Date.now();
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
            ctx.model.boardData[fromKey] = ctx.model.getNullDataByPos(fromKey);
            ctx.model.boardData[toKey] = ctx.model.getNewDataById(nextId, false, toKey);
            ctx.model.boardData[toKey].lock = false;
            ctx.model.boardData[toKey].addTime = ts;

            ctx.ctrl.updateMainItem?.(fromKey);
            ctx.ctrl.updateMainItem?.(toKey);
            if (typeof ctx.view.updataBoradRoundItem === 'function') {
                ctx.view.updataBoradRoundItem(toKey);
            }
            ctx.model.addItemHistory?.(nextId);

            mergeBusy = true;
            const release = setTimeout(() => { mergeBusy = false; }, 1200);
            ctx.model.callServerMerge(fromKey, toKey, '', () => {
                clearTimeout(release);
                mergeBusy = false;
            });
            actionCount++;
            setStatus(label || ('🔗 دمج ' + fromEntry.id + ' → ' + nextId));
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
            const outId = Number(ctx.model.getOutputId(makerEntry.id));
            if (!outId) return false;

            const fromKey = makerEntry.key;
            const conf = makerEntry.conf;
            ctx.model.boardData[toKey] = ctx.model.getNewDataById(outId, false, toKey);
            ctx.model.boardData[fromKey].qty = Number(ctx.model.boardData[fromKey].qty || 1) - 1;

            if (ctx.model.boardData[fromKey].qty <= 0) {
                const t = String(conf.type || '');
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
            actionCount++;
            setStatus(reasonLabel || ('🏭 إنتاج #' + outId + ' من #' + makerEntry.id));
            return true;
        } catch (_e) {
            return false;
        }
    }

    // ─── Free Cloud Unlock & Target-Chain Merge (0 Energy) ───
    function tryUnlockLockedMerge(ctx, snap) {
        if (!snap.locked.length) return false;
        for (let i = 0; i < snap.locked.length; i++) {
            const target = snap.locked[i];
            if (target.isDeep || target.isBubble) continue;
            const list = snap.unlockedById.get(target.id);
            if (!list) continue;
            const src = list.find(e => !e.isBubble && e.key !== target.key);
            if (src && !ctx.model.isLastId(src.id)) {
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

    function tryMergeTowardTargets(ctx, snap, targetIds) {
        if (!targetIds || !targetIds.length) return false;
        let best = null;
        for (const [id, list] of snap.unlockedById.entries()) {
            const usable = list.filter(e => !e.isBubble && !ctx.model.isLastId(e.id));
            if (usable.length < 2) continue;
            // Don't merge away an exact item that is still needed directly
            const exactNeedCount = targetIds.filter(t => t === id).length;
            if (usable.length - exactNeedCount < 2) continue;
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

    function tryMergeHelpfulSpace(ctx, snap, protectedIds, onlyWhenFull) {
        let best = null;
        for (const [id, list] of snap.unlockedById.entries()) {
            const usable = list.filter(e => !e.isBubble && !ctx.model.isLastId(e.id));
            if (usable.length < 2) continue;
            const conf = usable[0].conf;
            const isFreeKind = isItemUsableHelp(conf) || String(conf.type || '') === TYPE_TOOL_USE;
            if (!onlyWhenFull && !isFreeKind) continue;
            if (protectedIds && protectedIds.has(id) && usable.length < 3) continue;
            const score = (usable.length * 100) + (isFreeKind ? 500 : 0) - Number(conf.level || 1);
            if (!best || score > best.score) {
                best = { from: usable[0], to: usable[1], score, id };
            }
        }
        if (best) {
            return executeMerge(ctx, best.from, best.to, '🧹 دمج لتفريغ مساحة #' + best.id);
        }
        return false;
    }

    function tryWithdrawStorageForOrder(ctx, missingIds) {
        if (!cfg.autoWithdrawStorage || !missingIds.length) return false;
        const arr = ctx.model?.mgData?.item_storage;
        if (!Array.isArray(arr)) return false;
        const toKey = ctx.model.getEmptyGrid();
        if (!toKey) return false;
        const cap = getStorageCapacity() || arr.length;
        for (let i = 0; i < cap; i++) {
            const it = arr[i];
            if (!it || !Number(it.id)) continue;
            const id = Number(it.id);
            const match = missingIds.some(m => canLineage(ctx.model, id, m));
            if (match) {
                try {
                    ctx.model.callServerMoveOutStorage(toKey, 'item', id, i);
                    actionCount++;
                    setStatus('📤 سحب من المخزن #' + id);
                    return true;
                } catch (_e) {}
            }
        }
        return false;
    }

    function trySpaceRecovery(ctx, snap, protectedIds) {
        // 1. Merge any safe duplicates first (0 energy, zero loss!)
        if (tryMergeHelpfulSpace(ctx, snap, protectedIds, true)) return true;
        // 2. Store excess non-needed item into storage
        if (cfg.autoStoreExcess) {
            const pos = typeof ctx.model.getPosInItemStorage === 'function' ? ctx.model.getPosInItemStorage() : -1;
            if (pos >= 0) {
                const cands = snap.unlocked.filter(e => {
                    if (e.isBubble || isMakerType(e.conf) || isItemUsableHelp(e.conf)) return false;
                    if (protectedIds && protectedIds.has(e.id)) return false;
                    return true;
                });
                cands.sort((a, b) => Number(isBoxType(b.conf)) - Number(isBoxType(a.conf)) || Number(b.conf.level || 0) - Number(a.conf.level || 0));
                if (cands.length) {
                    const pick = cands[0];
                    try {
                        ctx.model.callServerMoveToStorage(pick.key, 'item', pick.data, pos);
                        actionCount++;
                        setStatus('📦 تخزين عنصر فائض #' + pick.id);
                        return true;
                    } catch (_e) {}
                }
            }
        }
        // 3. Last resort: sell lowest-level non-essential sellable item
        const sellables = snap.unlocked.filter(e => {
            if (e.isBubble || isMakerType(e.conf) || isBoxType(e.conf) || isItemUsableHelp(e.conf)) return false;
            if (isBuildingItem(ctx.model, e.id)) return false;
            if (protectedIds && protectedIds.has(e.id)) return false;
            return Number(e.conf.sale || 0) > 0;
        });
        sellables.sort((a, b) => Number(a.conf.level || 1) - Number(b.conf.level || 1) || Number(a.conf.sale || 0) - Number(b.conf.sale || 0));
        if (sellables.length) {
            const pick = sellables[0];
            try {
                ctx.model.callServerSell(pick.key, pick.id);
                actionCount++;
                setStatus('🧹 بيع عنصر منخفض #' + pick.id + ' لفتح خانة');
                return true;
            } catch (_e) {}
        }
        return false;
    }

    // ─── Energy-Saving Maker Picker (Peeks production_pool!) ───
    function findBestMakerForTarget(ctx, snap, targetId, requireReady) {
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

            const ready = isReadyOutput(ctx, e.key, e.data, e.conf, true);
            if (requireReady && !ready) continue;

            const nextDrop = peekNextPoolId(ctx.model, e.id, e.conf);
            const nextMatches = nextDrop > 0 && canLineage(ctx.model, nextDrop, targetId);
            const minDist = outs.reduce((acc, o) => Math.min(acc, lineageDist(ctx.model, o, targetId)), 999);
            const score = (ready ? 10000 : 0) + (nextMatches ? 5000 : 0) + (matchesCurrent ? 1000 : 0) - (minDist * 10) + Number(e.conf.level || 0);
            if (!best || score > best.score) {
                best = { entry: e, needsX1: !matchesCurrent && matchesX1, ready, nextMatches, score };
            }
        }
        return best;
    }

    function ensurePowerBoostForTarget(ctx, makerPick) {
        if (!makerPick || !makerPick.needsX1) return false;
        if (Number(ctx.model.power_boost || 1) <= 1) return false;
        if (ctx.model.isPowerBoosting || typeof ctx.model.callServerPowerBoost !== 'function') return false;
        try {
            ctx.model.callServerPowerBoost(1, () => {
                if (running) scheduleTick(cfg.actionDelayMs);
            }, ctx.model);
            setStatus('⚡ خفض المضاعف إلى x1 لتوفير الطاقة');
            return true;
        } catch (_e) {
            return false;
        }
    }

    // ─── Main Decision Tick (Strict Priority, Zero Wasted Energy) ───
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
                setStatus('⏳ في انتظار فتح لوحة الدمج...');
                scheduleTick(700);
                return;
            }
            if (isNetBusy(ctx)) {
                scheduleTick(75);
                return;
            }

            const snap = scanBoard(ctx);
            const storageCounts = getStorageCounts(ctx.model);
            const orders = getActiveOrders(ctx);
            const picked = selectPriorityOrder(ctx, orders, snap, storageCounts);
            const protectedIds = new Set();
            if (picked) picked.order.items.forEach(id => protectedIds.add(id));

            // ── Phase 1: Zero-Energy Free Actions ──
            if (executeFinishTask(ctx)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeFinishOrders(ctx, orders, snap)) { scheduleTick(cfg.actionDelayMs + 40); return; }
            if (executeUseHelpItems(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeStoreTools(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeBreakBubbles(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            if (executeCollectReward(ctx)) { scheduleTick(180); return; }
            if (tryFreeBoxOrAutoMaker(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }

            // ── Phase 2: Free Merges (0 Energy) ──
            if (cfg.mode === 'merge' || cfg.mode === 'both') {
                if (tryUnlockLockedMerge(ctx, snap)) { scheduleTick(cfg.actionDelayMs); return; }
            }
            if (picked && picked.info.missing.length) {
                if (tryMergeTowardTargets(ctx, snap, picked.info.missing)) {
                    scheduleTick(cfg.actionDelayMs);
                    return;
                }
            }
            if (cfg.autoMergeBoxOutput && tryMergeHelpfulSpace(ctx, snap, protectedIds, false)) {
                scheduleTick(cfg.actionDelayMs);
                return;
            }

            // ── Phase 3: Withdraw from Storage for Priority Order ──
            if (picked && picked.info.missing.length && tryWithdrawStorageForOrder(ctx, picked.info.missing)) {
                scheduleTick(cfg.actionDelayMs);
                return;
            }

            // ── Phase 4: Space Recovery if Full ──
            if (!ctx.model.getEmptyGrid()) {
                if (trySpaceRecovery(ctx, snap, protectedIds)) {
                    scheduleTick(cfg.actionDelayMs);
                    return;
                }
            }

            // ── Phase 5: Energy Check ──
            const energy = getEnergy();
            if (energy !== null && energy <= Number(cfg.energyLimit || 0)) {
                stop(false);
                setStatus('⚡ وصلت لحد الطاقة (' + energy + ') — تم الإيقاف');
                updateUI();
                return;
            }

            // ── Phase 6: Energy-Spending Maker Execution ──
            if (cfg.useMakers) {
                // In 'orders' or 'both' mode: ONLY spend energy on the #1 PRIORITY ORDER!
                if ((cfg.mode === 'orders' || cfg.mode === 'both') && picked && picked.info.missing.length) {
                    let chosen = null;
                    let chosenTarget = 0;
                    for (let i = 0; i < picked.info.missing.length; i++) {
                        const tId = picked.info.missing[i];
                        const mk = findBestMakerForTarget(ctx, snap, tId, true);
                        if (mk && (!chosen || mk.score > chosen.score)) {
                            chosen = mk;
                            chosenTarget = tId;
                        }
                    }
                    if (chosen) {
                        if (ensurePowerBoostForTarget(ctx, chosen)) return;
                        if (executeProduce(ctx, chosen.entry, '🏭 للطلب #' + picked.order.index + ' → #' + chosenTarget)) {
                            scheduleTick(cfg.actionDelayMs);
                            return;
                        }
                    }
                    setStatus('⏳ انتظار ميكر الطلب #' + picked.order.index);
                    scheduleTick(cfg.idleDelayMs);
                    return;
                }

                // In 'merge' (clouds-only) mode — OR in 'both' mode when NO orders exist:
                if (cfg.mode === 'merge' || (cfg.mode === 'both' && !picked)) {
                    if (snap.locked.length) {
                        const lockedIds = snap.locked.filter(e => !e.isDeep && !e.isBubble).map(e => e.id);
                        if (tryMergeTowardTargets(ctx, snap, lockedIds)) {
                            scheduleTick(cfg.actionDelayMs);
                            return;
                        }
                        for (let i = 0; i < lockedIds.length; i++) {
                            const mk = findBestMakerForTarget(ctx, snap, lockedIds[i], true);
                            if (mk) {
                                if (ensurePowerBoostForTarget(ctx, mk)) return;
                                if (executeProduce(ctx, mk.entry, '☁️ للغيمة #' + lockedIds[i])) {
                                    scheduleTick(cfg.actionDelayMs);
                                    return;
                                }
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
        running = true;
        setStatus('▶️ جاري التشغيل...');
        updateUI();
        scheduleTick(60);
    }

    function stop(silent) {
        running = false;
        if (tickTimer) { clearTimeout(tickTimer); tickTimer = null; }
        if (!silent) setStatus('⏸️ متوقف');
        updateUI();
    }

    function destroy() {
        destroyed = true;
        stop(true);
        if (uiSyncTimer) { clearInterval(uiSyncTimer); uiSyncTimer = null; }
        if (rootEl && rootEl.parentNode) rootEl.parentNode.removeChild(rootEl);
        rootEl = null;
        if (_win.__travelIslandMergeBot1 === api) delete _win.__travelIslandMergeBot1;
    }

    // ─── GPU-Lightweight RTL UI (Zero backdrop-filter, Zero heavy shadows) ───
    function injectStyles() {
        if (document.getElementById('sf-imv2-style')) return;
        const st = document.createElement('style');
        st.id = 'sf-imv2-style';
        st.textContent = [
            '#sf-imv2-panel{position:fixed;top:64px;right:12px;width:238px;z-index:2147483000;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:12px;font-family:Segoe UI,Tahoma,sans-serif;font-size:11px;direction:rtl;user-select:none}',
            '#sf-imv2-hdr{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:#1e293b;border-bottom:1px solid #334155;border-radius:12px 12px 0 0;cursor:move;font-weight:700}',
            '#sf-imv2-body{padding:8px 10px;display:flex;flex-direction:column;gap:7px}',
            '.sf-imv2-row{display:flex;align-items:center;justify-content:space-between;gap:6px}',
            '.sf-imv2-btn{flex:1;padding:6px 8px;border:1px solid #334155;border-radius:8px;background:#1e293b;color:#e2e8f0;font-weight:700;font-size:11px;cursor:pointer;text-align:center}',
            '.sf-imv2-btn.active{background:#2563eb;border-color:#60a5fa;color:#fff}',
            '.sf-imv2-btn.green{background:#16a34a;border-color:#4ade80;color:#fff}',
            '.sf-imv2-btn.amber{background:#ca8a04;border-color:#facc15;color:#fff}',
            '.sf-imv2-btn.danger{background:#dc2626;border-color:#f87171;color:#fff}',
            '.sf-imv2-sel,.sf-imv2-inp{flex:1;min-width:0;padding:4px 6px;border-radius:6px;border:1px solid #475569;background:#0b1220;color:#e2e8f0;font-size:11px}',
            '.sf-imv2-chk{display:flex;align-items:center;justify-content:space-between;font-size:10px;color:#cbd5e1;cursor:pointer}',
            '.sf-imv2-stat{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;text-align:center}',
            '.sf-imv2-card{background:#1e293b;border:1px solid #334155;border-radius:6px;padding:4px}',
            '.sf-imv2-card b{display:block;font-size:12px;color:#f8fafc}',
            '.sf-imv2-card span{font-size:9px;color:#94a3b8}',
            '#sf-imv2-status{background:#0b1220;border:1px solid #1e293b;border-radius:6px;padding:5px 7px;font-size:10px;color:#93c5fd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
        ].join('');
        document.head.appendChild(st);
    }

    function buildUI() {
        if (rootEl || !document.body) return;
        injectStyles();
        const el = document.createElement('div');
        el.id = 'sf-imv2-panel';
        el.innerHTML = [
            '<div id="sf-imv2-hdr">',
            '<span>🧩 الدمج الذكي v2</span>',
            '<button id="sf-imv2-min" class="sf-imv2-btn" style="flex:0 0 auto;padding:2px 7px">_</button>',
            '</div>',
            '<div id="sf-imv2-body">',
            '<div class="sf-imv2-row">',
            '<button id="sf-imv2-toggle" class="sf-imv2-btn green">تشغيل</button>',
            '<button id="sf-imv2-reset" class="sf-imv2-btn" style="flex:0 0 auto;padding:6px 9px" title="إعادة تعيين">↺</button>',
            '</div>',
            '<div id="sf-imv2-status">متوقف</div>',
            '<div class="sf-imv2-row">',
            '<button data-mode="orders" class="sf-imv2-btn">طلبات فقط</button>',
            '<button data-mode="merge" class="sf-imv2-btn">غيوم فقط</button>',
            '<button data-mode="both" class="sf-imv2-btn">شامل</button>',
            '</div>',
            '<div class="sf-imv2-row">',
            '<button data-rew="coins" class="sf-imv2-btn">Coins</button>',
            '<button data-rew="building" class="sf-imv2-btn">أدوات البناء</button>',
            '</div>',
            '<div class="sf-imv2-row">',
            '<span style="font-size:10px;color:#94a3b8;white-space:nowrap">الأولوية:</span>',
            '<select id="sf-imv2-prio" class="sf-imv2-sel">',
            '<option value="tasks">مهام التطوير أولاً</option>',
            '<option value="coins">مكافآت العملات</option>',
            '<option value="building">مواد البناء</option>',
            '<option value="easy">الأسهل إنجازاً</option>',
            '<option value="bingo">مهام البينجو</option>',
            '<option value="all">توازن ذكي</option>',
            '</select>',
            '</div>',
            '<div class="sf-imv2-row">',
            '<span style="font-size:10px;color:#94a3b8;white-space:nowrap">حد الطاقة:</span>',
            '<input id="sf-imv2-elimit" class="sf-imv2-inp" type="number" min="0" max="9999" value="0">',
            '</div>',
            '<label class="sf-imv2-chk"><span>استخدام الجوائز تلقائياً</span><input id="sf-imv2-use" type="checkbox"></label>',
            '<label class="sf-imv2-chk"><span>دمج فائض/مساحة</span><input id="sf-imv2-mbox" type="checkbox"></label>',
            '<label class="sf-imv2-chk"><span>التخزين الذكي</span><input id="sf-imv2-store" type="checkbox"></label>',
            '<label class="sf-imv2-chk"><span>السحب من المخزن</span><input id="sf-imv2-wdraw" type="checkbox"></label>',
            '<label class="sf-imv2-chk"><span>تسليم مهام التطوير</span><input id="sf-imv2-tasks" type="checkbox"></label>',
            '<label class="sf-imv2-chk"><span>إزالة الفقاعات المنتهية</span><input id="sf-imv2-bub" type="checkbox"></label>',
            '<div class="sf-imv2-stat">',
            '<div class="sf-imv2-card"><b id="sf-imv2-s-ord">—</b><span>الطلب</span></div>',
            '<div class="sf-imv2-card"><b id="sf-imv2-s-eng">—</b><span>الطاقة</span></div>',
            '<div class="sf-imv2-card"><b id="sf-imv2-s-brd">—</b><span>اللوحة</span></div>',
            '</div>',
            '</div>'
        ].join('');
        document.body.appendChild(el);
        rootEl = el;

        // Dragging
        const hdr = el.querySelector('#sf-imv2-hdr');
        let drag = null;
        hdr.addEventListener('mousedown', e => {
            if (e.target.tagName === 'BUTTON') return;
            drag = { sx: e.clientX, sy: e.clientY, left: el.offsetLeft, top: el.offsetTop };
            e.preventDefault();
        });
        window.addEventListener('mousemove', e => {
            if (!drag) return;
            el.style.right = 'auto';
            el.style.left = Math.max(0, drag.left + (e.clientX - drag.sx)) + 'px';
            el.style.top = Math.max(0, drag.top + (e.clientY - drag.sy)) + 'px';
        });
        window.addEventListener('mouseup', () => { drag = null; });

        // Minimize
        const body = el.querySelector('#sf-imv2-body');
        el.querySelector('#sf-imv2-min').addEventListener('click', () => {
            body.style.display = body.style.display === 'none' ? 'flex' : 'none';
        });

        // Start/Stop & Reset
        el.querySelector('#sf-imv2-toggle').addEventListener('click', () => {
            if (running) stop(false); else start();
        });
        el.querySelector('#sf-imv2-reset').addEventListener('click', () => {
            manualOrderIndex = null;
            activeOrderIndex = null;
            lineageCache.clear();
            distCache.clear();
            actionCount = 0;
            setStatus('↺ تمت إعادة التعيين');
            updateUI();
        });

        // Mode buttons
        el.querySelectorAll('[data-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                cfg.mode = btn.getAttribute('data-mode');
                saveCfg();
                updateUI();
            });
        });

        // Reward preference buttons
        el.querySelectorAll('[data-rew]').forEach(btn => {
            btn.addEventListener('click', () => {
                cfg.rewardPriority = btn.getAttribute('data-rew');
                manualOrderIndex = null;
                activeOrderIndex = null;
                saveCfg();
                updateUI();
            });
        });

        // Priority select
        const prioSel = el.querySelector('#sf-imv2-prio');
        prioSel.value = cfg.orderPriority;
        prioSel.addEventListener('change', () => {
            cfg.orderPriority = prioSel.value || 'tasks';
            manualOrderIndex = null;
            activeOrderIndex = null;
            saveCfg();
            updateUI();
        });

        // Energy limit
        const eInp = el.querySelector('#sf-imv2-elimit');
        eInp.value = String(cfg.energyLimit || 0);
        eInp.addEventListener('change', () => {
            const v = parseInt(eInp.value, 10);
            cfg.energyLimit = Number.isFinite(v) && v > 0 ? v : 0;
            eInp.value = String(cfg.energyLimit);
            saveCfg();
        });

        // Checkboxes
        const bindChk = (id, key) => {
            const c = el.querySelector('#' + id);
            c.checked = !!cfg[key];
            c.addEventListener('change', () => {
                cfg[key] = !!c.checked;
                saveCfg();
            });
        };
        bindChk('sf-imv2-use', 'autoUseRewards');
        bindChk('sf-imv2-mbox', 'autoMergeBoxOutput');
        bindChk('sf-imv2-store', 'autoStoreExcess');
        bindChk('sf-imv2-wdraw', 'autoWithdrawStorage');
        bindChk('sf-imv2-tasks', 'autoFinishTasks');
        bindChk('sf-imv2-bub', 'autoPopBubbles');

        updateUI();
    }

    function updateUI() {
        if (!rootEl) return;
        const toggleBtn = rootEl.querySelector('#sf-imv2-toggle');
        toggleBtn.textContent = running ? 'إيقاف' : 'تشغيل';
        toggleBtn.className = 'sf-imv2-btn ' + (running ? 'danger' : 'green');

        const statusEl = rootEl.querySelector('#sf-imv2-status');
        if (statusEl.textContent !== lastStatus) statusEl.textContent = lastStatus;

        rootEl.querySelectorAll('[data-mode]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-mode') === cfg.mode);
        });
        rootEl.querySelectorAll('[data-rew]').forEach(btn => {
            const r = btn.getAttribute('data-rew');
            btn.classList.remove('green', 'amber');
            if (r === cfg.rewardPriority) btn.classList.add(r === 'coins' ? 'amber' : 'green');
        });

        const ordEl = rootEl.querySelector('#sf-imv2-s-ord');
        const engEl = rootEl.querySelector('#sf-imv2-s-eng');
        const brdEl = rootEl.querySelector('#sf-imv2-s-brd');

        const ordTxt = activeOrderIndex !== null ? ('#' + activeOrderIndex) : '—';
        if (ordEl.textContent !== ordTxt) ordEl.textContent = ordTxt;

        const eng = getEnergy();
        const engTxt = eng !== null ? String(eng) : '—';
        if (engEl.textContent !== engTxt) engEl.textContent = engTxt;

        try {
            const ctx = getCtx();
            if (isBoardOpen(ctx)) {
                const bd = ctx.model.boardData || {};
                let cnt = 0;
                for (const k in bd) { if (bd[k] && bd[k].id) cnt++; }
                const brdTxt = cnt + '/63';
                if (brdEl.textContent !== brdTxt) brdEl.textContent = brdTxt;
            }
        } catch (_e) {}
    }

    const api = {
        version: '2.0.0',
        start,
        stop,
        destroy,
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

    // Mount cleanly when DOM is ready (no background polling loop)
    if (document.body) {
        buildUI();
    } else {
        document.addEventListener('DOMContentLoaded', buildUI, { once: true });
    }
})();
