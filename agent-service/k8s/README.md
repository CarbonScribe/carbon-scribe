# Deploying agent-service to Kubernetes

Kustomize manifests for running agent-service in a cluster: a base, an optional autoscaling component, and overlays for staging and production.

```
k8s/
├── base/
│   ├── kustomization.yaml
│   ├── configmap.yaml          # non-secret config (defaults match src/config/env.ts)
│   ├── deployment.yaml         # probes, resources, security context, shutdown timing
│   ├── service.yaml            # ClusterIP on port 4500
│   ├── pdb.yaml                # PodDisruptionBudget (minAvailable: 1)
│   └── secret.example.yaml     # TEMPLATE ONLY; not applied by any kustomization
├── components/
│   └── hpa/                    # optional HorizontalPodAutoscaler (2-6 replicas)
└── overlays/
    ├── staging/                # namespace carbonscribe-staging, 1 replica, debug logs
    └── production/             # namespace carbonscribe-production, HPA, zone/node spread
```

## Prerequisites

- Kubernetes 1.27 or later (CI validates against the 1.30 schemas).
- `kubectl` 1.27 or later (its built-in Kustomize supports components), or a standalone `kustomize` v5.
- metrics-server in the cluster, if you use the HPA (production overlay).
- A Postgres database for the audit log and approval outbox. The service applies its own migrations at startup.
- The image pushed to a registry the cluster can pull from.

## 1. Build and push the image

```bash
cd agent-service
docker build -t <registry>/agent-service:<git-sha> .
docker push <registry>/agent-service:<git-sha>
```

The image runs as UID/GID 10001. The Deployment pins the same IDs so `runAsNonRoot` can be verified.

## 2. Point the overlay at the image

The overlays use the placeholder `registry.example.com/carbonscribe/agent-service`. Set the real image before applying (CI would normally do this):

```bash
cd agent-service/k8s/overlays/production
kustomize edit set image carbon-scribe-agent-service=<registry>/agent-service:<git-sha>
```

Use an immutable tag (git SHA or release version) in production.

## 3. Create the namespace and the Secret

Secrets are never part of the manifests. Create `agent-service-secrets` in the target namespace with every key listed in [`base/secret.example.yaml`](base/secret.example.yaml):

```bash
kubectl create namespace carbonscribe-production

kubectl -n carbonscribe-production create secret generic agent-service-secrets \
  --from-literal=ANTHROPIC_API_KEY=... \
  --from-literal=AGENT_AUDIT_DATABASE_URL=postgres://user:pass@host:5432/agent_service \
  --from-literal=CORPORATE_PLATFORM_JWT_SECRET=... \
  --from-literal=PROJECT_PORTAL_JWT_SECRET=... \
  --from-literal=AGENT_SERVICE_JWT_SECRET=... \
  --from-literal=PROJECT_PORTAL_OUTBOUND_JWT_SECRET=...
```

If you use External Secrets, Sealed Secrets or SOPS, produce a Secret with the same name and keys. Every key is required: a missing key keeps the pod in `CreateContainerConfigError` rather than letting it start with an empty credential.

## 4. Review the configuration

Check [`base/configmap.yaml`](base/configmap.yaml) and the overlay's patches. In particular:

- `CORPORATE_PLATFORM_BASE_URL` and `PROJECT_PORTAL_BASE_URL` assume in-cluster Services named `corporate-platform-backend` (port 3000) and `project-portal-backend` (port 8080) in the same namespace. Change them to match your cluster.
- `APPROVAL_REVIEWER_SERVICES` is empty by default, which denies all approval-queue access.

## 5. Preview and apply

```bash
# Render and review
kubectl kustomize agent-service/k8s/overlays/production

# Apply
kubectl apply -k agent-service/k8s/overlays/production

# Watch the rollout
kubectl -n carbonscribe-production rollout status deployment/agent-service
kubectl -n carbonscribe-production get pods -l app.kubernetes.io/name=agent-service
```

