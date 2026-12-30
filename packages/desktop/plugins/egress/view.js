// Settings > Egress page view. Lazily loaded by the controller; every render is synchronous.

const ui = require("@opencode/ui");
const format = require("./format.js");

const BODY = Object.freeze({ size: 13, weight: "regular", lineHeight: 20, color: "text-muted", wrap: true });
const MUTED = Object.freeze({ size: 13, weight: "regular", lineHeight: 20, color: "text-muted", wrap: true });
const SMALL_MUTED = Object.freeze({ size: 12, weight: "regular", lineHeight: 18, color: "text-muted", wrap: true });
const TITLE = Object.freeze({ size: 13, weight: "medium", lineHeight: 16, color: "text-chrome", noWrap: true });
const ROW_TITLE = Object.freeze({ size: 13, weight: "medium", lineHeight: 16, tracking: -0.04, color: "text-chrome", truncate: true });
const ERROR_TEXT = Object.freeze({ size: 13, weight: "regular", lineHeight: 20, color: "status-danger", wrap: true });
const MONO_TEXT = Object.freeze({ size: 12, weight: "regular", lineHeight: 18, color: "text-base", mono: true, noWrap: true });
const MONO_MUTED = Object.freeze({ size: 12, weight: "regular", lineHeight: 18, color: "text-muted", mono: true, noWrap: true });
const PROXY_TEXT = Object.freeze({ size: 12, weight: "regular", lineHeight: 18, color: "text-muted", mono: true, truncate: true, maxW: 260 });
const HISTORY_ROW = Object.freeze({ w: "full", gap: 4, py: 16 });

function label(I18n, key, fallback) {
    if (I18n.Has(key)) return I18n.T(key);
    return typeof fallback === "string" && fallback.length > 0 ? fallback : key;
}

