---
title: Manage workload identities
description: Create, adopt, inspect, change, and delete WorkloadIdentity objects, and understand what the operator repairs automatically.
---

# Manage workload identities

A `WorkloadIdentity` connects one Kubernetes ServiceAccount to one Azure
managed identity. This page covers its whole lifecycle. For a first
walkthrough, see [Connect your first workload](../getting-started/quickstart.md).

## What one WorkloadIdentity manages

```yaml
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: WorkloadIdentity
metadata:
  name: reports-api
  namespace: reports
spec:
  azure:
    userAssignedIdentityName: prod-weu-01-reports-api
    federatedIdentityCredentialName: kubernetes
  serviceAccount:
    name: reports-api
  deletionPolicy: Retain
```

From this object the operator maintains:

| Where | What | Details |
| --- | --- | --- |
| Azure | User-assigned managed identity `prod-weu-01-reports-api` | In the installation's resource group and location, tagged with the operator's ownership tags |
| Azure | Federated identity credential `kubernetes` on that identity | Issuer = `OIDCIssuer` URL, subject = `system:serviceaccount:reports:reports-api`, audience = `api://AzureADTokenExchange` |
| Kubernetes | ServiceAccount `reports/reports-api` | Annotated with the identity's client ID and tenant ID, labeled `azure.workload.identity/use: "true"` plus ownership labels |

It does not create role assignments. Grant those yourself to
`status.principalID`.

## Rules checked when you create one

The operator's validating webhook rejects a `WorkloadIdentity` when:

- another `WorkloadIdentity` anywhere in the cluster already uses the same
  `userAssignedIdentityName`, compared case-insensitively;
- another `WorkloadIdentity` in the same namespace already uses the same
  ServiceAccount; or
- a name does not fit Azure's rules: the identity name must be 3–128
  characters, start with a letter or digit, and contain only letters, digits,
  `-`, and `_`.

## The ServiceAccount: created or adopted

- **If the ServiceAccount does not exist**, the operator creates it.
- **If it exists**, the operator adopts it, but only if it has no
  `azure.workload.identity/client-id` or `tenant-id` annotations and is not
  already labeled as belonging to another `WorkloadIdentity`, including one that
has since been deleted. Otherwise it
  reports `ServiceAccountConflict` and changes nothing.

The operator records which case happened in `status.serviceAccountProvenance`
(`Created` or `Adopted`). That record never changes, even if the ServiceAccount
is later deleted and recreated. It decides whether `deletionPolicy: Delete` may
delete the ServiceAccount later: only a `Created` one is deleted.

Adopting is useful when an existing Helm chart already creates the
ServiceAccount for an application. Create the `WorkloadIdentity` referencing
it, and the operator adds the annotations.

## Check status

```bash
kubectl get workloadidentity --namespace reports
kubectl get workloadidentity reports-api --namespace reports -o yaml
```

| Status field | Meaning |
| --- | --- |
| `conditions[type=Ready]` | `True` when Azure and the ServiceAccount match the spec. The `reason` and `message` explain anything else. |
| `observedGeneration` | Matches `metadata.generation` once the latest spec has been processed. |
| `clientID`, `principalID`, `tenantID` | The managed identity's IDs. |
| `issuerURL`, `subject` | The exact trust values in the federated credential. |
| `serviceAccountProvenance` | `Created` or `Adopted`. |
| `azureResources` | Azure resource IDs of the identity and credential. |
| `lastReconciledTime` | Last attempt, including failed ones. Not a health signal by itself. |

For the meaning of every `Ready` reason, see
[Status conditions](../reference/status-conditions.md).

## What the operator repairs on its own

Every five minutes, with a small random offset per object, and whenever the
ServiceAccount or the issuer changes, the operator compares the real state with
the spec and repairs:

- a deleted or changed federated credential;
- missing or changed ServiceAccount annotations and labels; and
- a deleted ServiceAccount, which it recreates.

