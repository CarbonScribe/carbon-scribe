# Security

## Bypass tokens

Two environment variables grant request-level bypasses of normal access
controls. Both are bearer credentials: anyone holding a valid token can
use the associated bypass until the token is rotated out.

| Variable | Header | Scope | Effect |
| --- | --- | --- | --- |
| `ADMIN_SECURITY_OVERRIDE_TOKEN` | `x-admin-override` | Per-request, IP whitelist only | `IpWhitelistGuard` skips the company IP allowlist for that request. Authentication and authorization still apply. |
| `TENANT_SYSTEM_BYPASS_TOKEN` | `x-tenant-bypass-token` | Per-request, tenant isolation | `TenantService` resolves a `system_admin` tenant with `bypassIsolation: true` (`companyId: '*'`), skipping tenant scoping for that request. |

### Rules

- **Constant-time comparison.** Tokens are compared with
  `crypto.timingSafeEqual` over SHA-256 digests (see
  `utils/secure-token.util.ts`). Never compare these values with `===`.
- **Minimum length.** Every configured token must be at least 32 bytes.
  `StartupValidator` refuses to boot otherwise.
- **Rotation list.** Each variable accepts a comma-separated list of
  tokens (current + next). All listed tokens are valid simultaneously,
  which allows rotation without downtime.
- **Audit.** Every bypass use is recorded as a security event
  (`ip.admin-override.used` / `tenant.bypass.used`) with the token list
  index (`tokenId`, never the secret), route, method, and caller IP.
- **Client IP.** Caller IPs come from Express `request.ip`, resolved
  through the `trust proxy` app setting (`TRUST_PROXY` env var). Do not
  read `x-forwarded-for` directly — it is client-spoofable unless the
  proxy chain is configured.

### Inventory

| Token | Purpose | Who may hold it | Blast radius |
| --- | --- | --- | --- |
| `ADMIN_SECURITY_OVERRIDE_TOKEN` | Emergency access when a legitimate client IP changes or the IP whitelist blocks an operator | Platform/security operators only | Bypasses IP allowlist for requests presenting it; does not bypass authn/authz. |
| `TENANT_SYSTEM_BYPASS_TOKEN` | Internal jobs, migrations, and support tooling that must operate across tenants | Backend operators / automation only | Full tenant-isolation bypass (`companyId: '*'`) for requests presenting it. Treat as highly sensitive. |

### Rotation steps

1. Generate a new token of at least 32 bytes of entropy, e.g.
   `openssl rand -hex 32`.
2. Append it to the variable as a comma-separated list
   (`OLD_TOKEN,NEW_TOKEN`) and redeploy/restart. Both tokens are now
   valid.
3. Update all callers to send the new token.
4. Remove the old token from the list and redeploy.

Because both tokens are accepted during the overlap window, there is no
cutover downtime. Audit logs (`tokenId` index) show which generation of
the token was used, so stale callers are visible before removal.