function nonEmpty(value) {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function isRunning(state, action) {
    return state.op.status === "running" && state.op.action === action;
}

function row(id, title, description) {
    return ui.settingsRow({
        id,
        title,
        description: typeof description === "string" ? description : "",
    });
}

function rowWithControl(id, title, description, control) {
    return ui.settingsRow(
        {
            id,
            title,
            description: typeof description === "string" ? description : "",
        },
        control
    );
}

function rotationVariant(status) {
    if (status === "rotated") return "success";
    if (status === "same_ip") return "warning";
    if (status === "failed") return "danger";
    return "neutral";
}

function renderNotice(notice) {
    if (notice === null || typeof notice !== "object") return null;
    if (typeof notice.text !== "string" || notice.text.length === 0) return null;
    const tone =
        notice.tone === "error" || notice.tone === "warning" || notice.tone === "success" ? notice.tone : "info";
    const icon =
        tone === "error"
            ? "circle-exclamation"
            : tone === "warning"
              ? "warning"
              : tone === "success"
                ? "circle-check"
                : "info";
    const color =
        tone === "error"
            ? "status-danger-strong"
            : tone === "warning"
              ? "status-warning"
              : tone === "success"
                ? "status-success"
                : "text-base";
    const role = tone === "error" ? "alert" : "status";
    return ui.row(
        {
            key: "egress-notice",
            w: "full",
            gap: 8,
            align: "center",
            pad: 12,
            radius: 8,
            border: "border-base",
            borderWidth: 0.5,
            fill: "surface-1",
            role,
        },
        [
            ui.icon(icon, { key: "egress-notice-icon", size: 16, color }),
            ui.text(notice.text, BODY, { key: "egress-notice-text", color: "text-base" }),
        ]
    );
}

function renderLoading(I18n) {
    return ui.col({ key: "egress-page", w: "full", gap: 16 }, [
        ui.settingsList({ key: "egress-loading" }, [
            ui.row({ key: "egress-loading-row", w: "full", gap: 8, align: "center", py: 20 }, [
                ui.loader({ key: "egress-loading-spinner", size: 16 }),
                ui.text(I18n.T("loading"), MUTED, { key: "egress-loading-text" }),
            ]),
        ]),
    ]);
}

function renderUnavailable(ctrl) {
    const I18n = ctrl.I18n;
    return ui.col({ key: "egress-page", w: "full", gap: 16 }, [
        ui.settingsList({ key: "egress-unavailable" }, [
            ui.col({ key: "egress-unavailable-row", w: "full", gap: 8, py: 20 }, [
                ui.text(I18n.T("unavailable.title"), TITLE, { key: "egress-unavailable-title" }),
                ui.text(I18n.T("unavailable.message"), BODY, { key: "egress-unavailable-message" }),
                ui.text(I18n.T("unavailable.hint"), BODY, { key: "egress-unavailable-hint" }),
                ui.row({ key: "egress-unavailable-action", w: "full", gap: 8, align: "center" }, [
                    ui.button({
                        key: "egress-unavailable-retry",
                        text: I18n.T("unavailable.retry"),
                        icon: "refresh",
                        variant: "neutral",
                        size: "small",
                        onPress: () => ctrl.retry(),
                    }),
                ]),
            ]),
        ]),
    ]);
}

function renderError(ctrl, state) {
    const I18n = ctrl.I18n;
    const message = nonEmpty(state.error);
    return ui.col({ key: "egress-page", w: "full", gap: 16 }, [
        ui.settingsList({ key: "egress-error" }, [
            ui.col({ key: "egress-error-row", w: "full", gap: 8, py: 20 }, [
                ui.text(I18n.T("error.title"), TITLE, { key: "egress-error-title" }),
                ui.text(message !== null ? message : I18n.T("error.unknown"), ERROR_TEXT, {
                    key: "egress-error-message",
                }),
                ui.row({ key: "egress-error-action", w: "full", gap: 8, align: "center" }, [
                    ui.button({
                        key: "egress-error-retry",
                        text: I18n.T("error.retry"),
                        icon: "refresh",
                        variant: "neutral",
                        size: "small",
                        onPress: () => ctrl.retry(),
                    }),
                ]),
            ]),
        ]),
    ]);
}

function phasePill(I18n, phase, hasError) {
    const text = label(I18n, "phase." + phase, phase);
    if ((phase === "ready" || phase === "active") && hasError) {
        return ui.pill({ key: "egress-phase-pill", text, icon: "circle-x", tone: "danger" });
    }
    if (phase === "ready" || phase === "active") {
        return ui.pill({ key: "egress-phase-pill", text, icon: "circle-check", tone: "success" });
    }
    if (phase === "starting" || phase === "rotating" || phase === "stopping") {
        return ui.pill({ key: "egress-phase-pill", text, icon: "clock", tone: "warning" });
    }
    if (phase === "failed") {
        return ui.pill({ key: "egress-phase-pill", text, icon: "circle-x", tone: "danger" });
    }
    return ui.pill({ key: "egress-phase-pill", text });
}

function renderStatusCard(ctx) {
    const { I18n, snapshot, es, phase } = ctx;
    const rows = [];

    const parts = [];
    const phaseDescKey = "phase." + phase + ".desc";
    if (I18n.Has(phaseDescKey)) parts.push(I18n.T(phaseDescKey));
    const step = nonEmpty(es.step);
    if (step !== null) parts.push(I18n.T("status.step", { step }));
    if (es.installing !== null && typeof es.installing === "object") {
        const installing = es.installing;
        const name = nonEmpty(installing.name) || nonEmpty(installing.id);
        if (name !== null) {
            const version = nonEmpty(installing.version) || "";
            parts.push(I18n.T("status.installing", { name, version }));
        }
    }
    const errorText = nonEmpty(es.error);
    if (errorText !== null) parts.push(errorText);
    const statusDesc = parts.length > 0 ? parts.join(" · ") : I18n.T("status.status.desc");

    const installing = es.installing !== null && es.installing !== undefined;
    const active = phase === "starting" || phase === "rotating" || phase === "stopping" || installing;
    const statusChildren = [];
    if (active) statusChildren.push(ui.loader({ key: "egress-phase-loader", size: 14 }));
    statusChildren.push(phasePill(I18n, phase, errorText !== null));
    const statusControl = ui.row({ key: "egress-status-control", gap: 8, align: "center" }, statusChildren);
    rows.push(rowWithControl("egress-status", I18n.T("status.status.title"), statusDesc, statusControl));

    const exitIp = nonEmpty(es.exitIp);
    let exitDesc;
    if (exitIp === null) {
        exitDesc = I18n.T("status.exit.none");
    } else {
        const verified = format.time(I18n, es.verifiedAt);
        const rotated = format.time(I18n, es.rotatedAt);
        if (verified !== null) exitDesc = I18n.T("status.exit.verified", { time: verified });
        else if (rotated !== null) exitDesc = I18n.T("status.exit.rotated", { time: rotated });
        else exitDesc = I18n.T("status.exit.desc");
    }
    rows.push(
        rowWithControl(
            "egress-exit",
            I18n.T("status.exit.title"),
            exitDesc,
            ui.text(format.ip(exitIp), MONO_TEXT, { key: "egress-exit-ip" })
        )
    );

    if (es.lastRotation !== null && typeof es.lastRotation === "object") {
        const lastRotation = es.lastRotation;
        const status = typeof lastRotation.status === "string" ? lastRotation.status : "";
        const statusLabel = label(I18n, "rotation." + status, status);
        const at = format.time(I18n, lastRotation.at);
        const desc = I18n.T("status.rotation.desc", {
            before: format.ip(lastRotation.ipBefore),
            after: format.ip(lastRotation.ipAfter),
            time: at !== null ? at : "—",
        });
        const badge = ui.badge({
            key: "egress-last-rotation-badge",
            text: statusLabel,
            variant: rotationVariant(status),
        });
        rows.push(rowWithControl("egress-last-rotation", I18n.T("status.rotation.title"), desc, badge));
    } else {
        rows.push(row("egress-last-rotation", I18n.T("status.rotation.title"), I18n.T("status.rotation.none")));
    }

    if (es.lastRequest !== null && typeof es.lastRequest === "object") {
        const lastRequest = es.lastRequest;
        const route = nonEmpty(lastRequest.route) || "—";
        const requestParts = [];
        const host = nonEmpty(lastRequest.host);
        if (host !== null) requestParts.push(host);
        const reasonKey = "reason." + lastRequest.reason;
        if (typeof lastRequest.reason === "string" && I18n.Has(reasonKey)) {
            requestParts.push(I18n.T(reasonKey));
        }
        if (typeof lastRequest.status === "number" && Number.isFinite(lastRequest.status)) {
            requestParts.push(I18n.T("status.request.status", { status: lastRequest.status }));
        }
        if (typeof lastRequest.durationMs === "number" && Number.isFinite(lastRequest.durationMs)) {
            requestParts.push(format.duration(I18n, lastRequest.durationMs));
        }
        const requestAt = format.time(I18n, lastRequest.at);
        if (requestAt !== null) requestParts.push(requestAt);
        const requestDesc = requestParts.length > 0 ? requestParts.join(" · ") : I18n.T("status.request.none");
        const routeBadge = ui.badge({ key: "egress-last-request-badge", text: route, variant: "neutral" });
        rows.push(rowWithControl("egress-last-request", I18n.T("status.request.title"), requestDesc, routeBadge));
    } else {
        rows.push(row("egress-last-request", I18n.T("status.request.title"), I18n.T("status.request.none")));
    }

    const proxy = snapshot.proxy;
    if (
        proxy !== null &&
        typeof proxy === "object" &&
        proxy.configured === true &&
        typeof proxy.value === "string" &&
        proxy.value.length > 0
    ) {
        rows.push(
            rowWithControl(
                "egress-proxy",
                I18n.T("status.proxy.title"),
                I18n.T("status.proxy.desc"),
                ui.text(proxy.value, PROXY_TEXT, { key: "egress-proxy-value" })
            )
        );
    }

    return ui.settingsList({ key: "egress-status-card", title: I18n.T("status.title") }, rows);
}

function renderModeCard(ctx) {
    const { I18n, ctrl, settings, mode, busy, locked } = ctx;
    const rows = [];

    const modePieces = [I18n.T("mode.mode.desc")];
    const modeDescKey = "mode." + mode + ".desc";
    if (I18n.Has(modeDescKey)) modePieces.push(I18n.T(modeDescKey));
    if (locked("egress")) modePieces.push(I18n.T("note.env"));
    const modeSelect = ui.select({
        key: "egress-mode-select",
        label: I18n.T("mode.mode.title"),
        value: mode,
        options: [
            { value: "direct", label: I18n.T("mode.direct.label") },
            { value: "warp", label: I18n.T("mode.warp.label") },
            { value: "tor", label: I18n.T("mode.tor.label") },
        ],
        disabled: busy || locked("egress"),
        onChange: (ev) => {
            if (ev !== null && typeof ev === "object" && typeof ev.value === "string") {
                ctrl.setMode(ev.value);
            }
        },
    });
    rows.push(rowWithControl("egress-mode", I18n.T("mode.mode.title"), modePieces.join(" "), modeSelect));

    if (mode === "warp") {
        const protocol = typeof settings.warpProtocol === "string" ? settings.warpProtocol : "masque";
        const protocolPieces = [];
        const protocolDescKey = "warpProtocol." + protocol + ".desc";
        if (I18n.Has(protocolDescKey)) protocolPieces.push(I18n.T(protocolDescKey));
        if (locked("warpProtocol")) protocolPieces.push(I18n.T("note.env"));
        const protocolSelect = ui.select({
            key: "egress-warp-protocol-select",
            label: I18n.T("warpProtocol.title"),
            value: protocol,
            options: [
                { value: "masque", label: I18n.T("warpProtocol.masque.label") },
                { value: "wireguard", label: I18n.T("warpProtocol.wireguard.label") },
            ],
            disabled: busy || locked("warpProtocol"),
            onChange: (ev) => {
                if (ev !== null && typeof ev === "object" && typeof ev.value === "string") {
                    ctrl.setProtocol(ev.value);
                }
            },
        });
        rows.push(
            rowWithControl(
                "egress-warp-protocol",
                I18n.T("warpProtocol.title"),
                protocolPieces.join(" "),
                protocolSelect
            )
        );
    }

    return ui.settingsList({ key: "egress-mode-card", title: I18n.T("mode.title") }, rows);
}

function renderBehaviorCard(ctx) {
    const { I18n, ctrl, state, settings, busy, locked } = ctx;
    const rows = [];

    const autoLocked = locked("autoRotate");
    const autoDesc = [I18n.T("behavior.autoRotate.desc")];
    if (autoLocked) autoDesc.push(I18n.T("note.env"));
    rows.push(
        rowWithControl(
            "egress-auto-rotate",
            I18n.T("behavior.autoRotate.title"),
            autoDesc.join(" "),
            ui.switch({
                key: "egress-auto-rotate-switch",
                checked: settings.autoRotate === true,
                disabled: busy || autoLocked,
                onChange: (ev) => {
                    if (ev !== null && typeof ev === "object") ctrl.setSetting("autoRotate", ev.checked === true);
                },
            })
        )
    );

    const maxLocked = locked("autoRotateMaxPerHour");
    let maxDesc;
    if (state.maxInvalid) {
        maxDesc = I18n.T("behavior.maxPerHour.invalid");
    } else {
        const maxPieces = [I18n.T("behavior.maxPerHour.desc")];
        if (maxLocked) maxPieces.push(I18n.T("note.env"));
        maxDesc = maxPieces.join(" ");
    }
    const maxControl = ui.row({ key: "egress-max-per-hour-control", gap: 8, align: "center" }, [
        ui.field({
            key: "egress-max-per-hour-field",
            editor: ctrl.maxEditor,
            size: "small",
            w: 88,
            mono: true,
            invalid: state.maxInvalid,
            disabled: busy || maxLocked,
        }),
        ui.button({
            key: "egress-max-per-hour-save",
            text: I18n.T("behavior.maxPerHour.save"),
            variant: "neutral",
            size: "small",
            disabled: busy || maxLocked || state.maxInvalid || !state.maxDirty,
            loading: isRunning(state, "save"),
            onPress: () => ctrl.saveMaxPerHour(ctrl.maxEditor.Text()),
        }),
    ]);
    rows.push(rowWithControl("egress-max-per-hour", I18n.T("behavior.maxPerHour.title"), maxDesc, maxControl));

    const resumeLocked = locked("resumeAfterRotation");
    const resumeDesc = [I18n.T("behavior.resume.desc")];
    if (resumeLocked) resumeDesc.push(I18n.T("note.env"));
    rows.push(
        rowWithControl(
            "egress-resume",
            I18n.T("behavior.resume.title"),
            resumeDesc.join(" "),
            ui.switch({
                key: "egress-resume-switch",
                checked: settings.resumeAfterRotation === true,
                disabled: busy || resumeLocked,
                onChange: (ev) => {
                    if (ev !== null && typeof ev === "object") ctrl.setSetting("resumeAfterRotation", ev.checked === true);
                },
            })
        )
    );

    const identityLocked = locked("egressIdentity");
    const identityDesc = [I18n.T("behavior.identity.desc")];
    if (identityLocked) identityDesc.push(I18n.T("note.env"));
    rows.push(
        rowWithControl(
            "egress-identity",
            I18n.T("behavior.identity.title"),
            identityDesc.join(" "),
            ui.switch({
                key: "egress-identity-switch",
                checked: settings.egressIdentity === true,
                disabled: busy || identityLocked,
                onChange: (ev) => {
                    if (ev !== null && typeof ev === "object") ctrl.setSetting("egressIdentity", ev.checked === true);
                },
            })
        )
    );

    return ui.settingsList({ key: "egress-behavior-card", title: I18n.T("behavior.title") }, rows);
}

function renderDepsCard(ctx) {
    const { I18n, ctrl, state, snapshot, mode, busy } = ctx;
    const rows = [];
    const seen = new Set();
    let anyMissing = false;

    for (const dep of snapshot.dependencies) {
        if (dep === null || typeof dep !== "object") continue;
        const id = nonEmpty(dep.id);
        if (id === null || seen.has(id)) continue;
        seen.add(id);
        const installed = dep.installed === true;
        if (!installed) anyMissing = true;
        const name = nonEmpty(dep.name) || id;
        const version = nonEmpty(dep.version);
        const desc = installed ? (nonEmpty(dep.detail) || "") : (nonEmpty(dep.hint) || "");
        const badge = ui.badge({
            key: "egress-dep-" + id + "-badge",
            text: I18n.T(installed ? "deps.installed" : "deps.missing"),
            variant: installed ? "success" : "warning",
        });
        rows.push(rowWithControl("egress-dep-" + id, version !== null ? name + " " + version : name, desc, badge));
    }

    const missingCount = typeof snapshot.missing === "number" && snapshot.missing > 0 ? snapshot.missing : 0;
    let setupDesc;
    if (mode === "direct") setupDesc = I18n.T("deps.setup.direct");
    else if (missingCount > 0 || anyMissing) setupDesc = I18n.T("deps.setup.missing");
    else setupDesc = I18n.T("deps.setup.ready");
    rows.push(
        rowWithControl(
            "egress-setup",
            I18n.T("deps.setup.title"),
            setupDesc,
            ui.button({
                key: "egress-setup-button",
                text: I18n.T("deps.setup.button"),
                variant: "primary",
                disabled: mode === "direct" || busy,
                loading: isRunning(state, "setup"),
                onPress: () => ctrl.runSetup(),
            })
        )
    );

    return ui.settingsList({ key: "egress-deps-card", title: I18n.T("deps.title") }, rows);
}

function renderActionsCard(ctx) {
    const { I18n, ctrl, state, mode, phase, busy } = ctx;
    const rows = [];

    rows.push(
        rowWithControl(
            "egress-action-test",
            I18n.T("actions.test.title"),
            I18n.T("actions.test.desc"),
            ui.button({
                key: "egress-test-button",
                text: I18n.T("actions.test.button"),
                variant: "neutral",
                disabled: busy,
                loading: isRunning(state, "test"),
                onPress: () => ctrl.runTest(),
            })
        )
    );
    rows.push(
        rowWithControl(
            "egress-action-rotate",
            I18n.T("actions.rotate.title"),
            I18n.T("actions.rotate.desc"),
            ui.button({
                key: "egress-rotate-button",
                text: I18n.T("actions.rotate.button"),
                variant: "neutral",
                disabled: mode === "direct" || busy,
                loading: isRunning(state, "rotate"),
                onPress: () => ctrl.runRotate(),
            })
        )
    );
    rows.push(
        rowWithControl(
            "egress-action-stop",
            I18n.T("actions.stop.title"),
            I18n.T("actions.stop.desc"),
            ui.button({
                key: "egress-stop-button",
                text: I18n.T("actions.stop.button"),
                variant: "danger",
                disabled: mode === "direct" || busy || phase === "off",
                loading: isRunning(state, "stop"),
                onPress: () => ctrl.runStop(),
            })
        )
    );

    return ui.settingsList({ key: "egress-actions-card", title: I18n.T("actions.title") }, rows);
}

function renderRotationsCard(I18n, history) {
    const rows = [];
    const rotations = history.rotations;
    if (rotations.length === 0) {
        rows.push(
            ui.col({ key: "egress-rotation-empty", w: "full", py: 16 }, [
                ui.text(I18n.T("history.rotations.empty"), SMALL_MUTED, { key: "egress-rotation-empty-text" }),
            ])
        );
    } else {
        const entries = rotations.slice(0, 8);
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (entry === null || typeof entry !== "object") continue;
            const status = typeof entry.status === "string" ? entry.status : "";
            const head = ui.row({ key: "egress-rotation-" + i + "-head", w: "full", gap: 8, align: "center" }, [
                ui.badge({
                    key: "egress-rotation-" + i + "-status",
                    text: label(I18n, "rotation." + status, status),
                    variant: rotationVariant(status),
                }),
                ui.text(format.ip(entry.ipBefore) + " → " + format.ip(entry.ipAfter), MONO_TEXT, {
                    key: "egress-rotation-" + i + "-ips",
                }),
            ]);
            const children = [head];
            const meta = [];
            if (typeof entry.mode === "string" && entry.mode.length > 0) meta.push(entry.mode);
            const at = format.time(I18n, entry.at);
            if (at !== null) meta.push(at);
            const step = nonEmpty(entry.step);
            if (step !== null) meta.push(I18n.T("history.step", { step }));
            if (typeof entry.retryAfterMs === "number" && Number.isFinite(entry.retryAfterMs)) {
                meta.push(I18n.T("history.retry", { duration: format.duration(I18n, entry.retryAfterMs) }));
            }
            if (meta.length > 0) {
                children.push(ui.text(meta.join(" · "), SMALL_MUTED, { key: "egress-rotation-" + i + "-meta" }));
            }
            const entryError = nonEmpty(entry.error);
            if (entryError !== null) {
                children.push(ui.text(entryError, ERROR_TEXT, { key: "egress-rotation-" + i + "-error" }));
            }
            rows.push(ui.col(HISTORY_ROW, { key: "egress-rotation-" + i }, children));
        }
    }
    return ui.settingsList({ key: "egress-rotations-card", title: I18n.T("history.rotations.title") }, rows);
}

