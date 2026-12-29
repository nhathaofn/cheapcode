// Desktop's built-in Egress plugin: Settings > Egress (tunnel status, mode, behavior,
// dependencies, actions, history, maintenance) and the "egress" slash command.

const plugin = require("@opencode/plugin");

let _controller = null;
function getControllerModule() {
    return _controller || (_controller = require("./controller.js"));
}

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Layout = ctx.GetService("Layout");
    const Server = ctx.GetService("Server");
    const Toast = ctx.GetService("Toast");
    const rev = ctx.CreateSignal();
    const maxEditor = ctx.CreateEditor("");
    let controller = null;

    function getController() {
        if (controller === null) {
            controller = getControllerModule().create({ I18n, Server, Toast, maxEditor, rev });
        }
        return controller;
    }

    maxEditor.Changed.Connect((text) => {
        if (controller !== null) {
            controller.onMaxEditorChanged(text);
        }
        rev.Fire();
    });

    maxEditor.Submitted.Connect((text) => {
        if (controller !== null) {
            controller.saveMaxPerHour(text);
        }
    });

    I18n.Changed.Connect(() => {
        rev.Fire();
    });

    function version() {
        return `${rev.Version()}|${maxEditor.Version()}`;
    }

    ctx.AddSettingsPage({
        id: "egress",
        icon: "shield",
        title: I18n.T("title"),
        description: I18n.T("description"),
        entries: [
            {
                id: "egress-status",
                title: I18n.T("status.status.title"),
                description: I18n.T("status.status.desc"),
                keywords: "status tunnel phase exit ip error",
            },
            {
                id: "egress-exit",
                title: I18n.T("status.exit.title"),
                description: I18n.T("status.exit.desc"),
                keywords: "exit ip verified rotated",
            },
            {
                id: "egress-mode",
                title: I18n.T("mode.mode.title"),
                description: I18n.T("mode.mode.desc"),
                keywords: "direct warp tor mode routing network",
            },
            {
                id: "egress-auto-rotate",
                title: I18n.T("behavior.autoRotate.title"),
                description: I18n.T("behavior.autoRotate.desc"),
                keywords: "auto rotate free usage limit quota 429",
            },
            {
                id: "egress-max-per-hour",
                title: I18n.T("behavior.maxPerHour.title"),
                description: I18n.T("behavior.maxPerHour.desc"),
                keywords: "cap limit max per hour budget",
            },
            {
                id: "egress-resume",
                title: I18n.T("behavior.resume.title"),
                description: I18n.T("behavior.resume.desc"),
                keywords: "retry resume refused request",
            },
            {
                id: "egress-identity",
                title: I18n.T("behavior.identity.title"),
                description: I18n.T("behavior.identity.desc"),
                keywords: "identity session header cache key opt-in",
            },
            {
                id: "egress-setup",
                title: I18n.T("deps.setup.title"),
                description: I18n.T("deps.setup.ready"),
                keywords: "setup install dependencies sidecar warp tor",
            },
            {
                id: "egress-action-test",
                title: I18n.T("actions.test.title"),
                description: I18n.T("actions.test.desc"),
                keywords: "test probe verify check tunnel exit ip",
            },
            {
                id: "egress-action-rotate",
                title: I18n.T("actions.rotate.title"),
                description: I18n.T("actions.rotate.desc"),
                keywords: "rotate new ip change exit burn",
            },
            {
                id: "egress-clear-burned",
                title: I18n.T("maintenance.clearBurned.title"),
                description: I18n.T("maintenance.clearBurned.desc"),
                keywords: "clear burned ips forget",
            },
            {
                id: "egress-clear-history",
                title: I18n.T("maintenance.clearHistory.title"),
                description: I18n.T("maintenance.clearHistory.desc"),
                keywords: "clear history rotations usage",
            },
            {
                id: "egress-reset-limits",
                title: I18n.T("maintenance.resetLimits.title"),
                description: I18n.T("maintenance.resetLimits.desc"),
                keywords: "reset limits hourly auto rotate burned",
            },
        ],
        render: (v) => v.Memo("page", version(), () => getController().renderPage(v)),
        renderActions: (v) => v.Memo("actions", version(), () => getController().renderActions(v)),
    });

    ctx.AddCommand({
        id: "open",
        title: I18n.T("command.title"),
        group: I18n.T("command.category.server"),
        slash: { name: "egress" },
        run: () => {
            Layout.OpenSettings("egress");
        },
    });

    ctx.Disposing.Connect(() => {
        if (controller !== null) {
            controller.dispose();
        }
    });
});
