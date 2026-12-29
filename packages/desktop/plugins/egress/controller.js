// Controller for the Egress settings page: owns the state machine instance, talks to the
// server's experimental egress API, polls while a tunnel operation runs, and exposes the
// action handlers the view and init wire up.

let _machine = null;
function getMachine() {
    if (_machine === null) _machine = require("./machine.js");
    return _machine;
}

let _format = null;
function getFormat() {
    if (_format === null) _format = require("./format.js");
    return _format;
}

let _view = null;
function getView() {
    if (_view === null) _view = require("./view.js");
    return _view;
}

const SETTING_LABELS = {
    autoRotate: "behavior.autoRotate.title",
    autoRotateMaxPerHour: "behavior.maxPerHour.title",
    resumeAfterRotation: "behavior.resume.title",
    egressIdentity: "behavior.identity.title",
    egress: "mode.mode.title",
    warpProtocol: "warpProtocol.title",
};

const SETTINGS_PATH = "/api/experimental/egress/settings";
const MODE_PATH = "/api/experimental/egress/mode";
const SETUP_PATH = "/api/experimental/egress/setup";
const TEST_PATH = "/api/experimental/egress/test";
const ROTATE_PATH = "/api/experimental/egress/rotate";
const STOP_PATH = "/api/experimental/egress/stop";
const HISTORY_PATH = "/api/experimental/egress/history";
const BURNED_CLEAR_PATH = "/api/experimental/egress/burned/clear";
const RESET_LIMITS_PATH = "/api/experimental/egress/reset-limits";
const HISTORY_CLEAR_PATH = "/api/experimental/egress/history/clear";

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstString() {
    for (let i = 0; i < arguments.length; i++) {
        const value = arguments[i];
        if (typeof value === "string" && value.length > 0) return value;
    }
    return null;
}

