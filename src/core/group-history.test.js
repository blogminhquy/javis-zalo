import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchGroupHistory, STOP_PAGING } from "./group-history.js";

const msg = (id, ts) => ({ data: { msgId: String(id), ts: String(ts) } });
const ids = (r) => r.groupMsgs.map((m) => m.data.msgId);

/** A fake zca-js api whose cloud service serves `pages` in order and records each call. */
function cloudApi(pages, extra = {}) {
    const calls = [];
    return {
        calls,
        async getCloudMessage(groupId, lastMsgId, options) {
            calls.push({ groupId, lastMsgId, options });
            const p = pages[calls.length - 1];
            if (p instanceof Error) throw p;
            if (!p) throw Object.assign(new Error("no more"), { code: STOP_PAGING });
            return p;
        },
        async getGroupChatHistory() {
            throw new Error("Request failed with status code 404");
        },
        ...extra,
    };
}

describe("fetchGroupHistory", () => {
    it("reads the cloud message service, not the removed history endpoint", async () => {
        const api = cloudApi([{ groupMsgs: [msg(3, 300), msg(2, 200)], hasMore: 0, lastMsgId: "2", isOld: 0 }]);
        const r = await fetchGroupHistory(api, "g1", 20);
        assert.equal(r.source, "cloud");
        assert.deepEqual(ids(r), ["2", "3"]);
        assert.equal(r.more, false);
        assert.deepEqual(api.calls, [{ groupId: "g1", lastMsgId: undefined, options: undefined }]);
    });

    it("pages back with lastMsgId and isOld until it has enough", async () => {
        const api = cloudApi([
            { groupMsgs: [msg(5, 500), msg(4, 400)], hasMore: 1, lastMsgId: "4", isOld: 1 },
            { groupMsgs: [msg(3, 300), msg(2, 200)], hasMore: 1, lastMsgId: "2", isOld: 1 },
            { groupMsgs: [msg(1, 100)], hasMore: 0, lastMsgId: "1", isOld: 1 },
        ]);
        const r = await fetchGroupHistory(api, "g1", 3);
        assert.deepEqual(ids(r), ["3", "4", "5"]);
        assert.equal(r.more, true);
        assert.equal(api.calls.length, 2);
        assert.deepEqual(api.calls[1], { groupId: "g1", lastMsgId: "4", options: { isOld: 1 } });
    });

    it("keeps the newest messages, oldest first, without duplicates across pages", async () => {
        const api = cloudApi([
            { groupMsgs: [msg(4, 400), msg(3, 300)], hasMore: 1, lastMsgId: "3", isOld: 0 },
            { groupMsgs: [msg(3, 300), msg(2, 200)], hasMore: 0, lastMsgId: "2", isOld: 0 },
        ]);
        const r = await fetchGroupHistory(api, "g1", 10);
        assert.deepEqual(ids(r), ["2", "3", "4"]);
        assert.equal(r.more, false);
    });

    it("stops on an empty filtered page or a cursor that does not move", async () => {
        const filtered = cloudApi([
            { groupMsgs: [msg(2, 200)], hasMore: 1, lastMsgId: "2", isOld: 0 },
            { groupMsgs: [], hasMore: 1, lastMsgId: "1", isOld: 0, isFiltered: 1 },
            { groupMsgs: [msg(1, 100)], hasMore: 0 },
        ]);
        const r1 = await fetchGroupHistory(filtered, "g1", 10);
        assert.deepEqual(ids(r1), ["2"]);
        assert.equal(r1.more, false);
        assert.equal(filtered.calls.length, 2);

        const stuck = cloudApi([
            { groupMsgs: [msg(2, 200)], hasMore: 1, lastMsgId: "2", isOld: 0 },
            { groupMsgs: [], hasMore: 1, lastMsgId: "2", isOld: 0 },
        ]);
        const r2 = await fetchGroupHistory(stuck, "g1", 10);
        assert.deepEqual(ids(r2), ["2"]);
        assert.equal(r2.more, false);
    });

    it("returns what it has when a later page fails, and -69 means nothing more", async () => {
        const broken = cloudApi([
            { groupMsgs: [msg(2, 200)], hasMore: 1, lastMsgId: "2", isOld: 0 },
            new Error("socket hang up"),
        ]);
        const r1 = await fetchGroupHistory(broken, "g1", 10);
        assert.deepEqual(ids(r1), ["2"]);
        assert.equal(r1.more, true);

        const done = cloudApi([{ groupMsgs: [msg(2, 200)], hasMore: 1, lastMsgId: "2", isOld: 0 }]);
        const r2 = await fetchGroupHistory(done, "g1", 10);
        assert.equal(r2.more, false);
    });

    it("falls back to the old endpoint when the first cloud read fails, and names both errors", async () => {
        const ok = cloudApi([new Error("Invalid URL")], {
            async getGroupChatHistory(groupId, count) {
                return { groupMsgs: [msg(1, 100)], more: 1, groupId, count };
            },
        });
        const r1 = await fetchGroupHistory(ok, "g1", 5);
        assert.equal(r1.source, "history");
        assert.deepEqual(ids(r1), ["1"]);
        assert.equal(r1.more, true);

        const both = cloudApi([new Error("Invalid URL")]);
        await assert.rejects(fetchGroupHistory(both, "g1", 5), /Invalid URL.*old history endpoint: .*404/);
    });

    it("uses the old endpoint on a zca-js without getCloudMessage", async () => {
        const api = {
            async getGroupChatHistory(groupId, count) {
                assert.equal(count, 7);
                return { groupMsgs: [msg(1, 100)], more: 0 };
            },
        };
        const r = await fetchGroupHistory(api, "g1", 7);
        assert.equal(r.source, "history");
        assert.equal(r.more, false);
    });
});
