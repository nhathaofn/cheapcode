import { describe, expect, test } from "bun:test"
import { canonicalEgressIdentity, isIpv6EgressIdentity, nextFreeReset } from "../src/egress-identity.js"

describe("egress identity", () => {
  test("IPv4 identity stays exact", () => {
    expect(canonicalEgressIdentity("203.0.113.9")).toBe("203.0.113.9")
    expect(canonicalEgressIdentity(" 203.0.113.9 ")).toBe("203.0.113.9")
    expect(canonicalEgressIdentity("203.0.113.9")).not.toBe(canonicalEgressIdentity("203.0.113.10"))
  })

  test("IPv6 identity collapses to its /64 prefix", () => {
    expect(canonicalEgressIdentity("2a09:bac5:509:2e6::1")).toBe("2a09:bac5:509:2e6::")
    expect(canonicalEgressIdentity("2A09:BAC5:0509:02E6:0000:0000:0000:0001")).toBe("2a09:bac5:509:2e6::")
    expect(canonicalEgressIdentity("2a09:bac5:509:2e6:1:2:3:4")).toBe("2a09:bac5:509:2e6::")
    expect(canonicalEgressIdentity("2a09:bac5:509:2e6:ffff:ffff:ffff:ffff")).toBe("2a09:bac5:509:2e6::")
    // Same /64 is one spent bucket; the next /64 is distinct.
    expect(canonicalEgressIdentity("2a09:bac5:509:2e7::1")).toBe("2a09:bac5:509:2e7::")
    expect(canonicalEgressIdentity("2a09:bac5:509:2e7::1")).not.toBe(canonicalEgressIdentity("2a09:bac5:509:2e6::1"))
    expect(canonicalEgressIdentity("2001:db8::1")).toBe("2001:db8::")
    expect(canonicalEgressIdentity("::1")).toBe("::")
  })

  test("brackets and scope zones are stripped before parsing", () => {
    expect(canonicalEgressIdentity("[2a09:bac5:509:2e6::1]")).toBe("2a09:bac5:509:2e6::")
    expect(canonicalEgressIdentity("[2a09:bac5:509:2e6::1%eth0]")).toBe("2a09:bac5:509:2e6::")
    expect(canonicalEgressIdentity("[203.0.113.9]")).toBe("203.0.113.9")
  })

  test("IPv4-mapped IPv6 uses the IPv4 address instead of ::/64", () => {
    expect(canonicalEgressIdentity("::ffff:203.0.113.9")).toBe("203.0.113.9")
    expect(canonicalEgressIdentity("::ffff:cb00:7109")).toBe("203.0.113.9")
    expect(isIpv6EgressIdentity("::ffff:203.0.113.9")).toBe(false)
  })

  test("invalid input becomes an empty identity", () => {
    expect(canonicalEgressIdentity("")).toBe("")
    expect(canonicalEgressIdentity("   ")).toBe("")
    expect(canonicalEgressIdentity(undefined)).toBe("")
    expect(canonicalEgressIdentity(null)).toBe("")
    expect(canonicalEgressIdentity("not-an-ip")).toBe("")
    expect(canonicalEgressIdentity("999.1.1.1")).toBe("")
    expect(canonicalEgressIdentity("1.2.3")).toBe("")
    expect(canonicalEgressIdentity("2001:db8:::1")).toBe("")
  })

  test("isIpv6EgressIdentity distinguishes canonical IPv6 /64 prefixes from IPv4", () => {
    expect(isIpv6EgressIdentity("2a09:bac5:509:2e6::1")).toBe(true)
    expect(isIpv6EgressIdentity("2001:db8::")).toBe(true)
    expect(isIpv6EgressIdentity("203.0.113.9")).toBe(false)
    expect(isIpv6EgressIdentity("")).toBe(false)
    expect(isIpv6EgressIdentity("bogus")).toBe(false)
  })

  test("nextFreeReset is the next UTC midnight plus 65 minutes", () => {
    const noon = Date.UTC(2026, 0, 1, 12, 0, 0)
    expect(nextFreeReset(noon)).toBe(Date.UTC(2026, 0, 2, 1, 5, 0))
    // The reset is anchored to the next UTC day boundary, so times just after
    // midnight (including during the 00:00-01:05 reset window) wait until the
    // following day's 01:05 UTC rather than expiring mid-window.
    const justBeforeReset = Date.UTC(2026, 0, 2, 1, 4, 59)
    expect(nextFreeReset(justBeforeReset)).toBe(Date.UTC(2026, 0, 3, 1, 5, 0))
    const atReset = Date.UTC(2026, 0, 2, 1, 5, 0)
    expect(nextFreeReset(atReset)).toBe(Date.UTC(2026, 0, 3, 1, 5, 0))
    expect(nextFreeReset(Date.UTC(2026, 0, 2, 0, 30, 0))).toBe(Date.UTC(2026, 0, 3, 1, 5, 0))
    expect(nextFreeReset(0)).toBe(Date.UTC(1970, 0, 2, 1, 5, 0))
  })
})
