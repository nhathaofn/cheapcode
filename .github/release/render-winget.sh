#!/usr/bin/env bash
# render-winget.sh <sign-windows dir> <sign-desktop-windows-installer dir> <out dir>: writes the WinGet manifests for
# CheapCode.CheapCode and CheapCode.CheapCode.Desktop. Submission to microsoft/winget-pkgs is paused until the packages
# are accepted, so the workflow only uploads them.
. "$(dirname "$0")/lib.sh"

cli=$1 desktop=$2 out=$3
sum() { sha256 "$1" | cut -c1-64 | tr a-f A-F; }
base="https://opencode.ai/files/bin/$OPENCODE_VERSION"
date=$(date -u +%F)
header() {
  printf '# yaml-language-server: $schema=https://aka.ms/winget-manifest.%s.1.12.0.schema.json\n\nPackageIdentifier: %s\nPackageVersion: %s\n' \
    "$2" "$1" "$OPENCODE_VERSION"
}
footer() { printf 'ManifestType: %s\nManifestVersion: 1.12.0\n' "$1"; }
manifests() {
  local id=$1 name=$2 description=$3 moniker=$4
  shift 4
  mkdir -p "$out/$id"
  { header "$id" version; echo "DefaultLocale: en-US"; footer version; } > "$out/$id/$id.yaml"
  { header "$id" installer; printf '%s\n' "$@" "ReleaseDate: $date"; footer installer; } > "$out/$id/$id.installer.yaml"
  {
    header "$id" defaultLocale
    printf '%s\n' "PackageLocale: en-US" "Publisher: CheapCode" "PublisherUrl: https://anoma.ly/" \
      "PublisherSupportUrl: https://github.com/anomalyco/opencode/issues" "PrivacyUrl: https://opencode.ai/legal/privacy-policy" \
      "PackageName: $name" "PackageUrl: https://opencode.ai/" "License: MIT" "LicenseUrl: https://github.com/anomalyco/opencode/blob/HEAD/LICENSE" \
      "ShortDescription: $description" "Moniker: $moniker" "Tags:" "- ai" "- coding-agent" "- developer-tools" \
      "Documentations:" "- DocumentLabel: Docs" "  DocumentUrl: https://opencode.ai/docs"
    footer defaultLocale
  } > "$out/$id/$id.locale.en-US.yaml"
}

manifests CheapCode.CheapCode "CheapCode CLI" "The CheapCode AI coding agent for the terminal." cheapcode \
  "InstallerType: zip" "NestedInstallerType: portable" "NestedInstallerFiles:" \
  "- RelativeFilePath: opencode.exe" "  PortableCommandAlias: opencode" "Commands:" "- opencode" "Installers:" \
  "- Architecture: x64" "  InstallerUrl: $base/opencode-windows-x64-baseline.zip" "  InstallerSha256: $(sum "$cli/opencode-windows-x64-baseline.zip")" \
  "- Architecture: arm64" "  InstallerUrl: $base/opencode-windows-arm64.zip" "  InstallerSha256: $(sum "$cli/opencode-windows-arm64.zip")"

# The display name and uninstall key match what cheapcode-setup registers for ai.cheapcode.desktop.
manifests CheapCode.CheapCode.Desktop "CheapCode" "The CheapCode desktop app." cheapcode-desktop \
  "InstallerType: exe" "Scope: user" "UpgradeBehavior: install" "ProductCode: ai.cheapcode.desktop" \
  "InstallerSwitches:" "  Silent: --silent" "  SilentWithProgress: --silent" "  InstallLocation: --dir \"<INSTALLPATH>\"" \
  "Protocols:" "- cheapcode" "Installers:" \
  "- Architecture: x64" "  InstallerUrl: $base/cheapcode-desktop-win-x64.exe" "  InstallerSha256: $(sum "$desktop/cheapcode-desktop-win-x64.exe")" \
  "- Architecture: arm64" "  InstallerUrl: $base/cheapcode-desktop-win-arm64.exe" "  InstallerSha256: $(sum "$desktop/cheapcode-desktop-win-arm64.exe")"
tail -n +1 "$out"/*/*
