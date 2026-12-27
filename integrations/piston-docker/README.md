# Self-Hosted Piston Sandbox (Optional)

Standalone Docker Compose bundle that runs **Piston** behind **Caddy** with automatic HTTPS TLS and bearer-token authentication. Render's Python runtime does not touch this directory.

> **Why self-host?** The public EMKC Piston API (`emkc.org/api/v2/piston/execute`) became **whitelist-only on February 15, 2026** and does not grant keys to general side projects or coursework apps.

## Option 1: Free Managed Piston-Compatible API (Fastest, No Server)

If you don't want to manage a VM yet, use a managed Piston v2-compatible provider (for example [OnlineCompiler.io](https://onlinecompiler.io/) free tier — up to 100,000 runs/month, no credit card):

Set these in Render → **Environment**:

```dotenv
SANDBOX_PROVIDER=piston
PISTON_EXECUTE_URL=https://api.onlinecompiler.io/api/v2/piston/execute
PISTON_API_KEY=<your-api-key>
PISTON_AUTH_SCHEME=bearer
```

`backend/routes/practice.py` defaults to `"version": "*"`, so it automatically works with the provider's latest installed Python, Node, GCC (C/C++), and Java runtimes. Use `PISTON_AUTH_SCHEME=bearer` if your provider expects `Authorization: Bearer <key>`.

## Option 2: Self-Host on Oracle Cloud Always Free ARM VM (Unlimited, MIT Piston)

1. Provision an Ubuntu 22.04/24.04 ARM VM (`VM.Standard.A1.Flex`, up to 4 OCPUs / 24 GB RAM free), point a DNS A record (`SANDBOX_DOMAIN`) to it, and open ports `80` and `443` in your firewall and OCI Security List.
2. Copy this folder to the VM, create `.env` from `.env.example`, and generate a random key:
   ```bash
   cp .env.example .env
   openssl rand -hex 32
   # Paste into PISTON_API_KEY in .env and set SANDBOX_DOMAIN
   docker compose up -d
   bash install-runtimes.sh
   ```
3. Verify auth fails closed (must return `401`) and runtimes respond when authorized:
   ```bash
   curl -i "https://$SANDBOX_DOMAIN/api/v2/runtimes"
   curl -H "Authorization: Bearer $PISTON_API_KEY" "https://$SANDBOX_DOMAIN/api/v2/runtimes"
   ```
4. Set these in Render → **Environment**:
   ```dotenv
   SANDBOX_PROVIDER=piston
   PISTON_EXECUTE_URL=https://<your-sandbox-domain>/api/v2/execute
   PISTON_API_KEY=<same-random-secret>
   PISTON_AUTH_SCHEME=bearer
   ```

## Security Notes

- Piston runs with `privileged: true` so its internal `isolate` sandbox can apply cgroups/namespaces; it is **not** bound to any host port and is only reachable from Caddy on the private `sandbox_net` Docker network.
- `PISTON_DISABLE_NETWORKING=true` blocks outbound network access from submitted code.
- Caddy only forwards `POST /api/v2/execute` and `GET /api/v2/runtimes` after checking `Authorization: Bearer <PISTON_API_KEY>`; package-install endpoints (`/api/v2/packages`) return `404` externally.
- Optional version pins (`PISTON_PYTHON_VERSION`, `PISTON_JS_VERSION`, `PISTON_CPP_VERSION`, `PISTON_C_VERSION`, `PISTON_JAVA_VERSION`) default to `*`.
