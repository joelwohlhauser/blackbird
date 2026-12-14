# Updating Blackbird

Blackbird desktop and remote server releases come from [Blackbird's GitHub Releases](https://github.com/joelwohlhauser/blackbird/releases). The release workflow publishes one stable channel with macOS Apple Silicon desktop installers and self-contained server archives for `linux-x64`, `linux-arm64`, and `darwin-arm64`.

## Desktop updates

Install a release DMG once to get the release feed and persistent signing identity. An app installed with the former local deployment script needs this one-time replacement too. Replacing the app keeps the data in `~/.blackbird/userdata`.

When public releases are available, Blackbird shows available updates at the bottom of the left sidebar. Download the update, then choose **Restart to update** when you are ready. Blackbird waits for that explicit action before restarting. You can also check for updates in **Settings → About**.

Blackbird checks public GitHub releases automatically. No GitHub account or token is required to receive updates.

Releases are self-signed and not notarized by Apple. macOS may require approval in **System Settings → Privacy & Security** on first installation, and may ask for Keychain access after an update.

## Before restarting

A restart interrupts running agent turns and terminal commands. Saved conversations, settings, and project files remain. Finish work that cannot be interrupted before choosing **Restart to update**.

**Settings → Maintenance → Continue threads after restarts** can resume supported active threads when Blackbird starts again. It does not restore every terminal process or enable automatic startup. Threads waiting for an approval or answer remain waiting.

## Remote environments

Remote hosts supervised by `blackbird-managed.service` (installed via `scripts/install.sh` and `t3 service install`) update from Blackbird's GitHub Releases directly from the sidebar Update action alongside the desktop app, or locally on the host with `t3 update`.

Legacy manual `blackbird.service` installations cannot self-update and require a one-time migration to `blackbird-managed.service`: copy any custom service environment variables (such as `T3CODE_PORT` or `T3CODE_HOST`) into `<T3CODE_HOME>/service.env`, stop and disable the legacy unit, run `scripts/install.sh` with `T3CODE_HOME` pointing at the existing Blackbird directory to preserve the database, identity, and Remote link, and run `t3 service install`.

Do not use an upstream `npx t3` command against a Blackbird home, and do not start a second server against the same data directory. Keep client and remote versions aligned when a feature changes both surfaces.

## Providers

Provider updates are separate from desktop and remote-service updates. **Settings → Providers** shows the provider status and supported update actions for each environment. Installation and authentication belong to the machine running that provider.

## If an update fails

Retry the offered action after reading its error. If the app cannot apply the update, quit Blackbird and install the latest release DMG manually. Keep the existing data directory.

If Blackbird reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. An older version may be unable to open the database even if it started successfully before.
