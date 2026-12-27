import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyLabelEdits, conversationOfThread, createLabelEditor, DEFAULT_LABEL_COLOR } from "./label-edits.js";
import { registerTools } from "./mcp-tools.js";

/** A label table as zca-js getLabels() returns it, with one field this module does not know. */
function table() {
    return [
        {
            id: 1,
            text: "Customer",
            textKey: "STR_CUSTOMER",
            conversations: ["111", "g900"],
            color: "#D91B1B",
            offset: 0,
            emoji: "",
            createTime: 1,
            extra: "kept",
        },
        { id: 5, text: "Family", textKey: "", conversations: ["222"], color: "#f31bc8", offset: 3, emoji: "🏠" },
    ];
}
const edit = (...ops) => applyLabelEdits(table(), ops, { now: () => 42 });
const byId = (r, id) => r.labelData.find((l) => l.id === id);

describe("conversationOfThread", () => {
    it("writes a user id as is and a group id with its g", () => {
        assert.equal(conversationOfThread("111", 0), "111");
        assert.equal(conversationOfThread("900", 1), "g900");
        assert.equal(conversationOfThread("", 1), "");
    });
});

describe("applyLabelEdits", () => {
    it("create adds a label after the last one", () => {
        const r = edit({ op: "create", name: "  VIP   A ", color: "#0068ff" });
        assert.deepEqual(r.results, [{ op: "create", ok: true, changed: true, id: 6 }]);
        assert.deepEqual(byId(r, 6), {
            id: 6,
            text: "VIP A",
            textKey: "",
            conversations: [],
            color: "#0068ff",
            offset: 4,
            emoji: "",
            createTime: 42,
        });
        assert.equal(byId(edit({ op: "create", name: "X" }), 6).color, DEFAULT_LABEL_COLOR);
    });

    it("create of a name that is there gives that label back and changes nothing", () => {
        const r = edit({ op: "create", name: "customer" });
        assert.deepEqual(r.results, [{ op: "create", ok: true, changed: false, id: 1 }]);
        assert.equal(r.changed, false);
    });

    it("rename keeps the chats and every other field", () => {
        const r = edit({ op: "rename", id: 1, name: "Buyer" });
        assert.deepEqual(byId(r, 1), { ...table()[0], text: "Buyer", textKey: "" });
        assert.deepEqual(byId(r, 5), table()[1]);
    });

    it("rename to the name of another label is refused, to its own in another case is not", () => {
        assert.deepEqual(edit({ op: "rename", id: 1, name: "FAMILY" }).results, [
            { op: "rename", ok: false, error: "duplicate", id: 5 },
        ]);
        assert.equal(byId(edit({ op: "rename", id: 1, name: "CUSTOMER" }), 1).text, "CUSTOMER");
    });

    it("recolor and delete, by id or by name", () => {
        assert.equal(byId(edit({ op: "recolor", name: "family", color: "#4bc377" }), 5).color, "#4bc377");
        assert.equal(edit({ op: "recolor", id: 1, color: "#d91b1b" }).changed, false, "same color, another case");
        assert.deepEqual(
            edit({ op: "delete", id: 1 }).labelData.map((l) => l.id),
            [5],
        );
        assert.equal(edit({ op: "delete", id: 99 }).changed, false, "deleting what is gone is done already");
    });

    it("assign moves the chat: one label per chat", () => {
        const r = edit({ op: "assign", id: 5, threadId: "900", threadType: 1 });
        assert.deepEqual(byId(r, 1).conversations, ["111"]);
        assert.deepEqual(byId(r, 5).conversations, ["222", "g900"]);
        assert.equal(edit({ op: "assign", id: 5, threadId: "222", threadType: 0 }).changed, false);
    });

    it("clear takes the chat off its label, and a user id is never read as a group", () => {
        assert.deepEqual(byId(edit({ op: "clear", threadId: "111", threadType: 0 }), 1).conversations, ["g900"]);
        assert.equal(edit({ op: "clear", threadId: "900", threadType: 0 }).changed, false);
    });

    it("a label made in the same list can be used right away, by its name", () => {
        const r = edit({ op: "create", name: "New" }, { op: "assign", name: "New", threadId: "111", threadType: 0 });
        assert.deepEqual(byId(r, 6).conversations, ["111"]);
        assert.deepEqual(byId(r, 1).conversations, ["g900"]);
    });

    it("one bad edit does not stop the others", () => {
        const r = edit(
            { op: "assign", id: 77, threadId: "1", threadType: 0 },
            { op: "rename", id: 1, name: " " },
            { op: "recolor", id: 1, color: "red" },
            { op: "assign", id: 1, threadId: "", threadType: 0 },
            { op: "constructor" },
            { op: "delete", id: 5 },
        );
        assert.deepEqual(
            r.results.map((x) => x.error || "ok"),
            ["not_found", "bad_name", "bad_color", "bad_thread", "bad_op", "ok"],
        );
        assert.equal(r.labelData.length, 1);
    });

    it("the table given is not touched, and garbage entries survive", () => {
        const input = [...table(), null];
        const r = applyLabelEdits(input, [{ op: "delete", id: 1 }]);
        assert.deepEqual(input, [...table(), null]);
        assert.equal(r.labelData.length, 2);
    });
});