function renderBurnedCard(I18n, history) {
    const rows = [];
    const burned = history.burned;
    if (burned.length === 0) {
        rows.push(
            ui.col({ key: "egress-burned-empty", w: "full", py: 16 }, [
                ui.text(I18n.T("history.burned.empty"), SMALL_MUTED, { key: "egress-burned-empty-text" }),
            ])
        );
    } else {
        const entries = burned.slice(0, 8);
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (entry === null || typeof entry !== "object") continue;
            const children = [
                ui.text(format.ip(entry.ip), MONO_TEXT, { key: "egress-burned-" + i + "-ip" }),
            ];
            const meta = [];
            const reason = nonEmpty(entry.reason);
            if (reason !== null) meta.push(reason);
            const mode = nonEmpty(entry.mode);
            if (mode !== null) meta.push(mode);
            const at = format.time(I18n, entry.at);
            if (at !== null) meta.push(at);
            if (meta.length > 0) {
                children.push(ui.text(meta.join(" · "), SMALL_MUTED, { key: "egress-burned-" + i + "-meta" }));
            }
            rows.push(ui.col(HISTORY_ROW, { key: "egress-burned-" + i }, children));
        }
    }
    return ui.settingsList({ key: "egress-burned-card", title: I18n.T("history.burned.title") }, rows);
}

