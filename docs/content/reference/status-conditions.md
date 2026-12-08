---
title: Status conditions
description: Every condition type and reason the three custom resources report, and what each one means.
---

# Status conditions

All three resources report standard Kubernetes conditions. Use the `reason` to
see which category a problem belongs to, and the `message` for the specific
object or value involved.

Before acting on a condition, check that `status.observedGeneration` equals
`metadata.generation`. If it is lower, the operator has not yet processed your
latest change.

## OIDCIssuer: `Ready`

| Reason | Status | Meaning |
| --- | --- | --- |
| `Published` | True | Documents are published and, if enabled, the OpenShift issuer setting is in place. |
| `InvalidName` | False | The object is not named `default`. |
| `PublishFailed` | False | Creating storage, reading a signing key, generating documents, or uploading failed. The message has details. |
| `PublisherNotConfigured` | False | Internal startup error in the operator. Check the operator log and report a bug. |
| `OpenShiftIssuerClientNotConfigured` | False | OpenShift issuer management is enabled but the OpenShift `Authentication` API is not available. |
| `OpenShiftIssuerReadFailed` | False | Reading `Authentication/cluster` failed. |
| `OpenShiftIssuerUpdateFailed` | False | Updating `Authentication/cluster` failed. |
| `OpenShiftIssuerRolloutFailed` | False | The API server rollout after the issuer change did not complete. |

During deletion only:

| Reason | Status | Meaning |
| --- | --- | --- |
| `BlockedByWorkloadIdentities` | False | Deletion waits until no `WorkloadIdentity` exists. |
| `BlockedByClusterServiceAccountIssuer` | False | Newly issued tokens still carry this issuer URL. |
| `BlockedByOpenShiftServiceAccountIssuer` | False | `Authentication/cluster` still points at this issuer. |
| `ClusterServiceAccountIssuerGuardUnavailable` | False | The operator cannot check which issuer new tokens carry. |
| `ClusterServiceAccountIssuerCheckFailed` | False | Minting or reading the check token failed. |

## WorkloadIdentity: `Ready`

| Reason | Status | Meaning |
| --- | --- | --- |
| `Reconciled` | True | Managed identity, federated credential, and ServiceAccount match the spec. |
| `OIDCIssuerNotFound` | False | `OIDCIssuer/default` does not exist. |
| `OIDCIssuerNotReady` | False | The issuer exists but is not ready. |
| `ManagerNotConfigured` | False | Internal startup error in the operator. Check the operator log and report a bug. |
| `AzureEnsureFailed` | False | An Azure call failed. |
| `AzureResourceOwnershipConflict` | False | A managed identity with this name exists but its tags do not prove this object owns it, or the identity this object created was deleted in Azure. The operator does not recreate it. |
| `FederatedIdentityCredentialConflict` | False | The operator rewrote a drifted federated credential, but Azure's response still did not match the expected issuer, subject, or audience. |
| `ServiceAccountReadFailed` | False | Reading the ServiceAccount failed. |
| `ServiceAccountEnsureFailed` | False | Creating or updating the ServiceAccount failed. |
| `ServiceAccountConflict` | False | The ServiceAccount has Azure annotations or ownership labels from something else. |
| `RecoveryRequired` | False | The managed identity belongs to an earlier object with the same namespace and name. See [recovery](../guides/recovery.md). |
| `RecoveryInProgress` | False | A `WorkloadIdentityRecovery` is working on this object; normal changes are paused. |
| `RecoveryCompleted` | False, briefly | Recovery finished; normal reconciliation resumes. |
| `RecoveryCancelled` | False | A recovery was cancelled before it changed anything. Recovery is still required. |

## WorkloadIdentityRecovery

A recovery uses four condition types:

| Type | When `True` |
| --- | --- |
| `Progressing` | Recovery is moving forward. |
| `Blocked` | Something fixable stops progress. Recovery retries every 30 seconds. Not terminal. |
| `Failed` | Recovery ended before changing anything. Terminal. |
| `Complete` | Ownership moved, was verified, and the recovery markers were cleared. Terminal. |

Reasons you may see:

| Reason | Meaning |
| --- | --- |
| `PreflightComplete` | Checks passed and the plan is saved. |
| `RecoveryStarted` | Changes have begun; recovery is now forward-only. |
| `CommitVerified` | The new owner is written on the Azure identity and verified. |
| `RecoveryCompleted` | Recovery is finished. |
| `RecoveryFailed` | The request was invalid when checked. |
| `DuplicateRecovery` | Another recovery for the same identity was created first and won. |
| `OIDCIssuerNotReady` | The issuer is not ready; recovery waits. |
| `TargetNotFound` | The target `WorkloadIdentity` no longer exists. |
| `TargetChanged` | The target no longer matches the recovery, for example a different UID. |
| `ServiceAccountConflict` | The ServiceAccount cannot be taken over safely. |
| `UserAssignedIdentityNotFound` | The managed identity no longer exists in Azure. |
| `UserAssignedIdentityConflict` | The managed identity's IDs or tags differ from what recovery expects. |
| `FederatedIdentityCredentialAmbiguous` | The identity has federated credentials that conflict with the planned one. |
| `RecoveryMarkerConflict` | The identity carries recovery markers from a different recovery. |
| `RecoveryPlanMissing` | The saved plan is missing after changes started. |
