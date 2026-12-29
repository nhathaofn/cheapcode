// Pure state machine for the Egress settings page: snapshot, history, operation
// bookkeeping, notices, and the unsaved max-per-hour draft.

function create() {
    return {
        status: "loading",
        error: null,
        snapshot: null,
        history: null,
        op: { status: "idle" },
        notice: null,
        maxDraft: "",
        maxInvalid: false,
        maxDirty: false,
        lastServerMax: null,
    };
}

function parseMaxPerHour(text) {
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    if (!/^[0-9]+$/.test(trimmed)) return null;
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value) || value < 1) return null;
    return value;
}

function reduce(state, event) {
    if (event === null || typeof event !== "object") return state;
    switch (event.type) {
        case "load/start": {
            const hasSnapshot = state.snapshot !== null;
            return {
                ...state,
                status: hasSnapshot ? "ready" : "loading",
                error: null,
            };
        }
        case "load/success": {
            const snapshot = event.snapshot;
            const history = event.history;
            const serverMax = snapshot.settings.autoRotateMaxPerHour;
            if (state.maxDirty || state.maxInvalid) {
                const parsed = parseMaxPerHour(state.maxDraft);
                return {
                    ...state,
                    status: "ready",
                    error: null,
                    snapshot,
                    history,
                    maxInvalid: parsed === null,
                    maxDirty: parsed === null || parsed !== serverMax,
                    lastServerMax: serverMax,
                };
            }
            return {
                ...state,
                status: "ready",
                error: null,
                snapshot,
                history,
                maxDraft: String(serverMax),
                maxInvalid: false,
                maxDirty: false,
                lastServerMax: serverMax,
            };
        }
        case "load/disabled":
            return { ...create(), status: "unavailable" };
        case "load/error": {
            const error = event.error;
            if (state.snapshot !== null) {
                return {
                    ...state,
                    status: "ready",
                    error: null,
                    notice: { tone: "error", text: error },
                };
            }
            return { ...state, status: "error", error };
        }
        case "op/start":
            return { ...state, op: { status: "running", action: event.action }, notice: null };
        case "op/end":
            return { ...state, op: { status: "idle" } };
        case "notice":
            return { ...state, notice: event.notice === undefined ? null : event.notice };
        case "notice/clear":
            return { ...state, notice: null };
        case "editor/changed": {
            const maxDraft = event.text;
            const parsed = parseMaxPerHour(maxDraft);
            return {
                ...state,
                maxDraft,
                maxInvalid: parsed === null,
                maxDirty: parsed === null || state.lastServerMax === null || parsed !== state.lastServerMax,
            };
        }
        default:
            return state;
    }
}

function busy(state) {
    return state !== null && state.op.status === "running";
}

function shouldPoll(state) {
    if (state === null || state.status !== "ready" || state.snapshot === null) return false;
    if (state.op.status === "running") {
        const action = state.op.action;
        if (
            action === "setup" ||
            action === "test" ||
            action === "rotate" ||
            action === "stop" ||
            action === "mode" ||
            action === "protocol"
        ) {
            return true;
        }
    }
    const es = state.snapshot.egressState;
    if (es === null || typeof es !== "object") return false;
    if (es.installing !== undefined && es.installing !== null) return true;
    return es.phase === "starting" || es.phase === "rotating" || es.phase === "stopping";
}

module.exports = { create, reduce, parseMaxPerHour, busy, shouldPoll };
