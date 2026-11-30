# iOS build (unsigned IPA)

The iPhone app is built by GitHub Actions on a macOS runner and published as an **unsigned**
`LocalAIStudio.ipa`. No Apple Developer account, certificate, provisioning profile or EAS account
is used anywhere in CI. You sign the IPA yourself when you install it
([IOS_SIDELOADING.md](IOS_SIDELOADING.md)).

## Where it runs

| Workflow | When | Output |
|---|---|---|
| `.github/workflows/build-ios.yml` | Push to `main` or a pull request touching `apps/mobile`, `packages` or the lockfile, or manually (Actions → Build iOS → Run workflow) | Artifact `ios-ipa` (IPA + `.sha256`), kept 30 days |
| `.github/workflows/release.yml` | A tag `vX.Y.Z` | The same build, attached to the GitHub Release, only after backend and JS tests pass |

## What the build does

1. Selects the newest Xcode on the `macos-26` runner.
2. `pnpm install --frozen-lockfile`, then `expo install --check` and `expo-doctor`.
3. `expo prebuild --platform ios --clean` generates `apps/mobile/ios` from `app.json` (the folder is
   never committed), then `pod install`.
4. `xcodebuild … -configuration Release -sdk iphoneos -destination generic/platform=iOS ARCHS=arm64
   CODE_SIGNING_ALLOWED=NO`. The Release configuration embeds the JavaScript bundle
   (`main.jsbundle`), so the app runs on its own without a Metro dev server.
5. **Validates the `.app` before packaging**, and fails the build if any check fails:
   - bundle id is `com.almorjy.localaistudio` and `DTPlatformName` is `iphoneos` (a device build,
     not a simulator build);
   - the local network, camera and photo library permission strings and version keys are present;
   - App Transport Security does **not** allow arbitrary loads;
   - the executable has an `arm64` slice and no simulator platform load command;
   - `main.jsbundle` is present and no development client (`EXDevLauncher`) is bundled.
6. Packages `Payload/<App>.app` into `LocalAIStudio.ipa` (`zip -qryX`, which keeps framework
   symlinks), re-opens it and checks the executable is byte-identical, and writes a SHA-256.

## Network access from the app

The app talks plain HTTP to your own PC, so `app.json` sets App Transport Security to:

- `NSAllowsLocalNetworking: true`. Per Apple's documentation this allows unqualified names,
  `.local` names and IPv4/IPv6 addresses, which covers home Wi-Fi addresses like `192.168.1.20`.
- An exception for `*.ts.net` (Tailscale MagicDNS names).
- An exception for `100.64.0.0/10` (Tailscale addresses). iOS 17+ accepts CIDR ranges in
  `NSExceptionDomains`; older versions ignore the entry.
- `NSAllowsArbitraryLoads: false`, so the app can't make insecure connections to the internet.

iOS shows a **Local Network** permission prompt the first time the app connects. If you deny it,
re-enable it in Settings → Privacy & Security → Local Network → Local AI Studio.

## Building locally (needs a Mac)

```bash
pnpm install
cd apps/mobile
npx expo prebuild --platform ios --clean
cd ios && pod install && cd ..
npx expo run:ios --configuration Release --device   # signs with your own Apple ID in Xcode
```

## Version numbers

`release.yml` refuses to publish unless the tag matches the `version` in `package.json`,
`apps/mobile/package.json`, `apps/mobile/app.json` and `backend/pyproject.toml`. Bump all four
(and `ios.buildNumber` / `android.versionCode` in `app.json`) before tagging.

## Not yet verified

The workflow's YAML and shell steps have been checked locally (parsing, `bash -n`, the version
check), and `expo export --platform ios` and `expo-doctor` pass on this machine. The macOS build
itself has **not run yet**: it runs the first time the repository is pushed to GitHub.
