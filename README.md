# Ambulance simple

![Ambulance simple · Public Beta](docs/banner.png)

[![Version](https://img.shields.io/github/v/release/KLiToRoKK/Ambulance-simple?include_prereleases&label=version)](https://github.com/KLiToRoKK/Ambulance-simple/releases) [![Release downloads](https://img.shields.io/github/downloads/KLiToRoKK/Ambulance-simple/total?label=downloads)](https://github.com/KLiToRoKK/Ambulance-simple/releases) ![Windows x64](https://img.shields.io/badge/Windows-x64-555d83) ![Chromium 148.0.7778.215](https://img.shields.io/badge/Chromium-148.0.7778.215-555d83)

**One browser. Separate profiles. Independent connections.**

Ambulance simple is a portable Chromium browser for Windows. Each profile keeps its own tabs, cookies and history, and connects through the server you choose. You can check your email through one server and open a work forum through another, with both windows open at the same time. Your Windows VPN settings stay as they are.

The profile manager runs locally, requires no cloud account and sends no developer telemetry.

**[Download the public beta for Windows x64](https://github.com/KLiToRoKK/Ambulance-simple/releases/tag/v0.1.22-beta.4-r2)** · [All releases](https://github.com/KLiToRoKK/Ambulance-simple/releases) · [Русский](README.ru.md)

## Public beta

You can use this build to run profiles with independent connections. Browser fingerprinting features are still experimental. We are working on making the device information reported by each profile more consistent. [Report an issue](https://github.com/KLiToRoKK/Ambulance-simple/issues)

## Quick start

1. Extract the entire ZIP to a folder you can write to, then run `Ambulance simple.exe`.
2. Select **English** in the top bar of the profile manager.
3. Click **Create profile**, enter a name and paste your connection link. The manager selects the protocol automatically.
4. Click **Save**, then **Start**. A Chromium window opens once the connection check succeeds.

![Creating a profile and starting its browser window in the English interface](docs/profile-demo.gif)

## Profile features

- **Independent connections.** Each running profile gets its own local proxy port and network client process. If that process exits, the manager closes the associated browser window.
- **Region and time zone.** The profile card shows the country and time zone for its exit IP. Click the flag to check the region again. If HTTPS works but the time zone is unknown, you can choose one for the current session.
- **Connection tests.** **Ping** measures HTTPS latency. **Speed** downloads 5 MB through the selected profile.
- **Standard and incognito sessions.** Standard mode saves tabs, history and cookies. Incognito starts a temporary session. Switch back to standard mode to reopen your saved tabs.
- **Optional PIN.** Set a 4–6 digit PIN to unlock the manager. Three incorrect attempts trigger a one-minute timeout.
- **Tray and search.** Closing the manager window sends it to the Windows system tray. Searches from the browser address bar use DuckDuckGo by default.

## Supported protocols

| Protocol | Supported configurations |
| --- | --- |
| VLESS | TCP, WebSocket, gRPC and XHTTP, with TLS or REALITY where supported |
| Hysteria 2 | `hy2://` and `hysteria2://` links, including Salamander obfuscation |
| NaïveProxy | HTTPS, with or without a username and password |
| SOCKS5 | With or without username and password authentication |

The portable package includes sing-box and Xray-core.

## Privacy and local storage

Profiles and browsing data are stored in the `data` folder next to the application. Windows encrypts saved connection links for the current Windows account. The PIN controls access to the manager interface. Encrypting the entire profile folder requires separate disk protection.

Chromium is configured to restrict direct WebRTC UDP traffic and local DNS lookups. The manager queries IPinfo and IP.SB in parallel through the profile connection. If they are slow or unavailable, Cloudflare can provide the exit IP and country. At startup, the manager can also check HTTPS through the proxy using example.com. The checks share a 15-second limit. If the proxy server is specified by hostname, the network client may first need to resolve it through Cloudflare DNS to establish the tunnel. The region lookup also checks the connection. The latency and speed tests use Cloudflare.

The manager keeps up to three snapshots of profile settings. **Confirmed deletion skips the Windows Recycle Bin.** The manager removes the profile from its snapshots, deletes the browser data folder and retries interrupted deletions on startup. External backups are unaffected.

## Custom Chromium build

Ambulance simple ships with a custom build of Chromium 148.0.7778.215. WebGPU remains available for rendering and computation. When a site requests `GPUAdapterInfo`, the `vendor`, `architecture`, `device` and `description` fields return empty strings. [Read the WebGPU patch](engine/webgpu-private-adapter-info.patch)

Each profile stores a fingerprint seed. The editor shows the CPU and GPU settings associated with it. We plan to expand the available configurations and improve consistency across browser APIs. This beta cannot guarantee anonymity or that a profile will pass third-party fingerprint checks.

## Source and components

[Profile manager source](app) · [Chromium patches](engine) · [Component licenses](licenses)

The manager uses Electron and builds on [Morph Browser](https://github.com/ppouria/morph-browser/tree/c1604ae6ffcba8b0eabca139d4a427243bcc1f64). The browser uses Chromium and [Fingerprint Chromium](https://github.com/adryfish/fingerprint-chromium/releases/tag/148.0.7778.215). Network connections are handled by [sing-box](https://github.com/SagerNet/sing-box/tree/v1.14.4) and [Xray-core](https://github.com/XTLS/Xray-core/releases/tag/v26.11.9).