function renderUsageCard(I18n, history) {
    const rows = [];
    const usage = history.usage;
    if (usage.length === 0) {
        rows.push(
            ui.col({ key: "egress-usage-empty", w: "full", py: 16 }, [
                ui.text(I18n.T("history.usage.empty"), SMALL_MUTED, { key: "egress-usage-empty-text" }),
            ])
        );
    } else {
        const entries = usage.slice(0, 8);
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (entry === null || typeof entry !== "object") continue;
            const headChildren = [
                ui.text(format.ip(entry.ip), MONO_TEXT, { key: "egress-usage-" + i + "-ip" }),
            ];
            if (typeof entry.burnedAt === "number" && Number.isFinite(entry.burnedAt)) {
                headChildren.push(
                    ui.badge({
                        key: "egress-usage-" + i + "-burned",
                        text: I18n.T("history.usage.burned"),
                        variant: "warning",
                    })
                );
            }
            const head = ui.row({ key: "egress-usage-" + i + "-head", w: "full", gap: 8, align: "center" }, headChildren);
            const requests = typeof entry.requests === "number" && Number.isFinite(entry.requests) ? entry.requests : 0;
            const tokens = typeof entry.tokens === "number" && Number.isFinite(entry.tokens) ? entry.tokens : 0;
            const first = format.time(I18n, entry.firstAt);
            const last = format.time(I18n, entry.lastAt);
            const meta = [
                I18n.T("history.usage.requests", { n: I18n.Number(requests) }),
                I18n.T("history.usage.tokens", { n: I18n.Number(tokens) }),
                I18n.T("history.usage.first", { time: first !== null ? first : "—" }),
                I18n.T("history.usage.last", { time: last !== null ? last : "—" }),
            ];
            rows.push(
                ui.col(HISTORY_ROW, { key: "egress-usage-" + i }, [
                    head,
                    ui.text(meta.join(" · "), SMALL_MUTED, { key: "egress-usage-" + i + "-meta" }),
                ])
            );
        }
    }
    return ui.settingsList({ key: "egress-usage-card", title: I18n.T("history.usage.title") }, rows);
}

