# Local AI Studio — mobile

Expo SDK 58 / React Native 0.88 client for the Local AI Studio PC server. It never runs inference itself: every
generation happens on the paired Windows PC, reached over the LAN or Tailscale.

```powershell
pnpm install                     # from the repo root (workspace)
pnpm --filter @las/mobile start  # Expo dev server; open in a development build
pnpm --filter @las/mobile typecheck
pnpm --filter @las/mobile test   # i18n key parity
```

Routes live in `src/app` (expo-router). Shared logic comes from `@las/api-client`, `@las/core` and `@las/types`
(generated from the server's OpenAPI document). See `docs/IOS_BUILD.md` for the unsigned IPA and
`docs/IOS_SIDELOADING.md` for installing it.