function create(deps) {
    const I18n = deps.I18n;
    const Server = deps.Server;
    const Toast = deps.Toast;
    const maxEditor = deps.maxEditor;
    const rev = deps.rev;

    let state = null;
    let disposed = false;
    let pollGen = 0;
    let pollHandle = null;
    let pollFailures = 0;

    function machine() {
        return getMachine();
    }

    function format() {
        return getFormat();
    }

    function fire() {
        if (!disposed) rev.Fire();
    }

    function apply(event) {
        if (disposed || state === null) return;
        state = machine().reduce(state, event);
    }

    async function request(method, path, body, timeout) {
        let res;
        try {
            res = await Server.RequestAsync(method, path, body === undefined ? null : body, { timeout });
        } catch (_err) {
            return { ok: false, status: 0, body: null, disabled: false, error: I18n.T("error.noServer") };
        }
        if (!isObject(res)) {
            return { ok: false, status: 0, body: null, disabled: false, error: I18n.T("error.noServer") };
        }
        let json = res.json;
        if (isObject(json)) {
            const keys = Object.keys(json);
            if (keys.length === 1 && keys[0] === "data") {
                json = json.data;
            }
        }
        const status = typeof res.status === "number" ? res.status : 0;
        const bodyValue = isObject(json) ? json : null;
        if (res.ok === true) {
            if (bodyValue === null) {
                return { ok: false, status, body: null, disabled: false, error: I18n.T("error.invalidResponse") };
            }
            return { ok: true, status, body: bodyValue, disabled: false, error: null };
        }
        const message = bodyValue !== null ? firstString(bodyValue.message) : null;
        const bodyError = bodyValue !== null ? firstString(bodyValue.error) : null;
        const resError = firstString(res.error);
        const raw = message !== null ? message : bodyError !== null ? bodyError : resError;
        let error;
        if (status === 0) {
            error = message !== null ? message : I18n.T("error.noServer");
        } else {
            error = raw !== null ? raw : I18n.T("error.http", { status });
        }
        const lower = raw !== null ? raw.toLowerCase() : "";
        const disabled =
            status === 503 &&
            ((bodyValue !== null && bodyValue.service === "egress") || lower.indexOf("disabled") !== -1);
        return { ok: false, status, body: bodyValue, disabled, error };
    }

    function validSettings(body) {
        if (!isObject(body)) return false;
        if (!isObject(body.settings)) return false;
        if (typeof body.settings.autoRotateMaxPerHour !== "number" || !Number.isFinite(body.settings.autoRotateMaxPerHour)) {
            return false;
        }
        if (!isObject(body.egressState)) return false;
        if (!isObject(body.sources)) return false;
        if (!Array.isArray(body.dependencies)) return false;
        if (!isObject(body.proxy)) return false;
        return true;
    }

    function validHistory(body) {
        if (!isObject(body)) return false;
        return Array.isArray(body.rotations) && Array.isArray(body.burned) && Array.isArray(body.usage);
    }

    async function fetchBoth() {
        const results = await Promise.all([
            request("GET", SETTINGS_PATH, null, 15),
            request("GET", HISTORY_PATH, null, 15),
        ]);
        const settingsRes = results[0];
        const historyRes = results[1];
        if (settingsRes.disabled || historyRes.disabled) {
            return { kind: "disabled" };
        }
        if (!settingsRes.ok) {
            return { kind: "error", error: settingsRes.error || I18n.T("error.unknown") };
        }
        if (!historyRes.ok) {
            return { kind: "error", error: historyRes.error || I18n.T("error.unknown") };
        }
        if (!validSettings(settingsRes.body) || !validHistory(historyRes.body)) {
            return { kind: "error", error: I18n.T("error.invalidResponse") };
        }
        return { kind: "success", snapshot: settingsRes.body, history: historyRes.body };
    }

    function syncEditorDraft() {
        if (state === null) return;
        if (maxEditor.Text() !== state.maxDraft) {
            maxEditor.SetText(state.maxDraft);
        }
    }

    async function loadAll() {
        if (disposed) return;
        const result = await fetchBoth();
        if (disposed || state === null) return;
        if (result.kind === "disabled") {
            apply({ type: "load/disabled" });
            stopPoll();
            fire();
            return;
        }
        if (result.kind === "error") {
            apply({ type: "load/error", error: result.error });
            fire();
            return;
        }
        apply({ type: "load/success", snapshot: result.snapshot, history: result.history });
        syncEditorDraft();
        fire();
        syncPoll();
    }

    function ensure() {
        if (disposed || state !== null) return;
        state = machine().create();
        fire();
        task.spawn(loadAll);
    }

    function retry() {
        if (disposed || state === null) return;
        if (machine().busy(state)) return;
        apply({ type: "load/start" });
        fire();
        task.spawn(loadAll);
    }

    function refresh() {
        if (disposed || state === null) return;
        if (state.status !== "ready" || machine().busy(state)) return;
        apply({ type: "op/start", action: "refresh" });
        fire();
        task.spawn(async () => {
            if (disposed || state === null) return;
            const result = await fetchBoth();
            if (disposed || state === null) return;
            if (result.kind === "disabled") {
                apply({ type: "load/disabled" });
                apply({ type: "op/end" });
                stopPoll();
                fire();
                return;
            }
            if (result.kind === "error") {
                apply({ type: "load/error", error: result.error });
                apply({ type: "op/end" });
                fire();
                syncPoll();
                return;
            }
            apply({ type: "load/success", snapshot: result.snapshot, history: result.history });
            syncEditorDraft();
            apply({ type: "op/end" });
            fire();
            syncPoll();
        });
    }

    function onMaxEditorChanged(text) {
        if (disposed || state === null) return;
        const value = typeof text === "string" ? text : maxEditor.Text();
        if (value === state.maxDraft) return;
        apply({ type: "editor/changed", text: value });
    }

    function canAct() {
        return !disposed && state !== null && state.status === "ready" && !machine().busy(state);
    }

    function setNotice(notice) {
        apply({ type: "notice", notice });
        fire();
    }

    function guardEnv(key) {
        if (state === null || state.snapshot === null) return false;
        const sources = state.snapshot.sources;
        if (!isObject(sources)) return false;
        if (sources[key] !== "env") return false;
        const labelKey = SETTING_LABELS[key];
        const label = I18n.T(labelKey !== undefined ? labelKey : key);
        setNotice({ tone: "warning", text: I18n.T("notice.envLocked", { key: label }) });
        return true;
    }

    function saveMaxPerHour(text) {
        if (!canAct()) return;
        const value = typeof text === "string" ? text : maxEditor.Text();
        if (value !== state.maxDraft) {
            apply({ type: "editor/changed", text: value });
            fire();
        }
        const parsed = machine().parseMaxPerHour(value);
        if (state.maxInvalid || parsed === null) {
            setNotice({ tone: "error", text: I18n.T("notice.save.invalid") });
            return;
        }
        if (guardEnv("autoRotateMaxPerHour")) return;
        if (!state.maxDirty) return;
        post(
            "save",
            SETTINGS_PATH,
            { autoRotateMaxPerHour: parsed },
            30,
            (res) => simpleNotice(res, "notice.save.ok", "notice.save.fail")
        );
    }

    function setSetting(key, value) {
        if (!canAct()) return;
        if (guardEnv(key)) return;
        post("setting", SETTINGS_PATH, { [key]: value }, 30, (res) =>
            simpleNotice(res, "notice.setting.ok", "notice.setting.fail")
        );
    }

    function setProtocol(value) {
        if (!canAct()) return;
        if (guardEnv("warpProtocol")) return;
        post("protocol", SETTINGS_PATH, { warpProtocol: value }, 300, (res) =>
            simpleNotice(res, "notice.protocol.ok", "notice.protocol.fail")
        );
    }

    function setMode(value) {
        if (!canAct()) return;
        if (guardEnv("egress")) return;
        post("mode", MODE_PATH, { mode: value }, 300, (res) =>
            simpleNotice(res, "notice.mode.ok", "notice.mode.fail")
        );
    }

    function runSetup() {
        if (!canAct()) return;
        post("setup", SETUP_PATH, null, 300, (res) =>
            simpleNotice(res, "notice.setup.ok", "notice.setup.fail")
        );
    }

    function runTest() {
        if (!canAct()) return;
        post("test", TEST_PATH, {}, 60, (res) => interpretTest(res));
    }

    function runRotate() {
        if (!canAct()) return;
        post("rotate", ROTATE_PATH, null, 120, (res) => interpretRotate(res));
    }

    function runStop() {
        if (!canAct()) return;
        post("stop", STOP_PATH, null, 60, (res) => simpleNotice(res, "notice.stop.ok", "notice.stop.fail"));
    }

    function clearBurned() {
        if (!canAct()) return;
        if (state.history === null || state.history.burned.length === 0) return;
        post("clearBurned", BURNED_CLEAR_PATH, null, 30, (res) =>
            simpleNotice(res, "notice.clearBurned.ok", "notice.clearBurned.fail")
        );
    }

    function clearHistory() {
        if (!canAct()) return;
        if (state.history === null) return;
        const history = state.history;
        if (history.rotations.length === 0 && history.burned.length === 0 && history.usage.length === 0) return;
        post("clearHistory", HISTORY_CLEAR_PATH, null, 30, (res) =>
            simpleNotice(res, "notice.clearHistory.ok", "notice.clearHistory.fail")
        );
    }

    function resetLimits() {
        if (!canAct()) return;
        post("resetLimits", RESET_LIMITS_PATH, null, 30, (res) =>
            simpleNotice(res, "notice.resetLimits.ok", "notice.resetLimits.fail")
        );
    }

    function simpleNotice(res, okKey, failKey) {
        if (!res.ok) {
            return { tone: "error", text: res.error || I18n.T(failKey) };
        }
        const body = res.body;
        if (body !== null && body.ok === false) {
            const message = firstString(body.error);
            return { tone: "error", text: message !== null ? message : I18n.T(failKey) };
        }
        return { tone: "success", text: I18n.T(okKey) };
    }

    function interpretTest(res) {
        if (!res.ok) {
            return { tone: "error", text: res.error || I18n.T("notice.test.fail") };
        }
        const body = res.body;
        if (body === null) {
            return { tone: "error", text: I18n.T("notice.test.fail") };
        }
        if (body.ok !== true) {
            const probe = isObject(body.probe) ? body.probe : null;
            const message = firstString(body.error, probe !== null ? probe.error : null);
            return { tone: "error", text: message !== null ? message : I18n.T("notice.test.fail") };
        }
        const probe = isObject(body.probe) ? body.probe : null;
        const probeIp = probe !== null ? firstString(probe.exitIp) : null;
        if (probeIp !== null) {
            const durationMs = probe.durationMs;
            if (typeof durationMs === "number" && Number.isFinite(durationMs)) {
                return {
                    tone: "success",
                    text: I18n.T("notice.test.okIpTime", {
                        ip: format().ip(probeIp),
                        duration: format().duration(I18n, durationMs),
                    }),
                };
            }
            return { tone: "success", text: I18n.T("notice.test.okIp", { ip: format().ip(probeIp) }) };
        }
        if (probe !== null && probe.ok === true) {
            return { tone: "success", text: I18n.T("notice.test.ok") };
        }
        const stateIp = isObject(body.state) ? firstString(body.state.exitIp) : null;
        if (stateIp !== null) {
            return { tone: "success", text: I18n.T("notice.test.okIp", { ip: format().ip(stateIp) }) };
        }
        return { tone: "success", text: I18n.T("notice.test.direct") };
    }

    function interpretRotate(res) {
        if (!res.ok) {
            return { tone: "error", text: res.error || I18n.T("notice.rotate.failed") };
        }
        const body = res.body;
        const outcome = body !== null && isObject(body.outcome) ? body.outcome : null;
        if (body === null || body.ok !== true || outcome === null || outcome.status === "failed") {
            const message = firstString(
                outcome !== null ? outcome.error : null,
                body !== null ? body.error : null
            );
            return { tone: "error", text: message !== null ? message : I18n.T("notice.rotate.failed") };
        }
        const fmt = format();
        if (outcome.status === "rotated") {
            return {
                tone: "success",
                text: I18n.T("notice.rotate.rotated", {
                    before: fmt.ip(outcome.ip_before),
                    after: fmt.ip(outcome.ip_after),
                }),
            };
        }
        if (outcome.status === "same_ip") {
            const before = typeof outcome.ip_before === "string" ? outcome.ip_before : null;
            const after = typeof outcome.ip_after === "string" ? outcome.ip_after : null;
            return {
                tone: "warning",
                text: I18n.T("notice.rotate.sameIp", { ip: fmt.ip(after || before) }),
            };
        }
        if (outcome.status === "unverified") {
            return { tone: "warning", text: I18n.T("notice.rotate.unverified") };
        }
        return { tone: "error", text: I18n.T("notice.rotate.failed") };
    }

    function showToast(action, notice) {
        if (notice === null || typeof notice.text !== "string" || notice.text.length === 0) return;
        const title = I18n.T("toast." + action);
        if (notice.tone === "success") {
            Toast.Success(title, notice.text);
            return;
        }
        if (notice.tone === "error") {
            Toast.Error(title, notice.text);
            return;
        }
        Toast.Info(title, notice.text);
    }

    function post(action, path, payload, timeout, interpret) {
        if (!canAct()) return;
        apply({ type: "op/start", action });
        fire();
        syncPoll();
        task.spawn(async () => {
            if (disposed || state === null) return;
            const res = await request("POST", path, payload, timeout);
            if (disposed || state === null) return;
            if (res.disabled) {
                apply({ type: "load/disabled" });
                apply({ type: "op/end" });
                stopPoll();
                fire();
                return;
            }
            let notice = interpret(res);
            const reload = await fetchBoth();
            if (disposed || state === null) return;
            if (reload.kind === "disabled") {
                apply({ type: "load/disabled" });
                apply({ type: "op/end" });
                stopPoll();
                fire();
                return;
            }
            if (reload.kind === "success") {
                apply({ type: "load/success", snapshot: reload.snapshot, history: reload.history });
                syncEditorDraft();
            } else if (notice === null || notice.tone !== "error") {
                notice = { tone: "warning", text: I18n.T("notice.reloadFailed", { error: reload.error }) };
            }
            apply({ type: "notice", notice });
            apply({ type: "op/end" });
            showToast(action, notice);
            fire();
            syncPoll();
        });
    }

    function syncPoll() {
        if (disposed || state === null) {
            stopPoll();
            return;
        }
        if (machine().shouldPoll(state)) {
            ensurePoll();
            return;
        }
        stopPoll();
    }

    function ensurePoll() {
        if (disposed || pollHandle !== null) return;
        const gen = ++pollGen;
        pollHandle = task.spawn(async () => {
            try {
                while (true) {
                    await task.wait(2);
                    if (disposed || state === null || gen !== pollGen) break;
                    if (!machine().shouldPoll(state)) break;
                    const result = await fetchBoth();
                    if (disposed || state === null || gen !== pollGen) break;
                    if (result.kind === "disabled") {
                        apply({ type: "load/disabled" });
                        stopPoll();
                        fire();
                        break;
                    }
                    if (result.kind === "error") {
                        pollFailures++;
                        if (pollFailures >= 5) {
                            apply({ type: "load/error", error: result.error });
                            stopPoll();
                            fire();
                            break;
                        }
                        continue;
                    }
                    pollFailures = 0;
                    apply({ type: "load/success", snapshot: result.snapshot, history: result.history });
                    syncEditorDraft();
                    fire();
                    if (!machine().shouldPoll(state)) break;
                }
            } finally {
                if (gen === pollGen && pollHandle !== null) {
                    pollHandle = null;
                }
            }
        });
    }

    function stopPoll() {
        pollGen++;
        const handle = pollHandle;
        pollHandle = null;
        pollFailures = 0;
        if (handle !== null) {
            try {
                task.cancel(handle);
            } catch (_err) {
                // The polling task may have already finished.
            }
        }
    }

    function dispose() {
        disposed = true;
        stopPoll();
        pollGen++;
    }

    function renderPage(v) {
        return getView().renderPage(v, api);
    }

    function renderActions(v) {
        return getView().renderActions(v, api);
    }

    const api = {
        I18n,
        maxEditor,
        state: () => state,
        busy: () => state !== null && machine().busy(state),
        ensure,
        retry,
        refresh,
        renderPage,
        renderActions,
        dispose,
        onMaxEditorChanged,
        saveMaxPerHour,
        setSetting,
        setMode,
        setProtocol,
        runSetup,
        runTest,
        runRotate,
        runStop,
        clearBurned,
        clearHistory,
        resetLimits,
    };

    return api;
}

module.exports = { create };
