---
title: Compatibility
description: Supported platforms, Azure clouds, architectures, dependencies, and what to validate before production.
---

# Compatibility

The operator is built and tested OpenShift-first. "Supported" below means the
full path, from installation to an application receiving an Azure token, is
tested for each release.

## Support matrix

| Area | Status | What is tested |
| --- | --- | --- |
| OpenShift 4.22 | **Supported** (release acceptance target: 4.22.8) | Full path: install, issuer handoff, Azure identity, token exchange, Key Vault access, cleanup |
| Other Kubernetes (Kind, upstream) | Preview | Chart install and upgrade, admission, controller behavior. Not yet tested: issuer publication and token exchange against Azure. |
| Azure Public Cloud | Supported | All Azure tests run against it |
| Azure sovereign clouds (Government, China) | Not supported | The operator's Azure endpoints are fixed to the public cloud |
| Linux `amd64` and `arm64` | Supported | Both images built, scanned, and published in every release |

OpenShift 4.22.8 is the version each release is accepted on, not a declared
minimum. Older OpenShift versions may work but are not tested.

:::warning The webhook's Azure environment setting is not a cloud switch
`azureWorkloadIdentityWebhook.azureEnvironment` only changes the bundled
mutating webhook. The operator still talks to the public cloud's Azure Resource
Manager, Entra ID, and Storage endpoints. Setting it to a sovereign cloud does
not make the operator work there.
:::

## What the cluster needs

- Helm 3.8 or later, or a GitOps tool that can render Helm charts.
- One of: cert-manager, the OpenShift service CA operator, or your own
  certificates, for the [webhook certificates](../guides/webhook-certificates.md).
- The API server must be able to reach admission webhooks inside the cluster.
- Outbound HTTPS from the operator to `login.microsoftonline.com`,
  `management.azure.com`, and `*.blob.core.windows.net`. If you need a proxy,
  set the standard `HTTPS_PROXY` and `NO_PROXY` variables in
  `manager.extraEnv`, and include the Kubernetes API server and the cluster's
  service network in `NO_PROXY`.
- Outbound HTTPS from applications to `login.microsoftonline.com` and the Azure
  services they use.

## Bundled webhook

The chart includes Microsoft's Azure Workload Identity webhook v1.6.0, pinned
by multi-architecture image digest and installed into the fixed namespace
`microsoft-azure-workload-identity-webhook-system`. If your cluster already
runs a compatible copy of that webhook, you can disable the bundled one with
`azureWorkloadIdentityWebhook.enabled: false`. You then own its upgrades,
certificates, and availability.

## Security context

Both workloads run with the OpenShift `restricted-v2` profile and Kubernetes
Pod Security `restricted` settings: non-root, no privilege escalation,
read-only root filesystem, all capabilities dropped, and `RuntimeDefault`
seccomp. They set no fixed UID, so OpenShift can assign one.

Istio and Linkerd sidecar injection are disabled on both by default.
Admission webhooks should not depend on a service mesh being ready.

## Before production

Validate the exact chart version in an environment that matches production:

- security context constraints or Pod Security admission;
- proxy, private CA, DNS, and egress rules;
- registry mirrors, if you mirror `ghcr.io` and `mcr.microsoft.com`;
- the webhook certificate provider you chose;
- your GitOps tool's rendering and pruning behavior; and
- tracing, if you enable it.

Then run [Connect your first workload](../getting-started/quickstart.md) end
to end. After the token check passes, grant the test identity a role on a real
resource and confirm an application call to that service succeeds, because the
quickstart's token check alone does not exercise authorization.
