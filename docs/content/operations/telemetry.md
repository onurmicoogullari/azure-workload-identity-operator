---
title: Monitoring
description: Scrape metrics, read logs, enable tracing, and decide what to alert on.
---

# Monitoring

The operator writes JSON logs, exposes Prometheus metrics, and can export
OpenTelemetry traces. None of these is required for it to work, and a broken
telemetry backend never affects reconciliation or admission.

## What to alert on

The custom resources' `Ready` conditions are the most useful health signal.
They reflect the whole chain, including Azure.

| Alert | Why it matters | How to detect |
| --- | --- | --- |
| `OIDCIssuer/default` not ready for more than 15 minutes | Without a working issuer, no new identity becomes ready and key changes are not published | `Ready` condition, for example with kube-state-metrics custom resource state metrics or a scheduled check |
| Any `WorkloadIdentity` not ready for more than 15 minutes | An application cannot get Azure tokens, or drift is not being repaired | Same |
| Operator Deployment has no available replicas | Nothing is reconciled, and the validating webhook rejects changes to the custom resources | `kube_deployment_status_replicas_available` |
| Webhook Deployment has no available replicas | Pods with the workload identity label cannot be created | `kube_deployment_status_replicas_available` in `microsoft-azure-workload-identity-webhook-system` |
| Rising reconcile errors | Azure permission, quota, or connectivity problems | `controller_runtime_reconcile_errors_total` |
| Operator client secret close to expiry | The operator stops working when it expires | Entra ID app registration credential expiry, outside the cluster |
| Webhook certificate close to expiry (self-managed only) | Both webhooks fail closed when the certificate expires | Your PKI tooling |

A quick manual check:

```bash
kubectl get oidcissuer,workloadidentity --all-namespaces \
  -o custom-columns='KIND:.kind,NAMESPACE:.metadata.namespace,NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,REASON:.status.conditions[?(@.type=="Ready")].reason'
```

## Metrics

The operator serves standard controller-runtime metrics over HTTPS on port
8443, through the Service `azure-workload-identity-operator-metrics-service`.
Useful series:

| Metric | Meaning |
| --- | --- |
| `controller_runtime_reconcile_total{controller, result}` | Reconciliations per controller (`oidcissuer`, `workloadidentity`, `workloadidentityrecovery`) and result |
| `controller_runtime_reconcile_errors_total{controller}` | Failed reconciliations |
| `controller_runtime_reconcile_time_seconds` | Reconcile duration |
| `workqueue_depth{name}` | Backlog per controller |
| `leader_election_master_status` | `1` on the replica that currently leads |

Labels stay low-cardinality: object names, UIDs, and Azure IDs are never metric
labels. Look them up in logs and traces instead.

### Allow Prometheus to scrape

The endpoint requires a Kubernetes bearer token that is allowed to `get` the
`/metrics` URL. The chart creates the ClusterRole
`azure-workload-identity-operator-metrics-reader` but does not bind it. Bind it
to your Prometheus ServiceAccount:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: azure-workload-identity-operator-metrics-reader
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: azure-workload-identity-operator-metrics-reader
subjects:
  - kind: ServiceAccount
    name: <prometheus-serviceaccount>
    namespace: <prometheus-namespace>
```

The chart does not create a ServiceMonitor. With the Prometheus Operator, add
one like this. The endpoint uses a self-signed certificate generated at
startup, so certificate verification has to be skipped:

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: azure-workload-identity-operator
  namespace: azure-workload-identity-operator-system
spec:
  selector:
    matchLabels:
      app.kubernetes.io/name: azure-workload-identity-operator
      control-plane: controller-manager
  endpoints:
    - port: https
      path: /metrics
      scheme: https
      bearerTokenFile: /var/run/secrets/kubernetes.io/serviceaccount/token
      tlsConfig:
        insecureSkipVerify: true
```

Adjust the authentication fields to what your Prometheus setup allows.

## Logs

Logs are JSON on standard output:

```bash
kubectl logs deployment/azure-workload-identity-operator-controller-manager \
  --namespace azure-workload-identity-operator-system --container manager
```

Only the leader replica reconciles, so most messages come from one Pod; see
[Troubleshooting](./troubleshooting.md#start-here) for how to find it. When
tracing is enabled, log lines inside a traced operation include `trace_id` and
`span_id`. Logs never contain tokens, client secrets, or authorization headers.

## Tracing

Tracing is off by default. When on, the operator exports traces directly over
OTLP to an endpoint you choose. You do not need the OpenTelemetry Operator, a
sidecar, or a bundled Collector.

```yaml
telemetry:
  tracing:
    enabled: true

manager:
  extraEnv:
    - name: OTEL_EXPORTER_OTLP_ENDPOINT
      value: https://otel-gateway.example.net:4318
    - name: OTEL_EXPORTER_OTLP_PROTOCOL
      value: http/protobuf          # or grpc, usually on port 4317
    - name: OTEL_EXPORTER_OTLP_HEADERS
      valueFrom:
        secretKeyRef:
          name: operator-otlp-credentials
          key: headers
```

Configuration uses the standard `OTEL_*` environment variables. Keep
authentication headers in a Secret.

If the collector uses a private CA, mount it and point the exporter at it:

```yaml
manager:
  extraEnv:
    - name: OTEL_EXPORTER_OTLP_CERTIFICATE
      value: /var/run/operator-otlp-ca/ca.crt
  extraVolumes:
    - name: operator-otlp-ca
      secret:
        secretName: operator-otlp-ca
  extraVolumeMounts:
    - name: operator-otlp-ca
      mountPath: /var/run/operator-otlp-ca
      readOnly: true
```

`extraEnv`, `extraVolumes`, and `extraVolumeMounts` cannot override the
operator's own environment variables, certificate volume, or Azure scope
volume.

### What is traced

Each reconciliation is a root span: `oidcissuer.reconcile`,
`workloadidentity.reconcile`, or `workloadidentityrecovery.reconcile`. Child
spans cover Kubernetes API calls, Azure SDK calls including retries, OIDC
document generation, and admission webhook calls, which continue the API
server's `traceparent`. Custom attributes use the
`azure_workload_identity_operator.*` prefix. Spans never record tokens,
secrets, request bodies, federated subjects, or audiences.

### Sampling and failure behavior

The default sampler is `parentbased_always_on`. Set `OTEL_TRACES_SAMPLER` to
`always_on`, `always_off`, `traceidratio`, `parentbased_always_on`,
`parentbased_always_off`, or `parentbased_traceidratio`. Ratio samplers need
`OTEL_TRACES_SAMPLER_ARG` between 0 and 1.

Spans are buffered in memory: up to 2,048 queued, exported in batches of up to
512 every five seconds. If the queue fills, new spans are dropped rather than
slowing the operator. Export errors are logged at most once a minute. An
invalid tracing configuration logs one error at startup and leaves tracing off.

With a default-deny network policy, allow egress to DNS and the OTLP endpoint.