/** A fake Zalo account: versioned table, refuses a write made on an old version. */
function account(labelData = table()) {
    const zalo = {
        labelData,
        version: 7,
        writes: 0,
        beforeWrite: null,
        getLabels: async () => ({ labelData: structuredClone(zalo.labelData), version: zalo.version }),
        updateLabels: async (payload) => {
            zalo.beforeWrite?.();
            if (payload.version !== zalo.version) throw new Error("version mismatch");
            zalo.writes++;
            zalo.labelData = structuredClone(payload.labelData);
            zalo.version++;
            return { labelData: structuredClone(zalo.labelData), version: zalo.version };
        },
    };
    return zalo;
}

describe("createLabelEditor", () => {
    it("writes once, with the version it read", async () => {
        const zalo = account();
        const r = await createLabelEditor(zalo)([
            { op: "rename", id: 1, name: "Buyer" },
            { op: "assign", id: 5, threadId: "111", threadType: 0 },
        ]);
        assert.equal(zalo.writes, 1);
        assert.equal(r.raw.version, 8);
        assert.equal(zalo.labelData[0].text, "Buyer");
    });

    it("writes nothing when nothing changes", async () => {
        const zalo = account();
        const r = await createLabelEditor(zalo)([{ op: "rename", id: 1, name: "Customer" }]);
        assert.equal(r.changed, false);
        assert.equal(zalo.writes, 0);
    });

    it("a change made in the app at the same moment is kept", async () => {
        const zalo = account();
        zalo.beforeWrite = () => {
            zalo.beforeWrite = null;
            zalo.labelData[1].text = "Relatives";
            zalo.version++;
        };
        await createLabelEditor(zalo)([{ op: "rename", id: 1, name: "Buyer" }]);
        assert.deepEqual(
            zalo.labelData.map((l) => l.text),
            ["Buyer", "Relatives"],
        );
    });

    it("a write that went through although its answer was lost counts as done", async () => {
        const zalo = account();
        const write = zalo.updateLabels;
        zalo.updateLabels = async (p) => {
            await write(p);
            throw new Error("socket hang up");
        };
        const r = await createLabelEditor(zalo)([{ op: "create", name: "VIP" }]);
        assert.equal(r.changed, true);
        assert.equal(r.results[0].ok, true);
        assert.equal(zalo.labelData.length, 3, "and it is not made twice");
    });

    it("a write Zalo refuses for another reason fails with Zalo's words, tried once", async () => {
        const zalo = account();
        let tries = 0;
        zalo.updateLabels = async () => {
            tries++;
            throw new Error("too many labels");
        };
        await assert.rejects(createLabelEditor(zalo)([{ op: "create", name: "VIP" }]), /too many labels/);
        assert.equal(tries, 1);
    });

    it("gives up after three writes", async () => {
        const zalo = account();
        let tries = 0;
        zalo.beforeWrite = () => {
            tries++;
            zalo.version++;
        };
        await assert.rejects(createLabelEditor(zalo)([{ op: "create", name: "VIP" }]), /version mismatch/);
        assert.equal(tries, 3);
    });

    it("an answer without a label list is never written over", async () => {
        const zalo = account();
        zalo.getLabels = async () => ({ version: 7 });
        await assert.rejects(createLabelEditor(zalo)([{ op: "create", name: "VIP" }]), /no label list/);
        assert.equal(zalo.writes, 0);
    });

    it("two callers run one after the other, and a failure does not block the next", async () => {
        const zalo = account();
        const run = createLabelEditor(zalo);
        await Promise.all([run([{ op: "create", name: "A" }]), run([{ op: "create", name: "B" }])]);
        assert.deepEqual(
            zalo.labelData.map((l) => l.text),
            ["Customer", "Family", "A", "B"],
        );
        const read = zalo.getLabels;
        zalo.getLabels = async () => {
            throw new Error("offline");
        };
        await assert.rejects(run([{ op: "create", name: "C" }]), /offline/);
        zalo.getLabels = read;
        await run([{ op: "create", name: "C" }]);
        assert.equal(zalo.labelData.length, 5);
    });
});

describe("zalo_edit_labels tool", () => {
    function tools(api) {
        const handlers = {};
        const specs = {};
        const server = { registerTool: (name, spec, fn) => ((handlers[name] = fn), (specs[name] = spec)) };
        registerTools(server, api, {}, {}, {}, null, null, null);
        return { handlers, specs };
    }
    const parse = (r) => JSON.parse(r.content[0].text);

    it("edits, and the next cached read shows it", async () => {
        const zalo = account();
        const { handlers } = tools(zalo);
        await handlers.zalo_get_labels({ refresh: false });
        const out = parse(await handlers.zalo_edit_labels({ ops: [{ op: "assign", id: 5, threadId: "111" }] }));
        assert.equal(out.changed, true);
        assert.equal(out.version, 8);
        const seen = parse(await handlers.zalo_get_labels({ threadId: "111", refresh: false }));
        assert.equal(seen.cached, true);
        assert.deepEqual(
            seen.labels.map((l) => l.name),
            ["Family"],
        );
    });

    it("a Zalo error comes back as a tool error", async () => {
        const zalo = account();
        zalo.updateLabels = async () => {
            throw new Error("not logged in");
        };
        const r = await tools(zalo).handlers.zalo_edit_labels({ ops: [{ op: "delete", id: 1 }] });
        assert.equal(r.isError, true);
        assert.match(r.content[0].text, /not logged in/);
    });

    it("the schema takes a user chat by default and refuses an unknown op", () => {
        const schema = tools(account()).specs.zalo_edit_labels.inputSchema;
        assert.equal(schema.parse({ ops: [{ op: "clear", threadId: "1" }] }).ops[0].threadType, 0);
        assert.equal(schema.safeParse({ ops: [{ op: "wipe" }] }).success, false);
        assert.equal(schema.safeParse({ ops: [] }).success, false);
    });
});