It does not recreate a managed identity that was deleted in Azure: that would
produce a new principal ID without the old role assignments, so it reports
`AzureResourceOwnershipConflict` instead. To get a working identity again,
[start over with a new identity](#start-over-with-a-new-identity).

Before any repair, it verifies the managed identity's ownership tags. If they show another
owner, it repairs nothing and reports a conflict. When nothing has drifted, a
refresh only reads from Azure and writes nothing.

The interval is set by the Helm value
`manager.refreshIntervals.workloadIdentity`.

## Change an identity

`userAssignedIdentityName`, `federatedIdentityCredentialName`, and
`serviceAccount.name` cannot be changed after creation. To change any of them,
create a second `WorkloadIdentity` with the new values, move the workload to
the new ServiceAccount, grant the new principal its roles, and then delete the
old object.

`deletionPolicy` can be changed at any time before deletion starts. Set it
before you delete the object, not during.

## Delete an identity

What happens depends on `deletionPolicy`:

| | `Retain` (default) | `Delete` |
| --- | --- | --- |
| Managed identity and federated credential | Kept | Deleted, if the operator created the identity and its tags still prove this object owns it |
| ServiceAccount | Kept | Deleted if `serviceAccountProvenance` is `Created`; kept if `Adopted` |
| Role assignments on the identity | Kept | Left behind in Azure as "Identity not found" assignments; remove them yourself |
| Shared resource group | Kept | Kept |

If ownership verification fails, deletion stops and the object stays in
`Terminating`. The status is not updated in this case, so look in the operator
log for the reason. One exception: when the Azure
identity belongs to an earlier object with the same namespace and name (reason
`RecoveryRequired`), the operator keeps the Azure identity and the
ServiceAccount, emits a warning event, and lets the object be deleted.

Never remove the finalizer by hand to force deletion. That abandons Azure
resources without resolving who owns them.

### Retained identities and re-creation

With `Retain`, a deleted `WorkloadIdentity` leaves its managed identity in
Azure. If you create a `WorkloadIdentity` with the same namespace and name
later, the operator will not silently take the old identity over. It reports
`RecoveryRequired`, and a cluster admin must run a
[controlled recovery](./recovery.md). This is deliberate: it stops an
unrelated team from inheriting another application's Azure permissions by
reusing a name.

To clean up retained identities you no longer need, delete them in Azure after
checking their tags (see
[Ownership and lifecycle](../concepts/ownership-and-lifecycle.md#azure-ownership-tags)).

### Start over with a new identity

Use this to give an application a fresh Azure identity, for example after
`AzureResourceOwnershipConflict`, or instead of a
[controlled recovery](./recovery.md). Deleting and immediately re-creating the
same object is not enough: the ServiceAccount left behind by the old object
still carries its ownership labels, and the new object stops with
`ServiceAccountConflict`.

1. Note how the ServiceAccount was obtained, then delete the old object. With
   `deletionPolicy: Retain` this always succeeds and keeps everything:

   ```bash
   kubectl get workloadidentity reports-api --namespace reports \
     -o jsonpath='{.status.serviceAccountProvenance}{"\n"}'
   kubectl delete workloadidentity reports-api --namespace reports --wait
   ```

2. Clean up the ServiceAccount. If the provenance was `Created` and nothing
   else manages the ServiceAccount, delete it:

   ```bash
   kubectl delete serviceaccount reports-api --namespace reports
   ```

   If it was `Adopted`, for example because the application's Helm chart
   creates it, remove only the operator's labels and annotations:

   ```bash
   kubectl label serviceaccount reports-api --namespace reports \
     workloadidentity.azure.micosolutions.se/managed-by- \
     workloadidentity.azure.micosolutions.se/workload-identity-uid- \
     workloadidentity.azure.micosolutions.se/created-by-operator- \
     azure.workload.identity/use-
   kubectl annotate serviceaccount reports-api --namespace reports \
     azure.workload.identity/client-id- \
     azure.workload.identity/tenant-id-
   ```

3. Create the `WorkloadIdentity` again. Keep the same
   `userAssignedIdentityName` only if the old Azure identity no longer exists.
   If it still exists, choose a new name; otherwise the operator finds the old
   identity and reports `RecoveryRequired` or `AzureResourceOwnershipConflict`
   again.
4. Grant the needed roles to the new `status.principalID`, and restart the
   application's Pods so they pick up the new client ID.
