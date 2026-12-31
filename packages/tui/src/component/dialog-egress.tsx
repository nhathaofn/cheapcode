import type {
  EgressMode,
  EgressOperationResult,
  EgressPublicEgressState,
  EgressSettingsResponse,
  EgressWarpProtocol,
} from "@opencode/client"
import { createMemo, createSignal, onMount } from "solid-js"
import { useNewDesigns } from "../config"
import { useClient } from "../context/client"
import { useTheme } from "../context/theme"
import { DIALOG_LIST_INSET } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"

type Row =
  | "status"
  | "mode"
  | "protocol"
  | "test"
  | "rotate"
  | "setup"
  | "stop"
  | "autoRotate"
  | "autoReset"
  | "cap"
  | "resume"
  | "identity"

const modes: readonly EgressMode[] = ["direct", "warp", "tor"]
const protocols: readonly EgressWarpProtocol[] = ["masque", "wireguard"]
const capStep = 5
const capMax = 10000

/** `onClose` returns to the caller, e.g. Settings, instead of closing every dialog. */
export function DialogEgress(props: { onClose?: () => void } = {}) {
  const client = useClient()
  const theme = useTheme().surface("dialog")
  const toast = useToast()
  const newDesigns = useNewDesigns()
  const [data, setData] = createSignal<EgressSettingsResponse>()
  const [loading, setLoading] = createSignal(true)
  const [busy, setBusy] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  let list: DialogSelectRef<Row> | undefined

  const fail = (cause: unknown) => {
    setError(errorMessage(cause))
    toast.error(cause)
  }

  const refresh = (silent = false) => {
    if (!silent) setLoading(true)
    return client.api.experimental.egress
      .settings.get()
      .then((response) => {
        setData(response)
        setError(response.ok ? undefined : response.error)
        return response
      })
      .catch((cause) => {
        if (silent) {
          toast.error(cause)
          return undefined
        }
        setError(errorMessage(cause))
        return undefined
      })
      .finally(() => setLoading(false))
  }

  onMount(() => {
    void refresh()
  })

  const applySettings = (name: string, request: () => Promise<EgressSettingsResponse>) => {
    if (busy()) return
    setBusy(name)
    setError(undefined)
    void request()
      .then((response) => {
        setData(response)
        if (!response.ok) {
          const message = response.error ?? "Egress request failed"
          setError(message)
          toast.show({ variant: "error", message })
        }
      })
      .catch(fail)
      .finally(() => setBusy(undefined))
  }

  const applyOperation = (
    name: string,
    request: () => Promise<EgressOperationResult>,
    done?: (result: EgressOperationResult) => void,
  ) => {
    if (busy()) return
    setBusy(name)
    setError(undefined)
    void request()
      .then((result) => {
        setData((previous) => {
          if (!previous) return previous
          const next: EgressSettingsResponse = {
            ok: result.ok,
            settings: previous.settings,
            sources: previous.sources,
            settingsPath: previous.settingsPath,
            egressState: result.state,
            dependencies: previous.dependencies,
            proxy: previous.proxy,
            missing: previous.missing,
          }
          return result.error !== undefined ? { ...next, error: result.error } : next
        })
        setError(result.error)
        done?.(result)
      })
      .catch(fail)
      .finally(() => setBusy(undefined))
  }

  const lockedByEnv = (key: string) =>
    toast.show({ variant: "warning", message: `${key} is set by the environment; change it there.` })

  const change = (direction: number, requested?: Row) => {
    const response = data()
    if (busy() || loading() || !response) return
    const row = requested ?? list?.selected?.value ?? "status"
    switch (row) {
      case "mode": {
        if (response.sources.egress === "env") return lockedByEnv("egress mode")
        const current = response.settings.egress
        const next = modes[(modes.indexOf(current) + direction + modes.length) % modes.length]!
        applySettings("mode", () => client.api.experimental.egress.mode.set({ mode: next }))
        return
      }
      case "protocol": {
        if (response.sources.warpProtocol === "env") return lockedByEnv("warp protocol")
        const current = response.settings.warpProtocol
        const next = protocols[(protocols.indexOf(current) + direction + protocols.length) % protocols.length]!
        applySettings("protocol", () =>
          client.api.experimental.egress.mode.set({ mode: "warp", warpProtocol: next }),
        )
        return
      }
      case "autoRotate": {
        if (response.sources.autoRotate === "env") return lockedByEnv("auto-rotate")
        applySettings("autoRotate", () =>
          client.api.experimental.egress.settings.set({ autoRotate: !response.settings.autoRotate }),
        )
        return
      }
      case "autoReset": {
        if (response.sources.autoReset === "env") return lockedByEnv("auto-reset")
        applySettings("autoReset", () =>
          client.api.experimental.egress.settings.set({ autoReset: !response.settings.autoReset }),
        )
        return
      }
      case "cap": {
        if (response.sources.autoRotateMaxPerHour === "env") return lockedByEnv("max rotations per hour")
        const current = response.settings.autoRotateMaxPerHour
        const next = Math.min(capMax, Math.max(1, current + direction * capStep))
        if (next === current) return
        applySettings("cap", () =>
          client.api.experimental.egress.settings.set({ autoRotateMaxPerHour: next }),
        )
        return
      }
      case "resume": {
        if (response.sources.resumeAfterRotation === "env") return lockedByEnv("resume after rotation")
        applySettings("resume", () =>
          client.api.experimental.egress.settings.set({ resumeAfterRotation: !response.settings.resumeAfterRotation }),
        )
        return
      }
      case "identity": {
        if (response.sources.egressIdentity === "env") return lockedByEnv("egress identity")
        applySettings("identity", () =>
          client.api.experimental.egress.settings.set({ egressIdentity: !response.settings.egressIdentity }),
        )
        return
      }
      default:
        return
    }
  }

  const runTest = () =>
    applyOperation(
      "test",
      () => client.api.experimental.egress.test({}),
      (result) => {
        if (!result.ok) {
          toast.show({ variant: "error", message: result.error ?? "Egress test failed" })
          return
        }
        const ip = result.probe?.exitIp ?? result.state.exitIp
        toast.show({ variant: "success", message: ip ? `Exit IP verified: ${ip}` : "Egress test passed" })
      },
    )

  const runRotate = () =>
    applyOperation(
      "rotate",
      () => client.api.experimental.egress.rotate(),
      (result) => {
        const outcome = result.outcome
        if (!result.ok || !outcome) {
          toast.show({ variant: "error", message: result.error ?? outcome?.error ?? "Rotation failed" })
          return
        }
        if (outcome.status === "rotated") {
          toast.show({
            variant: "success",
            message: `Rotated exit IP ${outcome.ip_before ?? "?"} → ${outcome.ip_after ?? "?"}`,
          })
          return
        }
        toast.show({
          variant: "warning",
          message: `Rotation ${outcome.status}${outcome.ip_after ? `: ${outcome.ip_after}` : ""}`,
        })
      },
    )

  const runSetup = () =>
    applyOperation(
      "setup",
      () => client.api.experimental.egress.setup(),
      (result) => {
        if (!result.ok) {
          toast.show({ variant: "error", message: result.error ?? "Setup failed" })
          return
        }
        toast.show({ variant: "success", message: "Egress setup complete" })
        void refresh(true)
      },
    )

  const runStop = () =>
    applyOperation(
      "stop",
      () => client.api.experimental.egress.stop(),
      (result) => {
        if (!result.ok) {
          toast.show({ variant: "error", message: result.error ?? "Stop failed" })
          return
        }
        toast.show({ variant: "info", message: "Egress tunnel stopped" })
      },
    )

  const phaseColor = (state: EgressPublicEgressState) => {
    if (state.phase === "ready" || state.phase === "active")
      return state.error ? theme.text.feedback.error.base : theme.text.feedback.success.base
    if (state.phase === "failed") return theme.text.feedback.error.base
    if (state.phase === "starting" || state.phase === "rotating" || state.phase === "stopping")
      return theme.text.feedback.warning.base
    return theme.text.muted
  }

  const phaseSummary = (state: EgressPublicEgressState) =>
    state.exitIp ? `${state.phase} · ${state.exitIp}` : state.phase

  const statusLines = (state: EgressPublicEgressState) => {
    const lines: string[] = []
    if (state.error) lines.push(`Error: ${state.error}`)
    const failure = error()
    if (failure && failure !== state.error) lines.push(`Error: ${failure}`)
    if (state.step) lines.push(`Step: ${state.step}`)
    if (state.lastRotation) {
      const rotation = state.lastRotation
      const ips =
        rotation.ipBefore || rotation.ipAfter ? ` (${rotation.ipBefore ?? "?"} → ${rotation.ipAfter ?? "?"})` : ""
      lines.push(`Last rotation: ${rotation.status}${ips}`)
    }
    const missing = data()?.missing ?? 0
    if (missing > 0) lines.push(`${missing} dependenc${missing === 1 ? "y" : "ies"} missing`)
    return lines
  }

  const sourceLabel = (response: EgressSettingsResponse, key: keyof EgressSettingsResponse["sources"]) =>
    response.sources[key] === "env" ? " (env)" : ""

  const options = createMemo<DialogSelectOption<Row>[]>(() => {
    const response = data()
    if (!response) return []
    const state = response.egressState
    const settings = response.settings
    const working = busy()
    const result: DialogSelectOption<Row>[] = [
      {
        value: "status",
        title: "Status",
        searchText: "phase tunnel exit ip error last rotation",
        description: state.exitIp ? `Exit IP ${state.exitIp}` : "No verified exit IP",
        footer: phaseSummary(state),
        footerColor: phaseColor(state),
        details: statusLines(state),
      },
      {
        value: "mode",
        title: "Mode",
        searchText: "direct warp tor network routing",
        description: "Exit routing mode; loopback and private hosts always stay direct",
        footer: settings.egress,
      },
    ]
    if (settings.egress === "warp") {
      result.push({
        value: "protocol",
        title: "WARP protocol",
        searchText: "masque wireguard warp transport",
        description: "Tunnel transport used for Cloudflare WARP",
        footer: settings.warpProtocol,
      })
    }
    result.push(
      {
        value: "test",
        title: "Test exit IP",
        searchText: "probe verify check tunnel",
        description: "Probe the active route and verify the exit IP",
        footer: working === "test" ? "testing…" : "run",
      },
      {
        value: "rotate",
        title: "Rotate exit IP",
        searchText: "newnym new ip change exit",
        description: "Burn the current exit IP and request a fresh tunnel",
        footer: working === "rotate" ? "rotating…" : "run",
      },
      {
        value: "setup",
        title: "Setup dependencies",
        searchText: "install dependencies sidecar warp tor",
        description: "Install sidecar dependencies and start the tunnel",
        footer:
          working === "setup" ? "setting up…" : response.missing > 0 ? `${response.missing} missing` : "run",
      },
      {
        value: "stop",
        title: "Stop tunnel",
        searchText: "stop disconnect kill tunnel",
        description: "Stop the active tunnel process",
        footer: working === "stop" ? "stopping…" : "run",
      },
      {
        value: "autoRotate",
        title: "Auto-rotate",
        searchText: "rotate free usage limit quota 429 403",
        description: "Rotate when opencode.ai reports a free usage limit",
        footer: `${settings.autoRotate ? "on" : "off"}${sourceLabel(response, "autoRotate")}`,
      },
      {
        value: "autoReset",
        title: "Auto-reset on free limit",
        searchText: "auto reset continue wave quota 429 403",
        description: "Rotate and continue active chats when opencode.ai reports a free usage limit",
        footer: `${settings.autoReset ? "on" : "off"}${sourceLabel(response, "autoReset")}`,
      },
      {
        value: "cap",
        title: "Max rotations per hour",
        searchText: "cap limit auto rotate per hour budget",
        description: "Rolling-hour rotation reservation cap",
        footer: `${settings.autoRotateMaxPerHour}${sourceLabel(response, "autoRotateMaxPerHour")}`,
      },
      {
        value: "resume",
        title: "Resume after rotation",
        searchText: "retry resume refused request",
        description: "Retry the refused request once after a verified rotation",
        footer: `${settings.resumeAfterRotation ? "on" : "off"}${sourceLabel(response, "resumeAfterRotation")}`,
      },
      {
        value: "identity",
        title: "Egress identity",
        searchText: "session header cache key identity opt-in",
        description: "Rotate the session identity per exit IP epoch (opt-in)",
        footer: `${settings.egressIdentity ? "on" : "off"}${sourceLabel(response, "egressIdentity")}`,
      },
    )
    return result
  })

  const select = (row: Row) => {
    if (row === "status") {
      void refresh(true)
      return
    }
    if (row === "test") return runTest()
    if (row === "rotate") return runRotate()
    if (row === "setup") return runSetup()
    if (row === "stop") return runStop()
    change(1, row)
  }

  return (
    <DialogSelect
      title={busy() ? `Egress · ${busy()}…` : "Egress"}
      description="Exit routing and IP rotation for opencode.ai"
      searchInTitle
      titlePlaceholder="Search egress settings"
      options={options()}
      preserveSelection
      renderFilter={options().length > 0}
      ref={(value) => {
        list = value
      }}
      onCancel={props.onClose}
      onSelect={(option) => select(option.value)}
      emptyView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text
            fg={error() ? theme.text.feedback.error.base : theme.text.muted}
            wrapMode="word"
          >
            {loading() ? "Loading egress settings…" : (error() ?? "Egress is unavailable")}
          </text>
        </box>
      }
      footerHints={newDesigns() ? [] : [{ title: "change", label: "←/→" }]}
      bindings={[
        {
          bind: "left",
          title: "Previous value",
          group: "Egress",
          run: () => change(-1),
        },
        {
          bind: "right",
          title: "Next value",
          group: "Egress",
          run: () => change(1),
        },
      ]}
    />
  )
}
