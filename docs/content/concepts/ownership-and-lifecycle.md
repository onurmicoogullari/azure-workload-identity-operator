---
title: Ownership and lifecycle
description: Understand how the operator decides what it owns, what happens on deletion, and why retained identities need recovery.
---

import useBaseUrl from '@docusaurus/useBaseUrl';

# Ownership and lifecycle

The operator deletes an Azure resource only when it can prove it created it,
and it changes a managed identity only when it can prove it owns it. A
Kubernetes object existing with a matching name is not enough. This page
explains the evidence it uses and what that means for deletion.

The issuer's Storage account is the one exception to "never take over". If an
account with the configured name already exists in the resource group, the
operator adopts it: it tags it, disables shared-key access, allows anonymous
blob read, and sets the container to public blob access. It never deletes an
adopted account. Always give the `OIDCIssuer` a new, unused account name.

## Retain is the default

`OIDCIssuer` and `WorkloadIdentity` default to `deletionPolicy: Retain`.
Deleting the Kubernetes object leaves the Azure resources in place.

The reason is blast radius. Kubernetes objects disappear easily: a namespace is
deleted, a GitOps tool prunes, someone runs the wrong `kubectl delete`. Azure
identities carry role assignments that took effort to set up, and an issuer is
needed for as long as any token signed for it is valid. Losing them by
accident is far worse than cleaning up a leftover identity later.

With `deletionPolicy: Delete`, cleanup still only touches what the operator
created and still owns:

| Object deleted | Removed | Always kept |
| --- | --- | --- |
| `OIDCIssuer` | The Storage account, if the operator created it | A Storage account that existed before and was adopted; the resource group |
| `WorkloadIdentity` | The managed identity and its federated credential, if the operator created the identity for this exact object; the ServiceAccount, if the operator created it | An adopted ServiceAccount; an identity owned by an earlier object; the resource group |

## Azure ownership tags

The operator tags the Storage account and every managed identity it creates or
manages:

```text
managed-by=azure-workload-identity-operator
operator-api-group=workloadidentity.azure.micosolutions.se
created-by-operator=true|false
```

`created-by-operator=false` marks a Storage account that existed before the
`OIDCIssuer` and was adopted. Managed identities are never adopted; the
operator only manages identities it created.

Storage accounts also carry `oidc-issuer-uid`. Managed identities also carry:

```text
workload-identity-uid=<UID of the owning WorkloadIdentity>
workload-identity-key=<SHA-256 of "<namespace>/<name>">
```

The two values answer different questions:

- **`workload-identity-key`** says *which logical identity* this is. It is the
  same for any `WorkloadIdentity` with that namespace and name, including a
  re-created one.
- **`workload-identity-uid`** says *which exact Kubernetes object* owns it.
  Every re-created object gets a new UID.

During recovery, the operator adds temporary `workload-identity-recovery-uid`
and `workload-identity-recovery-target-uid` tags, and afterwards keeps a
`workload-identity-last-recovery-uid` tag as an audit trail.

The resource group is never tagged. Blob containers and federated credentials
are not tagged either; the operator trusts them through their tagged parent
resource and their exact names.

To find everything the operator manages in Azure:

```bash
az resource list \
  --resource-group "$AZURE_RESOURCE_GROUP" \
  --query "[?tags.\"managed-by\"=='azure-workload-identity-operator'].{name:name, type:type, workloadIdentity:tags.\"workload-identity-uid\"}" \
  --output table
```

Do not edit or remove these tags. They are what lets the operator tell its own
resources apart from others.

## What happens when ownership does not match

When the operator finds a managed identity with the expected name, it compares
the tags with the `WorkloadIdentity`:

| Tags show | Result |
| --- | --- |
| This object's key and UID | Normal reconciliation |
| This object's key, but an older UID, created by the operator | `RecoveryRequired`: no changes until a cluster admin runs [recovery](../guides/recovery.md) |
| Anything else, such as no tags, another key, or partial tags | `AzureResourceOwnershipConflict`: no changes |

The operator does not "fix" tags on its own. Taking over an identity silently
would hand its existing role assignments to whoever created the new object.

## The operator must be the only writer

Azure's managed identity API has no "create only if absent" or version check
for the operations the operator uses. If another tool changes the same
identities between the operator's read and write, the operator cannot detect
it. So the supported model is: nothing else writes to the managed identities
and federated credentials in the operator's resource group. Enforce this with
Azure RBAC on the resource group. Tags are evidence, not access control.

## ServiceAccount ownership

For ServiceAccounts, the operator records how the relationship started in
`status.serviceAccountProvenance`:

- **`Created`**: the ServiceAccount did not exist and the operator created it.
  `deletionPolicy: Delete` deletes it.
- **`Adopted`**: it existed and had no Azure annotations. It is never deleted
  by the operator.

The record is stable. If a `Created` ServiceAccount is deleted and recreated,
the operator recreates it and it stays `Created`.

## The Azure scope is part of the installation

The subscription, resource group, and location are fixed at install time and
stored in a retained, immutable ConfigMap. See
[Why the Azure scope cannot change](../guides/upgrades-and-uninstall.md#why-the-azure-scope-cannot-change).

## Lifecycle at a glance

<img src={useBaseUrl('/img/diagrams/workload-identity-lifecycle.drawio.svg')} alt="WorkloadIdentity lifecycle: a new object becomes Ready and periodic refresh repairs drift. Deleting it with policy Delete removes the Azure identity. Deleting it with policy Retain keeps the identity; creating the same namespace/name again leads to RecoveryRequired until a WorkloadIdentityRecovery completes." />
