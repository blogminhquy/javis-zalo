/**
 * Recent messages of a group, for `group history`.
 *
 * Zalo removed the `/api/group/history` endpoint behind zca-js `getGroupChatHistory`: from late 2026 every call
 * answers HTTP 404 ("Request failed with status code 404"), for every group and every account. zca-js 2.3.0
 * deprecated it and added `getCloudMessage`, which reads the cloud message service Zalo Web itself uses. One call
 * returns one page (up to 50 messages); older pages are asked for with the previous page's `lastMsgId` and `isOld`.
 *
 * The old endpoint is still tried when zca-js has no `getCloudMessage` (older than 2.3.0), or when the cloud read
 * fails on its first page, so nothing that worked before stops working.
 */

export const PAGE_SIZE = 50;
export const MAX_PAGES = 10;
/** zca-js: "the server has nothing more to load for this request, stop paging". */
export const STOP_PAGING = -69;

function msgId(m) {
    const d = m?.data || m || {};
    return String(d.msgId || d.cliMsgId || "");
}

function msgTs(m) {
    const d = m?.data || m || {};
    const n = Number(d.ts);
    return Number.isFinite(n) ? n : 0;
}

async function oldEndpoint(api, groupId, want) {
    const r = await api.getGroupChatHistory(groupId, want);
    return { groupMsgs: r?.groupMsgs || [], more: r?.more === 1, source: "history" };
}

/**
 * Up to `count` most recent messages of a group, oldest first, as `{ groupMsgs, more, source }`.
 * `more` is true when older messages exist. `source` is "cloud" or "history" (the old endpoint).
 */
export async function fetchGroupHistory(api, groupId, count = 20) {
    const want = Math.max(1, Math.floor(Number(count)) || 20);
    if (typeof api?.getCloudMessage !== "function") return oldEndpoint(api, groupId, want);

    let page;
    try {
        page = await api.getCloudMessage(groupId);
    } catch (cloudErr) {
        try {
            return await oldEndpoint(api, groupId, want);
        } catch (oldErr) {
            throw new Error(`${cloudErr?.message || cloudErr} (old history endpoint: ${oldErr?.message || oldErr})`);
        }
    }

    const byId = new Map();
    const keep = (p) => {
        for (const m of p?.groupMsgs || []) {
            const id = msgId(m) || `#${byId.size}`;
            if (!byId.has(id)) byId.set(id, m);
        }
    };
    keep(page);
    let more = page?.hasMore === 1;
    for (let i = 1; i < MAX_PAGES && byId.size < want && more; i++) {
        let next;
        try {
            next = await api.getCloudMessage(groupId, page.lastMsgId, { isOld: page.isOld });
        } catch (e) {
            // A later page failing still leaves the newest messages, which is what a caller asks for first.
            if (e?.code === STOP_PAGING) more = false;
            break;
        }
        const got = next?.groupMsgs || [];
        if (!got.length && (next?.isFiltered || next?.lastMsgId === page.lastMsgId)) {
            more = false;
            break;
        }
        keep(next);
        page = next;
        more = next?.hasMore === 1;
    }

    const newestFirst = [...byId.values()].sort((a, b) => msgTs(b) - msgTs(a));
    const groupMsgs = newestFirst.slice(0, want).reverse();
    return { groupMsgs, more: more || newestFirst.length > want, source: "cloud" };
}
