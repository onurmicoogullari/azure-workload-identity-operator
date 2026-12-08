---
title: Resource model
description: See how the three custom resources map to Kubernetes and Azure objects, and who should be allowed to create each one.
---

import useBaseUrl from '@docusaurus/useBaseUrl';

# Resource model

The operator has three custom resources. Each one has a different job and a
different audience, which is why they are separate APIs with separate RBAC.

| Resource | Scope | How many | Created by | Purpose |
| --- | --- | --- | --- | --- |
| `OIDCIssuer` | Cluster | Exactly one, named `default` | Cluster admins | Publish the cluster's token issuer |
| `WorkloadIdentity` | Namespace | One per application identity | Application teams | Give one ServiceAccount one Azure identity |
| `WorkloadIdentityRecovery` | Cluster | Rarely any | Cluster admins | Reconnect a re-created `WorkloadIdentity` to a retained Azure identity |

All three are in the API group `workloadidentity.azure.micosolutions.se`,
version `v1alpha1`.

<img src={useBaseUrl('/img/diagrams/resource-model.drawio.svg')} alt="The OIDCIssuer publishes the Storage account and, on OpenShift, sets the issuer on Authentication/cluster. Each WorkloadIdentity creates a ServiceAccount and a managed identity with a federated credential that uses the issuer URL. WorkloadIdentityRecovery transfers ownership of a managed identity." />

## OIDCIssuer

The cluster-wide token issuer. There is one per cluster because the cluster
signs all ServiceAccount tokens with one issuer.

It creates or maintains:

- the resource group, if it does not exist;
- a Storage account and a public blob container;
- the OIDC discovery document and the JWKS, built from the signing keys in the
  Secrets you reference; and
- on OpenShift, if enabled, the cluster's service-account issuer setting.

Its `status.issuerURL` is used by every `WorkloadIdentity`. If the issuer is
not ready, no `WorkloadIdentity` becomes ready either.

Only cluster admins should be able to edit it: the operator reads whichever
Secret it references, in any namespace.

See [Manage the OIDC issuer](../guides/oidc-issuer.md) and the
[`OIDCIssuer` reference](../reference/oidcissuer.md).

## WorkloadIdentity

One application identity. It ties three things together:

| Thing | Value |
| --- | --- |
| Azure managed identity name | `spec.azure.userAssignedIdentityName`, used exactly as written |
| Kubernetes ServiceAccount | `spec.serviceAccount.name`, in the object's namespace |
| Trusted token subject | `system:serviceaccount:<namespace>:<serviceaccount>` |
| Trusted audience | `api://AzureADTokenExchange` |
| Trusted issuer | `OIDCIssuer/default` `status.issuerURL` |

The namespace is part of the trusted subject, so a team can only obtain tokens
for an identity through a ServiceAccount in the namespace where the
`WorkloadIdentity` lives.

See [Manage workload identities](../guides/workload-identity.md) and the
[`WorkloadIdentity` reference](../reference/workloadidentity.md).

## WorkloadIdentityRecovery

A one-off request to move ownership of a retained Azure identity from a
deleted `WorkloadIdentity` to a new one with the same namespace and name. It
names the new object's UID and the old UID recorded on the Azure identity.

It is cluster-scoped on purpose: being allowed to create `WorkloadIdentity`
objects in a namespace does not let anyone take over retained identities.

See [Recover a retained identity](../guides/recovery.md).

## The Azure side

Everything the operator creates lives in one resource group, fixed at install
time:

```text
Subscription
└── Resource group (shared; may be created by the operator, never deleted by it)
    ├── Storage account          ← OIDCIssuer
    │   └── Blob container       ← OIDCIssuer
    └── Managed identities       ← one per WorkloadIdentity
        └── Federated credential ← one per WorkloadIdentity
```

Role assignments for application identities live wherever the target resource
is, such as a Key Vault in a team's own resource group. The operator does not
create them.
