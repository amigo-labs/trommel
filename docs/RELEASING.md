# Releasing amigo-trommel

Releases work as in Pincel.

## How a release happens

1. Every push to `main` refreshes the release PR (`release-please.yml`). The PR:
   - bumps the version in the Cargo manifests, `package.json` files and `tauri.conf.json`
   - writes `CHANGELOG.md` from the Conventional Commits
2. Merging that PR tags `v<version>` and runs `release.yml`, which:
   - builds the desktop installers (Windows x64 NSIS/MSI, macOS universal DMG, Linux x64 AppImage/deb/rpm) with signed updater artifacts
   - builds the CLIs `trommel-mcp` and `amigo-trommel-build` for the same three platforms
   - writes `SHA256SUMS` and the updater manifest `latest.json`
   - attaches everything to the GitHub release and publishes it
3. Installed desktop apps find the update through `latest.json`. Help ▸ "Nach Updates suchen …" checks at once.

To rebuild an existing tag, run the *Release* workflow by hand with the tag.

## Secrets

Trommel uses the amigo-labs organization secrets that Pincel uses:

| Secret | Purpose |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | The organization's Tauri updater key |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password |
| `RELEASE_PLEASE_TOKEN` | Optional PAT. With it, CI also runs on the release PR |

The matching public key is `plugins.updater.pubkey` in `apps/amigo-trommel/src-tauri/tauri.conf.json`. If the organization key ever changes, put the new public key there; older installs then cannot verify updates any more.

## Code signing

There is no CA certificate yet, so:

- Windows SmartScreen and macOS Gatekeeper warn on the first launch.
- The updater only installs files signed with the updater key above.
