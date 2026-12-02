/**
 * How a name someone typed matches a Zalo name, so a message never goes to the wrong person.
 *
 * Javis issue #2061 (01/12/2026): a private message went to someone whose name only CONTAINED the name the owner
 * gave. Search used to be a plain substring test sorted by prefix, so "Quy" listed "Quỳnh" (a prefix hit) above
 * "Nguyễn Minh Quý", and the model took the first row. Every hit now says how it matched, whole-word hits rank above
 * pieces of a word, and `pickBest` names the one result that is safe to message, or none.
 */

/** Match strengths, strongest first. */
export const MATCH_RANK = Object.freeze({ exact: 0, words: 1, partial: 2 });

/**
 * Lowercase, drop Vietnamese diacritics (đ -> d) and turn punctuation and runs of spaces into one space.
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeName(text) {
    return String(text ?? "")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

/**
 * "exact" when the whole name is the query, "words" when the query is whole words of the name (a first name, a
 * surname and given name), "partial" when it is only part of a word ("quy" inside "quynh"), null when it is not there.
 * Accent-insensitive and case-insensitive.
 * @param {unknown} query
 * @param {unknown} name
 * @returns {"exact"|"words"|"partial"|null}
 */
export function matchName(query, name) {
    const q = normalizeName(query);
    const n = normalizeName(name);
    if (!q || !n) return null;
    if (n === q) return "exact";
    if (` ${n} `.includes(` ${q} `)) return "words";
    if (n.includes(q)) return "partial";
    return null;
}

/**
 * The stronger of several matches (a friend has a display name and a Zalo name), or null.
 * @param {Array<"exact"|"words"|"partial"|null>} matches
 * @returns {"exact"|"words"|"partial"|null}
 */
export function strongest(matches) {
    let best = null;
    for (const m of matches) {
        if (m && (best === null || MATCH_RANK[m] < MATCH_RANK[best])) best = m;
    }
    return best;
}

/**
 * Friends whose display name or Zalo name matches `query`, each with its `match`, strongest first and then by name:
 * a whole-word hit is never listed under a piece of a longer name (`friend search`).
 * @template {{ displayName?: string, zaloName?: string }} T
 * @param {T[]} friends
 * @param {string} query
 * @returns {Array<T & { match: "exact"|"words"|"partial" }>}
 */
export function rankFriends(friends, query) {
    const label = (f) => normalizeName(f.displayName || f.zaloName);
    return friends
        .map((f) => ({ ...f, match: strongest([matchName(query, f.displayName), matchName(query, f.zaloName)]) }))
        .filter((f) => f.match)
        .sort((a, b) => MATCH_RANK[a.match] - MATCH_RANK[b.match] || label(a).localeCompare(label(b)));
}

/**
 * The one hit it is safe to message without asking: the only exact match, or when there is none, the only whole-word
 * match. A piece of a word never qualifies. null when there is no such hit: the caller asks the user which one.
 * @template {{ match: string }} T
 * @param {T[]} hits - every hit, not only the first page
 * @returns {T|null}
 */
export function pickBest(hits) {
    for (const level of ["exact", "words"]) {
        const at = hits.filter((h) => h.match === level);
        if (at.length === 1) return at[0];
        if (at.length > 1) return null;
    }
    return null;
}
