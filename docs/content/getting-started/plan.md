---
title: Plan your installation
description: Make the decisions that are hard to change later, and collect the prerequisites before you install.
---

# Plan your installation

A few choices are fixed once the operator is installed, so make them first.
This page lists those decisions, then the prerequisites. Fill in the worksheet
at the end and keep it with your cluster's configuration.

## Decisions that are hard to change later

### Azure subscription, resource group, and location

Each installation manages exactly one Azure subscription, one resource group,
and one location. All issuer storage and all managed identities for the cluster
go there. The chart records these three values in a ConfigMap that Helm keeps
after uninstall, and the operator refuses to start if the values ever differ.
Changing them later means migrating to a new installation.

Recommendations:

- **Use a dedicated resource group per cluster**, for example
  `rg-workload-identity-prod-weu-01`. Do not put unrelated Storage accounts in
  it: the operator's blob-write role applies to every Storage account in the
  group.
- **Restrict write access to the resource group** to the operator and a small
  set of break-glass administrators. It is the root of trust for every workload
  identity in the cluster: anyone who can change the issuer documents or add a
  federated credential there can act as any application. Check for inherited
  **Owner** or **Contributor** assignments from the subscription.
- **Create the resource group yourself** before installing. The operator can
  create it, but then its Service Principal needs `Contributor` on the whole
  subscription. See [Prepare Azure](./prepare-azure.md).
- **Pick the location where you keep related resources**, usually the
  cluster's region. The Storage account and all managed identities are created
  there, and the location is part of the fixed scope.

### Storage account name for the issuer

The issuer URL is
`https://<storage-account>.blob.core.windows.net/<container>`. It ends up in
every federated credential the operator creates. The Storage account name must
be globally unique across Azure, 3 to 24 characters, lowercase letters and
digits only. The `OIDCIssuer`'s Azure settings cannot be changed after
creation, so choose a name you can keep for the life of the cluster, for
example `oidcprodweu01`.

Use a name that does not exist yet. If a Storage account with that name
already exists in the resource group, the operator adopts it and reconfigures
it: shared-key access is turned off, which breaks any client using account
keys, and the container becomes publicly readable.

### Managed identity naming convention

Each `WorkloadIdentity` names its Azure managed identity explicitly with
`spec.azure.userAssignedIdentityName`. The operator uses that name as is, without
adding the namespace. Names must be unique within the installation, ignoring
case. Agree on a convention before teams start creating identities, for
example `<cluster>-<namespace>-<app>`. The name cannot be changed later.

### Webhook certificate provider

The chart runs two admission webhooks that need TLS certificates: the
operator's validating webhook and the bundled Azure Workload Identity mutating
webhook. One setting chooses who issues both:

| Provider | Choose it when |
| --- | --- |
| `certManager` (default) | cert-manager is already installed. Works everywhere. |
| `openShiftServiceCA` | You run OpenShift and want to use its built-in service CA. No extra software needed. |
| `selfManaged` | Your organization issues certificates through its own PKI. You deliver and rotate the Secrets. |

On OpenShift without cert-manager, choose `openShiftServiceCA`. The chart
does not detect this automatically. See
[Webhook certificates](../guides/webhook-certificates.md) for the details of
each option.

### How the operator's Azure credentials reach the cluster

The operator authenticates to Azure as a Service Principal. Its client ID,
tenant ID, and client secret live in a Kubernetes Secret that **you** create;
the chart only references it. Decide how that Secret is delivered:

- **Production:** an external secrets controller (such as External Secrets
  Operator syncing from Azure Key Vault) creates and rotates it.
- **First try or lab:** create it once with `kubectl`, as shown in
  [Install the operator](./installation.md).

Never put the client secret in Helm values or Git.

### Deletion policy

`OIDCIssuer` and `WorkloadIdentity` both default to `deletionPolicy: Retain`:
deleting the Kubernetes object leaves the Azure resources in place. This
protects against accidental deletion and GitOps pruning. Use
`deletionPolicy: Delete` only for environments where you want Kubernetes
deletion to clean up Azure too, such as short-lived test clusters. See
[Ownership and lifecycle](../concepts/ownership-and-lifecycle.md).

## Prerequisites

### Cluster

- OpenShift 4.22 (the tested production target) or another Kubernetes
  distribution as a preview. See [Compatibility](../operations/compatibility.md).
- Cluster-admin access. The chart installs CRDs, cluster roles, admission
  webhooks, and a fixed namespace named
  `microsoft-azure-workload-identity-webhook-system`.
- Only one installation per cluster. The chart uses fixed, cluster-wide names.
- cert-manager installed and Ready, if you chose `certManager`.
- Egress from the operator Pods to `login.microsoftonline.com`,
  `management.azure.com`, and `<storage-account>.blob.core.windows.net`.
- Egress from application Pods to `login.microsoftonline.com` and to the Azure
  services they call.

:::warning OpenShift: plan a control-plane rollout
On OpenShift, when you create the `OIDCIssuer` with
`spec.openShift.updateServiceAccountIssuer: true` (the recommended setting),
the operator changes the cluster's service-account issuer. OpenShift then rolls
out new Kubernetes API server
Pods, which takes several minutes and briefly interrupts API requests and `oc`
sessions. Nodes and application Pods do not restart, and OpenShift keeps
trusting tokens from the previous issuer for 24 hours. Schedule the step in a
maintenance window on shared clusters.
:::

### Tools on your workstation

- `kubectl` or `oc`
- Helm 3.8 or later (OCI chart support)
- Azure CLI (`az`), signed in to the target tenant
- `curl`, to check the published issuer documents
- `jq`, to decode tokens when verifying

### Azure

- A subscription and permission to create a resource group in it.
- Permission to create an app registration and Service Principal in Microsoft
  Entra ID, or someone who can create one for you.
- Permission to create role assignments on the resource group (**Owner** or
  **User Access Administrator**, or **Role Based Access Control
  Administrator**). Only you need this. The operator never does.
- **Azure Policy must allow a public issuer.** The operator creates the
  issuer's Storage account with anonymous blob read access, and Microsoft
  Entra ID fetches the documents anonymously over the internet, so the account
  also needs public network access. Many organizations deny both through Azure
  Policy, for example with the built-in policy *Storage account public access
  should be disallowed*. Check with whoever owns policy in your tenant, and
  arrange an exemption scoped to the operator's resource group before you
  install. A denying policy shows up later as `PublishFailed` with
  `RequestDisallowedByPolicy`.

## Worksheet

| Item | Example | Your value |
| --- | --- | --- |
| Azure tenant ID | `00000000-0000-0000-0000-000000000000` | |
| Subscription ID | `11111111-1111-1111-1111-111111111111` | |
| Resource group | `rg-workload-identity-prod-weu-01` | |
| Location | `westeurope` | |
| Issuer Storage account | `oidcprodweu01` | |
| Issuer blob container | `oidc` | |
| Webhook certificate provider | `openShiftServiceCA` | |
| Operator credentials Secret | `azure-workload-identity-operator-azure-credentials` | |
| Chart version | see [releases](https://github.com/onurmicoogullari/azure-workload-identity-operator/releases) | |
| Managed identity naming convention | `<cluster>-<namespace>-<app>` | |

## Next step

[Prepare Azure](./prepare-azure.md) for the operator.
