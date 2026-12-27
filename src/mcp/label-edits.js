/**
 * Change the owner's Zalo conversation labels ("thẻ phân loại") (1.18.0): create, rename, recolor or delete a label,
 * put one on a chat, take it off.
 *
 * Zalo has no call for one label. `updateLabels` writes the WHOLE table with the version it was read at, so an edit is
 * always read, change, write. Two rules keep that safe:
 *   - the table is read fresh right before every write and every field this module does not know is kept, so a change
 *     the owner made in the app a second ago, and the chats of the other labels, survive;
 *   - when Zalo refuses the write, the table is read again. If its version moved (the app wrote at the same moment),
 *     the edits are worked out anew on the new table. Every edit is "make it so", so repeating one that already went
 *     through changes nothing.
 *
 * A chat carries ONE label in Zalo: putting a label on a chat takes it off every other label, as the app does.
 *
 * Kept free of zca-js imports so the rules can be unit-tested in isolation.
 */

/** What one edit can do. */
export const LABEL_OPS = ["create", "rename", "recolor", "delete", "assign", "clear"];

/** Color of a new label when the caller gives none (the blue of Zalo's own default labels). */
export const DEFAULT_LABEL_COLOR = "#0068ff";

/** Writes tried before giving up when another device keeps changing the labels at the same time. */
export const MAX_WRITES = 3;

/** One edit list never needs more than this; a longer one is a caller bug. */
export const MAX_OPS = 500;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** A label name as Zalo shows it: one line, no spaces around. */
export function cleanLabelName(name) {
    return String(name ?? "")
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .trim();
}

const nameKey = (name) => cleanLabelName(name).toLowerCase();

/**
 * Zalo's conversation id for a thread: the user id of a 1-1 chat, "g" + group id for a group.
 * @param {string} threadId
 * @param {number} threadType - 0 user, 1 group
 */
export function conversationOfThread(threadId, threadType) {
    const id = String(threadId ?? "").trim();
    if (!id) return "";
    return Number(threadType) === 1 ? `g${id}` : id;
}

const conversationsOf = (label) => (Array.isArray(label.conversations) ? label.conversations : []);
const nextNumber = (labels, field) => labels.reduce((max, l) => Math.max(max, Number(l[field]) || 0), 0) + 1;

/**
 * Apply edits to a Zalo label table. Pure: the input is not touched.
 *
 * Each result says what happened to its edit: `{ op, ok, changed, id }`, or `{ op, ok: false, error }` with `error` one
 * of `not_found`, `duplicate`, `bad_name`, `bad_color`, `bad_thread`, `bad_op`. One edit that cannot be done does not
 * stop the others.
 * @param {Array<object>} labelData - `labelData` of zca-js getLabels()
 * @param {Array<object>} ops
 * @param {{ now?: () => number }} [opts]
 * @returns {{ labelData: Array<object>, changed: boolean, results: Array<object> }}
 */
