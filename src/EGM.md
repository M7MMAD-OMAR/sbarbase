# src

## Overview

src groups the four runtime components of a sbarbase installation: the management control plane, the tenant data plane gateway, the network listeners of a console process and the scheduled jobs engine.

[src/control](./control/EGM.md) is the management control plane. [application.ts](./control/application.ts) composes one request handler that serves the management identity realm, the /management/v1 routes, the Supabase compatible /v1 API authenticated by access tokens, the /mcp endpoint, storage credential issuance and the Studio session routes; the browser facing Studio proxy is [studio.ts](./control/studio.ts) studioProxy, wired by lab/upstream-app.ts and fronted by deploy/console-tls-proxy.ts. [catalog.ts](./control/catalog.ts) is the SQLite catalog of the whole plane: organizations, memberships, projects, environments, provisioning, lifecycle, invitations, notifications, service settings, audit events and management security. [src/gateway](./gateway/EGM.md) is the tenant data plane: [handler.ts](./gateway/handler.ts) admits and proxies each environment's application traffic under `/<environment>/(auth|rest|storage|realtime|functions)/v1`, admission is in-process only, each environment has a guaranteed share of 8 of 64 in-flight calls and may borrow up to 24, and the managed gateway resolves routing, keys and placement from the catalog on every request.

[src/http](./http/EGM.md) is the network edge of a console process: [local-server.ts](./http/local-server.ts) provides the loopback HTTP listener (a Bun TCP front with SO_REUSEPORT feeding an inner node:http server), GET /health, the PostgreSQL database listeners (a direct startup proxy, a TLS-only external listener with attempt budgets and per environment lockouts, and private CA and server certificate renewal through the system openssl), and the console side of the in-place handover. [src/scheduler](./scheduler/EGM.md) is the scheduled jobs engine, the server side of pg_cron and pg_net: each environment's cron and interval jobs run on that environment's database alone through the scheduler's own PostgreSQL wire protocol client, and [egress](./scheduler/EGM.md) performs queued `net.http_*` requests on the server itself under an address policy.

## Subdirectories & Boundaries

- [control](./control/EGM.md): The management control plane: one request handler serving the management realm, /management/v1, the Supabase compatible /v1 API, /mcp, storage credentials and Studio, over the SQLite catalog.
- [gateway](./gateway/EGM.md): The tenant data plane: admits and proxies each environment's application traffic under its route, with in-process admission, fair shares, catalog resolved routing, keys and placement, and On demand waking.
- [http](./http/EGM.md): The network edge of a console process: the loopback HTTP listener and health endpoint, the PostgreSQL database listeners with TLS and admission guards, and the in-place handover machinery.
- [scheduler](./scheduler/EGM.md): The scheduled jobs engine, the server side of pg_cron and pg_net: each environment's cron, interval and outgoing HTTP jobs run on that environment's database alone.
