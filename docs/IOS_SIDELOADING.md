# Installing the iPhone app (sideloading)

`LocalAIStudio.ipa` on the GitHub Releases page is **unsigned**. iOS only runs signed apps, so
you sign it with your own Apple ID while installing it. Two Windows tools can do this: Sideloadly
and 3uTools. Both run on your PC; this project never sees your Apple ID.

> **Your Apple ID is entered only into the signing tool, never into this app, its scripts or a
> chat.** Consider a secondary Apple ID used only for sideloading. Your Apple ID password and any
> two-factor codes stay between you, the tool and Apple.

## Before you start

1. Download `LocalAIStudio.ipa` and `SHA256SUMS.txt` from the release, and check the file:
   ```powershell
   Get-FileHash .\LocalAIStudio.ipa -Algorithm SHA256
   ```
   The hash must match the `LocalAIStudio.ipa` line in `SHA256SUMS.txt`.
2. Connect the iPhone to the PC with a cable, unlock it, and tap **Trust This Computer**.
3. iPhone requirement: iOS 16.4 or newer (the app's deployment target).

## Option A: Sideloadly

1. Install Sideloadly from <https://sideloadly.io> (its own site only). Sideloadly's FAQ says that
   on Windows it needs the iTunes and iCloud apps from Apple's website, not the Microsoft Store
   versions.
2. Open Sideloadly. Drag `LocalAIStudio.ipa` onto the IPA icon.
3. Pick your iPhone in the device list and type your Apple ID into the Apple account field.
4. Click **Start**, then enter the password and any two-factor code when Sideloadly asks.
5. When it says **Done**, continue with [On the iPhone](#on-the-iphone).

## Option B: 3uTools

1. Install 3uTools from its own website and connect the iPhone.
2. Open **Toolbox → IPA Signature**, add your Apple ID, and add `LocalAIStudio.ipa`.
3. Sign it, then install the signed IPA from **Apps → Install** (menu names can change between
   3uTools versions).

## On the iPhone

1. **Developer Mode** (iOS 16 and later): Settings → Privacy & Security → **Developer Mode** → on.
   The iPhone restarts and asks you to confirm. The option only appears after a sideloaded app has
   been installed.
2. **Trust the developer profile**: Settings → General → **VPN & Device Management** → your Apple ID
   → **Trust**.
3. Open **Local AI Studio**. Allow **Local Network** access when asked; without it the app can't
   reach your PC.
4. On the PC, run `.\scripts\pair.ps1` and scan the QR code (or type the address and the code).

## Free Apple ID limits

| | Free Apple ID | Paid Apple Developer Program |
|---|---|---|
| App expires after | **7 days**; re-sign and reinstall before then | 1 year |
| Sideloaded apps active at once | 3 | No practical limit |
| New App IDs | 10 per rolling 7-day window | Not limited in practice |

When the app expires it won't open, but nothing is lost: your media lives on the PC, and the
pairing stays in the iPhone's keychain. Re-sign the same IPA with the same Apple ID and install it
over the old one. Sideloadly can re-sign automatically while the iPhone is on the same Wi-Fi as
the PC (see its FAQ).

These limits are Apple's and change without notice. They come from the Sideloadly FAQ and the
Corellium Sideloadly guide, not from Apple documentation. Some sources say the App ID window
resets after 4 days rather than 7; this hasn't been verified against Apple.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Untrusted Developer" | Trust the profile (step 2 above) |
| "Unable to install", or the app crashes at launch | Make sure the hash matches; re-sign; check iOS is 16.4+ |
| App opens but can't find the PC | Settings → Privacy & Security → Local Network → Local AI Studio on. Phone and PC on the same Wi-Fi, and the firewall rule added ([WINDOWS_SETUP.md](WINDOWS_SETUP.md#firewall-needed-for-phones-on-wi-fi)) |
| Away from home | Pair using Tailscale. The `name.tailnet.ts.net` address is the most reliable choice on iOS; `100.x.y.z` addresses are allowed too |
| "Maximum number of apps" | Free Apple IDs allow 3 sideloaded apps at once. Remove one |

## Sources

- Sideloadly FAQ: <https://sideloadly.io/faq>
- Corellium, "Sideloadly": <https://support.corellium.com/features/apps/sideloadly>
- Apple, Developer Mode: <https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device>
