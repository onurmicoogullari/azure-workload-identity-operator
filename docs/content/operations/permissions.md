---
title: Permissions
description: Every Azure and Kubernetes permission the operator and webhook use, which roles are sensitive, and how to scope them.
---

# Permissions

This page lists what the operator can do in Azure and in the cluster, so you
can review it for security approval or build custom roles. For the quick setup,
see [Prepare Azure](../getting-started/prepare-azure.md).

## Azure: operator identity

### Recommended: built-in roles on a dedicated resource group

| Role | Scope | Used for |
| --- | --- | --- |
| [Contributor](https://learn.microsoft.com/azure/role-based-access-control/built-in-roles/privileged#contributor) | The operator's resource group | Storage account, blob container, managed identities, federated credentials, and their tags |
| [Storage Blob Data Contributor](https://learn.microsoft.com/azure/role-based-access-control/built-in-roles/storage#storage-blob-data-contributor) | The operator's resource group | Uploading the OIDC discovery and JWKS documents |

**Storage Blob Data Contributor** applies to every Storage account in the
group. Keep unrelated Storage accounts out of it.

The operator never needs **Owner**, **User Access Administrator**, **Role Based
Access Control Administrator**, or any other role that can create role
assignments. It never calls Azure RBAC APIs, so even with such a role it would
not grant access to itself or to applications.

### If the operator must create the resource group

It then needs **Contributor** at subscription scope to create the group. For a
fully unattended first run it also needs **Storage Blob Data Contributor** at
subscription scope, which covers every Storage account in the subscription.
To avoid that, assign the blob role on the new Storage account after the
operator creates it; the issuer reports `Ready=False` until then and recovers by
itself.

### Operations the operator performs

Use this table to build a custom role instead of **Contributor**. Update the
role when you upgrade to a version that adds Azure behavior.

| Azure resource | Create, adopt, repair | Delete |
| --- | --- | --- |
| Resource group | Read; create only if it does not exist | Never. Never tagged. |
| Storage account | Read, create, update | Only if the operator created it and its `OIDCIssuer` has `deletionPolicy: Delete` |
| Blob container | Read, create, update | Never on its own; removed with its Storage account |
| Blob data | Write the two documents | Never |
| User-assigned managed identity | Read, create, update (including tags) | Only if the operator created it and its `WorkloadIdentity` has `deletionPolicy: Delete` |
| Federated identity credential | Read, create, update; list during recovery | Never on its own; removed with its identity |

## Azure: application identities

Application managed identities get no permissions from the operator. Grant
each one the roles its application needs, at the narrowest scope, to
`WorkloadIdentity.status.principalID`. Keep these separate from the operator's
roles.

## Kubernetes: operator

The operator's ClusterRole lets it:

| Resource | Verbs | Why |
| --- | --- | --- |
| `OIDCIssuer`, `WorkloadIdentity`, and their `status` and `finalizers` | Full | Reconcile them |
| `WorkloadIdentityRecovery`, its `status` and `finalizers` | get, list, watch, update, patch | Run recoveries; it never creates or deletes them |
| ServiceAccounts, cluster-wide | get, list, watch, create, update, patch, delete | Create, adopt, repair, and (with `Delete`) remove application ServiceAccounts |
| Secrets, cluster-wide | **get only** | Read the signing-key Secrets named in `OIDCIssuer` |
| `serviceaccounts/token` for its own ServiceAccount only | create | Mint a token to check which issuer the cluster uses before allowing issuer deletion |
| `authentications.config.openshift.io` | get, list, watch, update, patch | Manage the OpenShift issuer setting on `Authentication/cluster` |
| `clusteroperators.config.openshift.io` | get | Wait for the API server rollout |
| Events | create, patch | Report warnings on objects |
| Leases, ConfigMaps, Events in its namespace | Namespaced Role | Leader election |
| TokenReviews, SubjectAccessReviews | create | Authenticate and authorize metrics scrapers |

### The Secret read permission

The operator can `get` any Secret by name, but cannot `list` or `watch`
Secrets. It reads only the Secrets an `OIDCIssuer` names. That makes
`OIDCIssuer` a privileged API: anyone who can create or edit it can direct the
operator to read any Secret in any namespace. Only cluster admins should have
write access to it.

## Kubernetes: optional user roles

With `rbac.helpers.enabled: true`, the chart renders admin, editor, and viewer
ClusterRoles for each custom resource, named
`azure-workload-identity-operator-<resource>-<level>-role`. It binds none of
them.

| Resource | Who should get write access |
| --- | --- |
| `workloadidentity` | Application teams, through a RoleBinding in their namespace |
| `oidcissuer` | Cluster admins only |
| `workloadidentityrecovery` | Cluster admins allowed to move Azure identities between objects |

See [Offer workload identity to application teams](../guides/onboard-teams.md).

## Kubernetes: bundled mutating webhook

The Azure Workload Identity webhook can `get`, `list`, and `watch`
ServiceAccounts cluster-wide, to read their client ID annotations. It has no
access to Secrets and cannot change its own webhook configuration. Its
certificate is managed by the provider you chose.
