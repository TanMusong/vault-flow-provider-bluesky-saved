# Bluesky Saved Download

[简体中文](README_ZH.md) | English

Convert Bluesky bookmarks into a download task flow — the Bluesky data-source provider for [Vault Flow](https://github.com/TanMusong/vault-flow).

## What is this

Periodically fetches the Bluesky bookmarks list and describes every post's images/videos (galleries and embedded clips included) as download requests for the Vault Flow core to fetch and archive. Bookmarks are left untouched; filenames are built from the post rkey.

The core handles transfer, concurrency, retries, download records and preview; this package only collects and describes.

## Install

- **Web UI (recommended)**: open the Vault Flow "Providers" page and install/update "Bluesky Saved Download".
- **Manual**: download `provider.zip` from [Releases](https://github.com/TanMusong/vault-flow-provider-bluesky-saved/releases) and import it on the Providers page.

## Login & configuration

| Field | Description |
|-------|-------------|
| Username | Your Bluesky handle (e.g. `your-handle.bsky.social`) |
| App Password | Generate one in Bluesky Settings → Privacy & security → App passwords (not your account password) |
| Task Name | Used as the `{task}` variable in the download path |
| Download Path Template | Storage path relative to the download directory; variables: `{type}/{task}/{author}/{author_id}` |

Login state is stored in provider storage (`ctx.storage`). When it expires the task is marked "login expired" and its schedule pauses until the user logs in again.

## Development

```bash
npm ci
npm run build
```

Implements the `VaultProvider` interface from `@vault-flow/provider-api`;
see [vault-flow-provider-api](https://github.com/TanMusong/vault-flow-provider-api) for the API reference.

## License

MIT
