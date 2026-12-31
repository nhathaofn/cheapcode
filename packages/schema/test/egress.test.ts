import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import * as Egress from "../src/egress.js"

const baseSettings = {
  autoRotate: true,
  autoRotateMaxPerHour: 30,
  egress: "direct",
  autoReset: true,
  warpProtocol: "masque",
  resumeAfterRotation: true,
  egressIdentity: false,
} as const

const baseSources = {
  autoRotate: "default",
  autoRotateMaxPerHour: "default",
  egress: "default",
  autoReset: "default",
  warpProtocol: "default",
  resumeAfterRotation: "default",
  egressIdentity: "default",
} as const

describe("egress autoReset schema", () => {
  test("Settings accepts boolean autoReset and rejects invalid or missing values", () => {
    expect(Schema.decodeUnknownSync(Egress.Settings)(baseSettings)).toEqual(baseSettings)
    expect(() => Schema.decodeUnknownSync(Egress.Settings)({ ...baseSettings, autoReset: "true" })).toThrow()
    expect(() => Schema.decodeUnknownSync(Egress.Settings)({ ...baseSettings, autoReset: 1 })).toThrow()
    const missing = {
      autoRotate: baseSettings.autoRotate,
      autoRotateMaxPerHour: baseSettings.autoRotateMaxPerHour,
      egress: baseSettings.egress,
      warpProtocol: baseSettings.warpProtocol,
      resumeAfterRotation: baseSettings.resumeAfterRotation,
      egressIdentity: baseSettings.egressIdentity,
    }
    expect(() => Schema.decodeUnknownSync(Egress.Settings)(missing)).toThrow()
  })

  test("SettingsPatch accepts optional boolean autoReset and rejects non-booleans", () => {
    expect(Schema.decodeUnknownSync(Egress.SettingsPatch)({ autoReset: true })).toEqual({ autoReset: true })
    expect(Schema.decodeUnknownSync(Egress.SettingsPatch)({ autoReset: false })).toEqual({ autoReset: false })
    expect(Schema.decodeUnknownSync(Egress.SettingsPatch)({})).toEqual({})
    expect(() => Schema.decodeUnknownSync(Egress.SettingsPatch)({ autoReset: 1 })).toThrow()
    expect(() => Schema.decodeUnknownSync(Egress.SettingsPatch)({ autoReset: "true" })).toThrow()
  })

  test("SettingsSources and SettingsKey include autoReset", () => {
    expect(Schema.decodeUnknownSync(Egress.SettingsSources)(baseSources)).toEqual(baseSources)
    expect(() => Schema.decodeUnknownSync(Egress.SettingsSources)({ ...baseSources, autoReset: "bogus" })).toThrow()
    expect(Schema.decodeUnknownSync(Egress.SettingsKey)("autoReset")).toBe("autoReset")
  })
})