Use `overlays/staging` and namespace `carbonscribe-staging` for staging.

## 6. Verify

```bash
kubectl -n carbonscribe-production port-forward svc/agent-service 4500:4500
curl http://localhost:4500/health/liveness
curl http://localhost:4500/health/readiness
```

Pods don't restart when the ConfigMap changes. After editing configuration, run `kubectl -n <namespace> rollout restart deployment/agent-service`.

## Design notes

### Probes

| Probe | Path | Timing | Why |
|---|---|---|---|
| startup | `/health/liveness` | every 5s, up to 2 min | Startup runs the audit-log migration before listening. |
| liveness | `/health/liveness` | every 10s, 2s timeout, 3 failures | Process-only check, so an upstream outage never restarts pods. |
| readiness | `/health/readiness` | every 15s, 5s timeout, 3 failures | Checks Anthropic, corporate-platform and project-portal in parallel, each capped at 3s (`DEPENDENCY_CHECK_TIMEOUT_MS` in `src/health/health.service.ts`). The 5s timeout stays above that cap. |

Readiness includes Anthropic, so during an Anthropic outage every pod goes unready and the Service has no endpoints. Callers then get connection errors rather than HTTP responses. This is the existing behavior of `/health/readiness`, not something the manifests add.

### Graceful shutdown

`terminationGracePeriodSeconds: 30` covers the whole shutdown sequence (Kubernetes counts the preStop hook inside the grace period):

1. **preStop `sleep 10`**: the pod keeps serving while its endpoint is removed from kube-proxy and ingress, so no new requests arrive after it stops listening.
2. **SIGTERM, then drain up to `SHUTDOWN_TIMEOUT_MS` (15s)**: `src/shutdown.ts` stops the outbox poller, stops accepting connections and waits for in-flight requests.
3. **5s buffer**: closing the audit DB pool and exiting.

If you raise `SHUTDOWN_TIMEOUT_MS`, raise `terminationGracePeriodSeconds` by the same amount. Agent runs can take up to `AGENT_REQUEST_TIMEOUT_MS` (120s), longer than the 15s drain, so a run still in progress at the end of the drain is cut off. The caller sees a dropped connection and should retry.

### Security

- Pod: `runAsNonRoot`, UID/GID 10001, `seccompProfile: RuntimeDefault`, no service-account token mounted.
- Container: `readOnlyRootFilesystem`, `allowPrivilegeEscalation: false`, all capabilities dropped. `/tmp` is an in-memory `emptyDir` (64Mi).
- Secrets come only from `agent-service-secrets`, via `secretKeyRef`.

### Resources and scaling

- Requests: 100m CPU, 256Mi memory. Limits: 1 CPU, 512Mi memory. `NODE_OPTIONS=--max-old-space-size=384` keeps the heap under the memory limit.
- Production autoscales on CPU (70%) and memory (80%) between 2 and 6 replicas, and scales down one pod at a time after a 5-minute window. Agent runs mostly wait on the LLM, so tune these targets from real usage (see `LOAD_TESTING.md`).
- The rate limit (`AGENT_RATE_LIMIT_PER_MINUTE`) is held in memory per pod, so the cluster-wide limit is that value times the replica count.

## Validation in CI

The `Agent Service CI` workflow (`.github/workflows/agent-service.yml`) runs two jobs for these manifests:

- **k8s-manifests**: `kustomize build` for the base and both overlays, piped to `kubeconform -strict` against the Kubernetes 1.30 schemas, plus a check of `secret.example.yaml`.
- **container-smoke**: runs the production image with the Deployment's hardening (UID 10001, read-only root filesystem, all capabilities dropped, no privilege escalation) against a throwaway Postgres. It checks `/health/liveness`, then that SIGTERM drains and exits 0 within the 30s grace period.

To validate locally:

```bash
for t in base overlays/staging overlays/production; do
  kustomize build agent-service/k8s/$t | kubeconform -strict -summary -kubernetes-version 1.30.0 -
done
```