export function applyLabelEdits(labelData, ops, { now = () => Date.now() } = {}) {
    let labels = (Array.isArray(labelData) ? labelData : []).map((l) => (l && typeof l === "object" ? { ...l } : l));
    const real = () => labels.filter((l) => l && typeof l === "object");
    const byName = (name) => real().find((l) => nameKey(l.text) === nameKey(name));
    /** The label an edit points at: by id when it gives one, else by name. */
    const target = (op) => {
        if (op.id !== undefined && op.id !== null) return real().find((l) => String(l.id) === String(op.id));
        return cleanLabelName(op.name) ? byName(op.name) : undefined;
    };

    const doOne = {
        create(op) {
            const name = cleanLabelName(op.name);
            if (!name) return { ok: false, error: "bad_name" };
            if (op.color && !HEX_COLOR.test(op.color)) return { ok: false, error: "bad_color" };
            const there = byName(name);
            if (there) return { ok: true, changed: false, id: there.id };
            const label = {
                id: nextNumber(real(), "id"),
                text: name,
                textKey: "",
                conversations: [],
                color: op.color || DEFAULT_LABEL_COLOR,
                offset: nextNumber(real(), "offset"),
                emoji: "",
                createTime: now(),
            };
            labels.push(label);
            return { ok: true, changed: true, id: label.id };
        },
        rename(op) {
            const label = real().find((l) => String(l.id) === String(op.id));
            const name = cleanLabelName(op.name);
            if (!name) return { ok: false, error: "bad_name" };
            if (!label) return { ok: false, error: "not_found" };
            const other = byName(name);
            if (other && other !== label) return { ok: false, error: "duplicate", id: other.id };
            if (label.text === name) return { ok: true, changed: false, id: label.id };
            label.text = name;
            // `textKey` is Zalo's translation key of a built-in label ("Friends" on an English phone). Left on a
            // renamed one, the app could keep showing the built-in name.
            if (label.textKey) label.textKey = "";
            return { ok: true, changed: true, id: label.id };
        },
        recolor(op) {
            const label = target(op);
            if (!HEX_COLOR.test(String(op.color ?? ""))) return { ok: false, error: "bad_color" };
            if (!label) return { ok: false, error: "not_found" };
            if (String(label.color).toLowerCase() === op.color.toLowerCase())
                return { ok: true, changed: false, id: label.id };
            label.color = op.color;
            return { ok: true, changed: true, id: label.id };
        },
        delete(op) {
            const label = target(op);
            if (!label) return { ok: true, changed: false, id: op.id ?? null };
            labels = labels.filter((l) => l !== label);
            return { ok: true, changed: true, id: label.id };
        },
        assign(op) {
            const conv = conversationOfThread(op.threadId, op.threadType);
            if (!conv) return { ok: false, error: "bad_thread" };
            const label = target(op);
            if (!label) return { ok: false, error: "not_found" };
            let changed = false;
            for (const l of real()) {
                const held = conversationsOf(l);
                const has = held.includes(conv);
                if (l === label && !has) {
                    l.conversations = [...held, conv];
                    changed = true;
                } else if (l !== label && has) {
                    l.conversations = held.filter((c) => c !== conv);
                    changed = true;
                }
            }
            return { ok: true, changed, id: label.id };
        },
        clear(op) {
            const conv = conversationOfThread(op.threadId, op.threadType);
            if (!conv) return { ok: false, error: "bad_thread" };
            let changed = false;
            for (const l of real()) {
                const held = conversationsOf(l);
                if (!held.includes(conv)) continue;
                l.conversations = held.filter((c) => c !== conv);
                changed = true;
            }
            return { ok: true, changed };
        },
    };

    const results = (Array.isArray(ops) ? ops : []).map((op) => {
        const run = Object.hasOwn(doOne, String(op?.op)) ? doOne[op.op] : null;
        return { op: op?.op ?? null, ...(run ? run(op) : { ok: false, error: "bad_op" }) };
    });
    return { labelData: labels, changed: results.some((r) => r.changed), results };
}

/**
 * Read the labels, apply the edits, write them back when something changed. Edits run one after another in this
 * process, so two callers never write over each other.
 * @param {{ getLabels: () => Promise<object>, updateLabels: (payload: object) => Promise<object> }} api
 * @param {{ now?: () => number }} [opts]
 * @returns {(ops: Array<object>) => Promise<{ raw: object, changed: boolean, results: Array<object> }>}
 */
export function createLabelEditor(api, { now = () => Date.now() } = {}) {
    let tail = Promise.resolve();

    async function edit(ops) {
        let raw = await api.getLabels();
        for (let write = 1; ; write++) {
            // No table in the answer is a broken read, not an account without labels: writing on top of it would wipe
            // every label the owner has.
            if (!Array.isArray(raw?.labelData)) throw new Error("Zalo sent no label list, nothing was changed");
            const next = applyLabelEdits(raw.labelData, ops, { now });
            if (!next.changed) return { raw, changed: write > 1, results: next.results };
            try {
                const saved = await api.updateLabels({ labelData: next.labelData, version: raw.version });
                return {
                    raw: {
                        labelData: Array.isArray(saved?.labelData) ? saved.labelData : next.labelData,
                        version: saved?.version ?? null,
                        lastUpdateTime: saved?.lastUpdateTime ?? null,
                    },
                    changed: true,
                    results: next.results,
                };
            } catch (e) {
                if (write >= MAX_WRITES) throw e;
                const again = await api.getLabels();
                // The table did not move, so nobody else wrote: Zalo refused this change itself. Trying it again would
                // get the same answer.
                if (again?.version === raw.version) throw e;
                raw = again;
            }
        }
    }

    return function run(ops) {
        const mine = tail.then(() => edit(ops));
        tail = mine.catch(() => {});
        return mine;
    };
}
