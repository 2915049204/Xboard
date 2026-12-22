# Xboard Free

This branch removes desktop subscription limits on database connections, server profiles and tunnels. Local use requires no account. Build this branch for the Free installer. Website links below point to the upstream project. Windows stores data separately in `%LOCALAPPDATA%\x-board-free`.

Release builds have no cloud endpoint by default. Set `XB_API_BASE` to your self-hosted server origin before building or launching the app. Sync requires sign-in and a separate passphrase. Public tunnels require a configured domain. External services may charge for usage.

**A desktop workspace for database development, server operations, and API testing on Windows and macOS.**

[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-blue.svg)](LICENSE) [![License: MIT + NO CLAUDE](https://img.shields.io/badge/NO%20CLAUDE-excluded-red.svg)](LICENSE) [![Version](https://img.shields.io/badge/version-2.3.2-informational.svg)](https://xboard.com.cn/changelog) [![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey.svg)](https://xboard.com.cn/#download) [![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB.svg?logo=tauri&logoColor=white)](https://v2.tauri.app/) [![Vue](https://img.shields.io/badge/Vue-3-4FC08D.svg?logo=vue.js&logoColor=white)](https://vuejs.org/)

**English** | [简体中文](./README.zh-CN.md)

Current version: `2.3.2`

[Website](https://xboard.com.cn/) · [Preview](#preview) · [Download Xboard](https://xboard.com.cn/#download) · [User guide](https://xboard.com.cn/docs) · [Release history](https://xboard.com.cn/changelog) · [Build from source](#build-from-source) · [License](#license)

### Featured sponsors

| [![Mars Cloud](./docs/images/sponsors/mars-cloud-preview.jpg)](https://mars-cloud.cn/)<br>[Mars Cloud](https://mars-cloud.cn/) | [![MaDao Chenggong](./docs/images/sponsors/sms-preview.jpg)](https://sms.mars-coder.cn/)<br>[MaDao Chenggong](https://sms.mars-coder.cn/) | [![AI Shop](./docs/images/sponsors/ai-shop-preview.jpg)](https://aishopx.cn)<br>[AI Shop](https://aishopx.cn) |
| :---: | :---: | :---: |
| Cloud servers and application deployment | SMS and email verification services | AI tools such as Codex, GPT, and Cursor |

We thank these sponsors and our [other partners](#partners-and-links) for supporting Xboard.

---

Xboard keeps your database connections, remote terminals, and HTTP requests in one window. When an API returns stale data, you can replay the request, inspect the cached value in Redis, compare it with the database row, and check the server logs over SSH.

Connection profiles live on your device by default. You can work locally without running the web service. Account sync and AI assistance are optional.

## Preview

Click a screenshot to view the full image.

| Local services | Database workspace |
| :--- | :--- |
| [![Service catalog with MySQL running on port 3306](./docs/images/previews/service-catalog.png)](./xboard-web/src/assets/desktop/service-catalog.png) | [![MySQL database tree and the biz_order table with columns and rows](./docs/images/previews/mysql-orders.png)](./xboard-web/src/assets/desktop/mysql-orders.png) |
| **Set up a development environment.** Choose services and versions such as Nginx, MySQL, and Redis by category. Once a service is running, inspect its port and open its configuration or logs from the card. | **Inspect order data.** Expand MySQL in the left sidebar and open the `biz_order` table. Filter records by order status, then sort or export the results by amount. |

| API testing | Remote terminal |
| :--- | :--- |
| [![API workspace with request parameters on the left and the response on the right](./docs/images/previews/http-client.png)](./xboard-web/src/assets/desktop/http-client.png) | [![Ubuntu system load, disk, and memory usage in an SSH terminal](./docs/images/previews/ssh-session.png)](./xboard-web/src/assets/desktop/ssh-session.png) |
| **Reproduce an API issue.** Paste a cURL command or enter a request URL, adjust parameters, headers, and the request body on the left, then inspect the response on the right. | **Check server status.** Sign in to Ubuntu over SSH to review system load, disk, and memory usage. Switch to the file view for the same host when you need to inspect configuration. |

| Xboard AI assistant | Toolbox |
| :--- | :--- |
| [![AI assistant offering entry points to write SQL, optimize queries, and troubleshoot errors after a connection is selected](./docs/images/previews/ai-workspace.png)](./xboard-web/src/assets/desktop/ai-workspace.png) | [![AI tool categories, search box, and favorites in the toolbox](./docs/images/previews/tool-catalog.png)](./xboard-web/src/assets/desktop/tool-catalog.png) |
| **Ask questions about the current database.** Select a connection, use `@` to add relevant tables, and ask the assistant to write SQL, analyze an execution plan, or troubleshoot an error. | **Find the tools you use.** Browse AI tools by category such as writing, images, and programming, or search by name or purpose and add frequently used items to favorites. |

## Capabilities

| Workspace | Common tasks |
| --- | --- |
| Databases | Browse schemas, search table comments, write SQL with autocomplete, edit rows, and export results as CSV, Excel, or JSON. |
| Redis | Switch logical databases, inspect values, edit keys, and manage expiration times. |
| Servers | Open SSH terminals, transfer files with SFTP, forward ports, and manage Docker workloads. |
| Deployment | Publish websites and Java applications, inspect build logs, and trigger releases from Gitee, GitHub, or GitLab. |
| Monitoring | Check website availability, manage TLS certificates, and send alerts through Feishu or webhooks. |
| API testing | Import cURL commands, edit headers and request bodies, inspect responses, and capture HTTP traffic for debugging. |
| Local services | Install and manage supported versions of tools such as Nginx, MySQL, PostgreSQL, Redis, and Node.js. Package availability varies by platform. |
| Toolbox | Keep notes, draw diagrams, format data, and run network diagnostics. |

The database workspace supports MySQL, MariaDB, SQLite, PostgreSQL, SQL Server, Oracle, and MongoDB. Editing, cancellation, and export capabilities vary by engine. Connecting to an existing database and installing a local database server are separate features.

## Try it with SQLite

You can explore the query editor without setting up a database server or a cloud account.

1. From Home, create a SQLite connection and select a local SQLite database file.
2. Open the connection, create a query tab, and run the following statement with **F5**.

```sql
SELECT sqlite_version() AS engine_version,
       NULL AS missing_value,
       '' AS empty_string,
       'NULL' AS literal_text;
```

The result shows how the grid distinguishes a missing value from an empty string and the literal text `NULL`. The query leaves the database unchanged.

| Shortcut | Database action |
| --- | --- |
| `F5` | Run the active query |
| `Ctrl+T` | Open a query tab |
| `Ctrl+Shift+F` | Format SQL |
| `Ctrl+S` | Save row or schema edits |
| `Ctrl+Alt+N` | Create a table |
| `Shift+F4` | Create a database |

## Build from source

### Desktop app

Install Node.js 18 or later with npm, [Rust via rustup](https://rustup.rs/), and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. Windows builds require the MSVC C++ build tools and WebView2. On macOS, install the Xcode command line tools.

Run these commands from the repository root.

```sh
npm ci
npm run tauri dev
```

Tauri starts Vite on `http://localhost:1420` and opens the desktop window. Use the desktop window to test native commands. Running `npm run dev` alone starts only the frontend.

| Command | Purpose |
| --- | --- |
| `npm run tauri dev` | Run the desktop app against the local API at `http://localhost:5174`. |
| `npm run tauri pro` | Test email registration with a self-hosted production server, defaulting to `http://127.0.0.1:8080`. |
| `npm run typecheck` | Check Vue components and TypeScript. |
| `npm run build` | Build the desktop frontend into `dist/`. |
| `node build.mjs --dry-run` | Preview the packaging commands without changing files or compiling. |

Set `XB_API_BASE` to override the default API endpoint. The desktop launcher accepts this variable in both development modes.

### Website and admin console

The [web project](xboard-web/) has its own dependencies and serves the public site, account APIs, release downloads, and admin console. Start it in a second terminal if you need these features locally.

```sh
cd xboard-web
npm ci
```

Run [db/xboard.sql](db/xboard.sql) in MySQL 8 to create the default `xboard` database and tables. Copy [.env.example](xboard-web/.env.example) to `xboard-web/.env`. Configure `XB_DB_HOST`, `XB_DB_PORT`, `XB_DB_NAME`, `XB_DB_USER`, and `XB_DB_PASS`. Set `XB_ADMIN_INIT_PASS` before the first API request. The service needs permission to create and alter tables during initialization.

```sh
npm run dev
```

Open [the local website](http://localhost:5174) or [the admin console](http://localhost:5174/admin). Change the initial admin password after signing in. Keep database credentials and `XB_IMG_KEY` on the server. See the [web deployment guide](xboard-web/README.md) for production configuration.

### Repository layout

| Path | Responsibility |
| --- | --- |
| [src/views](src/views/) | Vue 3 workspaces for databases, servers, testing, and local services |
| [src/components](src/components/) | Naive UI components, editors, terminals, and connection forms |
| [src/stores](src/stores/) | Pinia stores for sessions, accounts, and settings |
| [src/api](src/api/) | TypeScript bindings for native commands |
| [src-tauri/src](src-tauri/src/) | Rust implementations of database drivers, remote sessions, and system operations |
| [src-tauri/permissions](src-tauri/permissions/) | Tauri command permissions for the desktop window |
| [xboard-web](xboard-web/) | Public website, admin console, and Node.js API |
| [scripts](scripts/) | Development launcher, regression checks, version management, and release signing |

When adding a desktop command, register it in [lib.rs](src-tauri/src/lib.rs) and review the [command allowlist](src-tauri/permissions/allow-app-commands.toml). A successful Rust build alone does not grant the window permission to invoke a command.

## Data and privacy

### AI assistance

Configure a model provider in Settings to draft SQL, explain Redis commands, or investigate terminal output. Review generated commands before running them. Query results may be sent to the configured provider.

Xboard asks for confirmation by default. You can separately allow natural-language queries, corrected read-only retries, assistant-initiated queries, SQL card execution, and common Redis reads. These settings apply to **all connections on the device**. Use read-only database accounts where possible. Writes, schema changes, batches, SSH commands, HTTP requests, and unrecognized statements still require confirmation.

### Connection sync and migration

**Back up the server database and each device before migrating.** Keep each device's `app.db` and `vault.key` together in protected storage. Older backups may contain plaintext credentials.

1. Upgrade `xboard-web` first, then upgrade every desktop client. The server creates `xb_sync_state` and rejects legacy connection sync requests with HTTP 426. Do not point an older server at a migrated database.
2. On the first device, open **Account Center → Data Mode → Cloud Data**. Set a separate sync passphrase of at least 12 characters and sync your connections. Enter the same passphrase on the other devices.
3. Store the passphrase securely. An account password reset cannot recover it. Each device protects its derived key with a local key. Without a passphrase, the client does not upload local connections.
4. Verify the first successful sync. This replaces the account's legacy plaintext credentials in `xb_connections` with client-encrypted profiles. The server still stores connection names, types, hosts, ports, and usernames as metadata. Cloud notes, old backups, and database logs are outside this migration.

Sync compares the local, remote, and last synchronized versions of each connection. Changes to different connections merge automatically. Deletions use encrypted markers. If both sides changed the same connection, the entire sync stops. Preserve both copies, reconcile the conflicting profile, and retry. If another device committed first, sync again.

## Database operations and recovery

| Operation | Behavior and limits |
| --- | --- |
| Preview results | The grid renders visible rows and retains up to 10,000 preview rows in memory. Use a file export for a complete table. Most non-null cell values travel as strings. |
| Save edits | Row edits require a complete primary key. Transactional grid saves require InnoDB on MySQL and MariaDB. Multiple MongoDB edits require a deployment that supports transactions. Manage transactions explicitly in SQL scripts. |
| Stop a query | SQLite, MySQL, MariaDB, PostgreSQL, and Oracle use driver interrupts or database cancellation. SQL Server and MongoDB can stop waiting locally while the server continues. Check the server before retrying a write. |
| Export a table | SQLite preserves the original definition, indexes, and triggers. MySQL uses `SHOW CREATE TABLE`. PostgreSQL and SQL Server use system catalogs. SQL Server index generation uses `STRING_AGG`. Oracle requires access to `DBMS_METADATA`. MongoDB exports use mongosh and EJSON. |

**Stopping a query does not undo committed writes.** If the commit outcome is unclear, refresh the data before retrying. Use native backup tools and rehearse recovery for complex types, partitions, cross-table dependencies, sequences, and grants.

**Backup and rebuild clears table data.** For ordinary SQLite tables, Xboard locks writes, checks foreign keys, tests the schema, writes a new backup, and rebuilds inside a transaction. MySQL and MariaDB use `TRUNCATE` after backup and schema verification. Pause external writers first. Other engines do not offer this operation.

## Run the checks

Install npm dependencies in both projects first. The P1 checks also use Python 3 with SQLite, Bash, and temporary Ed25519 keys. On Windows, the script locates Bash through Git for Windows.

```sh
npm run typecheck
cargo test --locked --lib --manifest-path src-tauri/Cargo.toml
node scripts/p0-regression.mjs
node scripts/p1-regression.mjs
npm --prefix xboard-web run build
```

## Package and release

Run [build.mjs](build.mjs) on the target operating system. Press Enter at the version prompt to keep the current version, or supply a three-part version explicitly.

```sh
node build.mjs
node build.mjs 2.4.0 --dry-run
node build.mjs 2.4.0
```

The example uses `2.4.0` as a prospective release. A real build synchronizes the version across the npm and Cargo manifests, both lockfiles, Tauri configuration, and the README files (English and Chinese). If compilation fails afterward, the updated versions remain in place for a retry.

| Platform | Artifact directory |
| --- | --- |
| Windows NSIS installer | `src-tauri/target/release/bundle/nsis/` |
| macOS app and DMG | `src-tauri/target/<target-triple>/release/bundle/` |
| Signed macOS release and `SHA256SUMS.txt` | `src-tauri/target/mac-release/v<version>/` |

### macOS signing and notarization

Use `--arch arm64` or `--arch x64` for one architecture. To build separate Apple Silicon and Intel packages, install both Rust targets.

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
node build.mjs 2.4.0 --arch all
```

For distribution, install a Developer ID Application certificate and its private key in Keychain. Set `APPLE_SIGNING_IDENTITY` to the full identity and `APPLE_TEAM_ID` to your team ID. A certificate signing request alone cannot sign an app.

```sh
security find-identity -v -p codesigning
xcrun notarytool store-credentials "xboard-notary"
npm run release:mac -- --dry-run
node build.mjs 2.4.0 --arch all --notarize
```

Set `NOTARY_PROFILE` if you use a different Keychain profile. The release script signs the packages, submits them for notarization, staples the tickets, and checks Gatekeeper acceptance.

### Signed desktop updates

1. Generate an Ed25519 PEM key pair in an offline signing environment. Keep the private key outside the repository, client, and web server.
2. Run `node scripts/sign-update.mjs private.pem --public-key` and set the printed `XB_UPDATE_PUBLIC_KEY` in the desktop build environment **before compiling**.
3. Sign each final artifact with `node scripts/sign-update.mjs private.pem 2.4.0 setup.exe`. Substitute the exact release version and file. If the published filename differs, append it as the final argument.
4. Merge the resulting `XB_UPDATE_SIGNATURES` JSON into the web server's environment variable of the same name. Preserve signatures for other releases and platforms, then restart the service.

The server selects signed releases by platform and channel. The client verifies the Ed25519 signature and SHA-256 digest. Automatic installation requires both a signature and the embedded public key.

### Deployment health checks

Each deployment job can specify an HTTP(S) health endpoint and a rollback script. The remote host needs Bash, curl, and access to the endpoint. Keep a recoverable release and resync existing webhook jobs after configuration changes.

After a successful deployment script, Xboard makes up to five health checks. An HTTP 2xx response indicates success. If deployment or verification fails, Xboard runs the configured rollback script and checks recovery. The release remains marked as failed. Without a rollback script, recovery is manual. Inspect the remote state after interrupted uploads, lost connections, or terminated processes.

## Release notes

See the [changelog](https://xboard.com.cn/changelog) for recent releases and [previous downloads](https://xboard.com.cn/releases) for older installers.

<details>
<summary>Version 2.0.0 · November 30, 2026</summary>

- Moved automated releases and deployment logs into project settings. A remote webhook service can handle Gitee, GitHub, and GitLab events while the desktop app is closed.
- Added remote file selection, upload progress, JDK detection, OpenJDK installation, and searchable project logs.
- Added cloud notes with diagrams, spreadsheets, and whiteboards, plus Cloudflare Tunnel traffic statistics and scheduled website checks.
- Expanded the admin console with device and activity records, membership quotas, and Feishu notifications.
- Fixed stale history after sign-out, SQL identifier escaping in grid edits, and production styling issues under Tauri's content security policy.

</details>

## Partners and links

| Image | Project | Services and resources |
| :---: | --- | --- |
| [![Mars AI shop](./docs/images/sponsors/mars-ai-preview.jpg)](https://wzyp.cn/shop/mars666) | [Mars AI shop](https://wzyp.cn/shop/mars666) | Purchase channels for Codex, GPT, and Cursor |
| [![Mars Knowledge Planet](./docs/images/sponsors/planet-preview.jpg)](https://planet.mars-coder.cn/) | [Mars Knowledge Planet](https://planet.mars-coder.cn/) | Member technical sharing and AI resources |
| [![Taotao Shop](./docs/images/sponsors/taotao-preview.jpg)](https://taotaoshop.cn/) | [Taotao Shop](https://taotaoshop.cn/) | AI services and digital goods |
| [![PGHub Forum](./docs/images/sponsors/pghub-preview.jpg)](https://pghub.cc) | [PGHub Forum](https://pghub.cc) | Developer community |
| [![xtunnel](./docs/images/sponsors/xtunnel-preview.jpg)](https://xtunnel.pghub.site/) | [xtunnel](https://xtunnel.pghub.site/) | Intranet penetration and local service access |
| [![Goofish Butler](./docs/images/sponsors/goofish-preview.jpg)](https://goofish.plus/) | [Goofish Butler](https://goofish.plus/) | Automatic delivery and AI replies for Goofish shops |
| [![Starimg](./docs/images/sponsors/starimg-preview.jpg)](https://www.starimg.vip/) | [Starimg](https://www.starimg.vip/) | Batch image upload, external links, and CDN acceleration |
| [![MarsAdmin](./docs/images/sponsors/marsadmin-preview.jpg)](https://marsadmin.cn/) | [MarsAdmin](https://marsadmin.cn/) | Enterprise admin framework · [Documentation](https://marsadmin.cn/docs) |
| [![Spider Tools](./docs/images/spider-tools.svg)](https://spidertools.cn/#/curl2Request) | [Spider Tools](https://spidertools.cn/#/curl2Request) | cURL request conversion and data collection tools |

## License

Xboard is licensed under the **MIT + NO CLAUDE License (MITNC-1.0)**.

- SPDX identifier: `LicenseRef-MITNC-1.0`
- Full license text: [LICENSE](LICENSE)
- Copyright: © 2026 Xboard

The license grants MIT-style rights to use, copy, modify, merge, publish, distribute, sublicense, and sell the Work to everyone except **Excluded Parties** (Anthropic, PBC and its affiliates). Section 2 defines Excluded Parties, reserves all rights against them, and includes an express opt-out from text and data mining. Any license or sublicense granted to an Excluded Party is void. The Work is provided "AS IS" without warranties of any kind.

MITNC-1.0 is not the standard MIT License; the full text in [LICENSE](LICENSE) governs.