function renderMaintenanceCard(ctx) {
    const { I18n, ctrl, state, history, busy } = ctx;
    const rows = [];
    const noBurned = history.burned.length === 0;
    const noHistory =
        history.rotations.length === 0 && history.burned.length === 0 && history.usage.length === 0;

    rows.push(
        rowWithControl(
            "egress-clear-burned",
            I18n.T("maintenance.clearBurned.title"),
            I18n.T("maintenance.clearBurned.desc"),
            ui.button({
                key: "egress-clear-burned-button",
                text: I18n.T("maintenance.clearBurned.button"),
                variant: "neutral",
                disabled: busy || noBurned,
                loading: isRunning(state, "clearBurned"),
                onPress: () => ctrl.clearBurned(),
            })
        )
    );
    rows.push(
        rowWithControl(
            "egress-clear-history",
            I18n.T("maintenance.clearHistory.title"),
            I18n.T("maintenance.clearHistory.desc"),
            ui.button({
                key: "egress-clear-history-button",
                text: I18n.T("maintenance.clearHistory.button"),
                variant: "neutral",
                disabled: busy || noHistory,
                loading: isRunning(state, "clearHistory"),
                onPress: () => ctrl.clearHistory(),
            })
        )
    );
    rows.push(
        rowWithControl(
            "egress-reset-limits",
            I18n.T("maintenance.resetLimits.title"),
            I18n.T("maintenance.resetLimits.desc"),
            ui.button({
                key: "egress-reset-limits-button",
                text: I18n.T("maintenance.resetLimits.button"),
                variant: "neutral",
                disabled: busy,
                loading: isRunning(state, "resetLimits"),
                onPress: () => ctrl.resetLimits(),
            })
        )
    );

    return ui.settingsList({ key: "egress-maintenance-card", title: I18n.T("maintenance.title") }, rows);
}

