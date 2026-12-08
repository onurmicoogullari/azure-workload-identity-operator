---
title: Recover a retained identity
description: Reconnect a re-created WorkloadIdentity to the Azure managed identity its earlier instance left behind, using WorkloadIdentityRecovery.
---

# Recover a retained identity

Use this procedure when a `WorkloadIdentity` reports `Ready=False` with reason
`RecoveryRequired`. Recovery is a cluster-admin task.

## Why recovery exists

With the default `deletionPolicy: Retain`, deleting a `WorkloadIdentity` keeps
its Azure managed identity, including its role assignments. The operator tags
that identity with the deleted object's UID.

If someone later creates a `WorkloadIdentity` with the same namespace and name,
it gets a new UID. The operator finds the old Azure identity, sees that it
belongs to the earlier object, and stops. It does not take the identity over
automatically, because the new object might come from a different team that
should not inherit the old identity's Azure permissions.

`WorkloadIdentityRecovery` is the explicit, auditable way to say "yes, this new
object should own that identity". It is cluster-scoped so that permission to
create `WorkloadIdentity` objects in a namespace never includes permission to
take over retained identities.

If you would rather give the application a fresh identity, skip recovery and
follow [Start over with a new identity](./workload-identity.md#start-over-with-a-new-identity),
choosing a new `userAssignedIdentityName`. The old Azure identity stays until
you delete it there.

## Recognize the situation

```bash
kubectl get workloadidentity reports-api --namespace reports -o yaml
```

```yaml
status:
  recovery:
    previousWorkloadIdentityUid: 4b1c...   # UID of the deleted object
  conditions:
    - type: Ready
      status: "False"
      reason: RecoveryRequired
```

While in this state, the operator makes no changes in Azure or to the
ServiceAccount.

Any other ownership problem, such as an identity created by someone else, is
reported as `AzureResourceOwnershipConflict` and cannot be fixed with recovery.

## Before you start

- Confirm the new object should really inherit the old identity and its role
  assignments. Check with the team that owns the namespace.
- Make sure nothing will delete the target `WorkloadIdentity` or its namespace
  during recovery. Pause GitOps pruning for it if necessary. Recovery requires
  the exact object UID; a re-created object would have a new UID.
- `OIDCIssuer/default` must be `Ready`.

## 1. Create the recovery

Read both UIDs from the live object, not from Git:

```bash
kubectl get workloadidentity reports-api --namespace reports \
  -o jsonpath='current: {.metadata.uid}{"\n"}previous: {.status.recovery.previousWorkloadIdentityUid}{"\n"}'
```

```yaml title="recovery.yaml"
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: WorkloadIdentityRecovery
metadata:
  name: recover-reports-api
spec:
  workloadIdentityRef:
    namespace: reports
    name: reports-api
    uid: '<current uid>'
  previousWorkloadIdentityUid: '<previous uid>'
```

```bash
kubectl apply -f recovery.yaml
```

The webhook rejects the recovery unless the target exists, is not being
deleted, currently reports `RecoveryRequired`, and the previous UID matches its
status. It also rejects a recovery when another `WorkloadIdentityRecovery`
with the same previous UID already exists, even a completed or failed one;
delete the old one first. The spec cannot be edited after creation.

## 2. Wait for completion

```bash
kubectl wait workloadidentityrecovery/recover-reports-api \
  --for=condition=Complete --timeout=10m
kubectl wait workloadidentity/reports-api --namespace reports \
  --for=condition=Ready --timeout=5m
```

The application keeps the same client ID and principal ID as before, so its
existing role assignments work again without changes.

## Recovery conditions

| Condition | Meaning | What to do |
| --- | --- | --- |
| `Progressing=True` | Recovery is moving forward. | Wait. |
| `Blocked=True` | Something fixable is in the way, for example the issuer is not ready or the ServiceAccount has conflicting annotations. | Fix what the message names. Keep the same recovery object; it retries every 30 seconds. |
| `Failed=True` | The request was rejected before anything changed, for example because another recovery for the same identity won. | Read the message. Delete this recovery. |
| `Complete=True` | Ownership moved and was verified. | Done. |

## How it works, briefly

Recovery has two halves:

1. **Checks, with no changes.** The operator verifies the Azure identity's tags,
   records its client, principal, and tenant IDs, lists all its federated
   credentials, and checks the ServiceAccount. It saves this as a plan in the
   recovery's status.
2. **Changes, forward only.** Once it sets `status.mutationStarted: true`, the
   operator marks the Azure identity as under recovery so normal
   reconciliation stays away, ensures the federated credential, takes over the
   ServiceAccount, switches the identity's owner tag to the new UID, verifies
   it, and clears the recovery markers.

Every retry follows the saved plan instead of re-reading intent from Azure, so
an interruption at any point is safe. See
[Recovery protocol](../architecture/recovery.md) for the full design.

## Interruptions and deletion

- **Before `mutationStarted`**, deleting the recovery cancels it. The target
  goes back to `RecoveryRequired`.
- **After `mutationStarted`**, deleting the recovery does not cancel it. A
  finalizer keeps the object until recovery finishes. Do not remove the
  finalizer.
- **If someone deletes the target `WorkloadIdentity` while recovery runs**,
  its finalizer holds it in `Terminating` until recovery completes. The
  deletion then proceeds with the object's `deletionPolicy`. With `Delete`,
  that removes the Azure identity you just recovered. Check the target's
  `deletionPolicy` before starting, and protect it from deletion.
- **If the target disappears anyway after `mutationStarted`** (for example,
  someone removed its finalizer), recovery reports `Blocked` and cannot
  continue, because no replacement can have the same UID. Treat this as an
  incident. Do not point the recovery at a new object.
- **If the ServiceAccount is missing**, recovery completes without it, and
  normal reconciliation creates it afterwards.

A completed recovery stays as an audit record until you delete it. Deleting it
then has no effect on the identity.

## Who may run recovery

With `rbac.helpers.enabled: true`, the chart renders
`azure-workload-identity-operator-workloadidentityrecovery-editor-role` and
`-admin-role`. Bind them only to cluster admins who are allowed to move Azure
identities between Kubernetes objects.