function renderReady(ctrl, state) {
    const I18n = ctrl.I18n;
    const snapshot = state.snapshot;
    const settings = snapshot.settings;
    const sources = snapshot.sources;
    const es = snapshot.egressState;
    const history = state.history;
    const busy = state.op.status === "running";
    const mode = typeof settings.egress === "string" ? settings.egress : "direct";
    const phase = typeof es.phase === "string" ? es.phase : "off";
    const locked = (key) =>
        sources !== null && typeof sources === "object" && !Array.isArray(sources) && sources[key] === "env";
    const ctx = { I18n, ctrl, state, snapshot, settings, sources, es, history, busy, mode, phase, locked };

    const sections = [];
    const banner = renderNotice(state.notice);
    if (banner !== null) sections.push(banner);
    sections.push(renderStatusCard(ctx));
    sections.push(renderModeCard(ctx));
    sections.push(renderBehaviorCard(ctx));
    sections.push(renderDepsCard(ctx));
    sections.push(renderActionsCard(ctx));
    sections.push(renderRotationsCard(I18n, history));
    sections.push(renderBurnedCard(I18n, history));
    sections.push(renderUsageCard(I18n, history));
    sections.push(renderMaintenanceCard(ctx));
    return ui.col({ key: "egress-page", w: "full", gap: 16 }, sections);
}

function renderPage(v, ctrl) {
    const I18n = ctrl.I18n;
    const state = ctrl.state();
    if (state === null) {
        task.delay(0, ctrl.ensure);
        return renderLoading(I18n);
    }
    if (state.status === "loading") return renderLoading(I18n);
    if (state.status === "unavailable") return renderUnavailable(ctrl);
    if (state.status === "error") return renderError(ctrl, state);
    if (state.snapshot === null || state.history === null) return renderLoading(I18n);
    return renderReady(ctrl, state);
}

function renderActions(v, ctrl) {
    const I18n = ctrl.I18n;
    const state = ctrl.state();
    const ready = state !== null && state.status === "ready";
    const busy = state !== null && state.op.status === "running";
    return ui.button({
        key: "egress-refresh",
        text: I18n.T("actions.refresh"),
        icon: "refresh",
        variant: "ghost",
        size: "small",
        disabled: !ready || busy,
        loading: ready && isRunning(state, "refresh"),
        onPress: () => ctrl.refresh(),
    });
}

module.exports = { renderPage, renderActions };
