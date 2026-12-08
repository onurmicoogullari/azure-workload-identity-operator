---
title: Troubleshooting
description: Find where the Kubernetes-to-Azure trust chain breaks, from operator startup to an application's 403.
---

# Troubleshooting

Workload identity is a chain: operator → issuer → identity → Pod → Entra ID →
Azure role. Work along the chain from the start and stop at the first link
that is broken. Each object's `Ready` condition tells you which link failed and
why.

## Start here

Get the state of every link in one go:

```bash
kubectl get pods --namespace azure-workload-identity-operator-system
kubectl get pods --namespace microsoft-azure-workload-identity-webhook-system
kubectl get oidcissuer,workloadidentity,workloadidentityrecovery --all-namespaces
```

Read the reason and message of anything not ready:

```bash
kubectl get workloadidentity <name> --namespace <namespace> \
  -o jsonpath='{.status.conditions[?(@.type=="Ready")].reason}{": "}{.status.conditions[?(@.type=="Ready")].message}{"\n"}'
```

Then the operator log. Only the leader replica reconciles, so read the
leader's log. The leader is recorded in a Lease:

```bash
leader="$(kubectl get lease 052b777d.micosolutions.se \
  --namespace azure-workload-identity-operator-system \
  -o jsonpath='{.spec.holderIdentity}' | cut -d_ -f1)"

kubectl logs "pod/$leader" \
  --namespace azure-workload-identity-operator-system \
  --container manager --since 30m
```

The operator records almost everything in conditions and logs, not events. It
emits one warning event (reason `RecoveryRequired`, action
`PreserveAzureResources`) when it deletes a
`WorkloadIdentity` but keeps an Azure identity that belongs to an earlier
object.

## The operator or webhook does not start

| Symptom | Cause | Fix |
| --- | --- | --- |
| Operator Pod `CreateContainerConfigError` | The credentials Secret or one of its three keys is missing | Create or fix the Secret named in `azure.credentials.secretRef`. The Pod starts by itself. |
| Operator Pod exits with a scope or startup-config error | Your Azure scope values differ from the retained startup ConfigMap | Restore the original values. See [Why the Azure scope cannot change](../guides/upgrades-and-uninstall.md#why-the-azure-scope-cannot-change). |
| Operator or webhook Pod stuck in `ContainerCreating`, event `FailedMount` | The webhook certificate Secret does not exist | Check the [certificate provider](../guides/webhook-certificates.md): a Certificate not ready, the wrong provider for the platform, or a missing self-managed Secret. |
| `kubectl apply` of any custom resource fails with a TLS or timeout error mentioning the webhook | The operator webhook is down or its CA bundle is wrong | Check the operator Pods and the `caBundle` of `azure-workload-identity-operator-validating-webhook-configuration`. |
| Pods with the label cannot be created at all | The mutating webhook is down; it fails closed | Check the Pods in `microsoft-azure-workload-identity-webhook-system` and its certificate. |
| Log shows `AADSTS7000222` or "client secret expired" | The operator's client secret expired | [Rotate it](../guides/operator-credentials.md#rotate-the-client-secret). |

## The issuer is not ready

| Reason | Cause | Fix |
| --- | --- | --- |
| `InvalidName` | The object is not named `default` | Create it as `default`. |
| `PublishFailed` | Azure, Secret, or upload error; the message says which | See below. |
| `OpenShiftIssuerClientNotConfigured` | `updateServiceAccountIssuer: true` on a cluster without the OpenShift `Authentication` API | Set it to `false` and configure the issuer through your platform. |
| `OpenShiftIssuerReadFailed`, `OpenShiftIssuerUpdateFailed` | The operator could not read or write `Authentication/cluster` | Check API server health and the operator's RBAC. |
| `OpenShiftIssuerRolloutFailed` | The API server rollout after the issuer change did not settle | `oc get co kube-apiserver authentication openshift-apiserver`. Wait, or fix what those report. |

Common `PublishFailed` messages:

- **`AuthorizationFailed`** on a management call: the operator lacks
  **Contributor** on the resource group.
- **`AuthorizationPermissionMismatch`** or `403` on a blob upload: it lacks
  **Storage Blob Data Contributor**, or the assignment is still propagating.
  The operator retries.
- **Secret not found or key missing**: check `spec.signingKey.secretRef`. The
  operator reads Secrets by exact name only.
- **`StorageAccountAlreadyTaken`**: the name belongs to someone else in Azure.
- **`RequestDisallowedByPolicy`**: an Azure Policy denies the Storage
  account's public settings. Arrange an exemption for the operator's resource
  group; see [Plan your installation](../getting-started/plan.md#azure).
- **`MissingSubscriptionRegistration`**: register the `Microsoft.Storage` and
  `Microsoft.ManagedIdentity` resource providers; see
  [Prepare Azure](../getting-started/prepare-azure.md#1-create-the-resource-group).

If `kubectl delete oidcissuer default` fails with `Forbidden`, the issuer is
still in use; the message says how. If the issuer is stuck in `Terminating`
with a reason such as `BlockedByWorkloadIdentities`,
`BlockedByClusterServiceAccountIssuer`,
`BlockedByOpenShiftServiceAccountIssuer`, or
`ClusterServiceAccountIssuerGuardUnavailable`, the deletion is deliberately
waiting. See [Delete the issuer](../guides/oidc-issuer.md#delete-the-issuer).

## A WorkloadIdentity is not ready

| Reason | Cause | Fix |
| --- | --- | --- |
| `OIDCIssuerNotFound`, `OIDCIssuerNotReady` | The issuer is missing or broken | Fix `OIDCIssuer/default`. Identities retry by themselves. |
| `AzureEnsureFailed` | An Azure call failed | Read the message: permissions, quota, invalid name, or Azure availability. |
| `AzureResourceOwnershipConflict` | A managed identity with this name exists but is not owned by this object, **or** the identity this object created was deleted in Azure | If someone else owns it, find out who; do not change its tags. Either way, [start over with a new identity](../guides/workload-identity.md#start-over-with-a-new-identity), with a different `userAssignedIdentityName` if the name is taken. The new identity has a new principal ID, so redo its role assignments. |
| `FederatedIdentityCredentialConflict` | The operator overwrote a changed federated credential, but Azure still returned different issuer, subject, or audience values | Check for another tool or policy that changes credentials in the operator's resource group. |
| `ServiceAccountConflict` | The ServiceAccount already has Azure annotations, or carries ownership labels from another `WorkloadIdentity`, including a deleted one | Use another ServiceAccount, or clean it up as in [Start over with a new identity](../guides/workload-identity.md#start-over-with-a-new-identity) once you are sure nothing relies on it. |
| `ServiceAccountReadFailed`, `ServiceAccountEnsureFailed` | Kubernetes rejected a read or write | Check admission policies, quotas, and the message. |
| `RecoveryRequired` | The Azure identity belongs to an earlier object with the same namespace and name | Run a [controlled recovery](../guides/recovery.md), or [start over with a new identity](../guides/workload-identity.md#start-over-with-a-new-identity). |
| `RecoveryInProgress` | A recovery is running | Watch the `WorkloadIdentityRecovery`. |

The full list is in [Status conditions](../reference/status-conditions.md).

## Pods are not mutated

If a Pod lacks `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and
`AZURE_FEDERATED_TOKEN_FILE`:

1. The **Pod** must have the label `azure.workload.identity/use: "true"`. On a
   Deployment, it belongs in `spec.template.metadata.labels`, not in the
   Deployment's own labels.
2. `spec.serviceAccountName` must be the ServiceAccount from the
   `WorkloadIdentity`, and that ServiceAccount must have the
   `azure.workload.identity/client-id` annotation.
3. The webhook Pods in `microsoft-azure-workload-identity-webhook-system` must
   be running.
4. If you set `azureWorkloadIdentityWebhook.mutatingWebhookNamespaceSelector`,
   the application namespace must match it.
5. The Pod must have been created after all of the above was true. The webhook
   only acts at Pod creation. Restart the workload.

## Authentication to Entra ID fails

The Pod has the variables, but signing in fails. Entra ID error codes in the
application log point at the cause:

| Error | Meaning | Check |
| --- | --- | --- |
| `AADSTS70021` "No matching federated identity record found for presented assertion" | Issuer, subject, or audience does not match the federated credential. Can also happen for a minute or two right after the credential is created, while it propagates. | Compare the token's claims with `status.issuerURL` and `status.subject` (below). |
| `AADSTS700211` "No matching federated identity record found for presented assertion issuer" | The token's issuer differs from the federated credential | The cluster is not signing with the published issuer, often because the API server issuer was never changed or was reverted. |
| `AADSTS700212`, `AADSTS700213` | Audience or subject does not match the federated credential | Check `aud` is `api://AzureADTokenExchange` and `sub` equals `status.subject`. |
| `AADSTS700024` "Client assertion is not within its valid time range" | Expired token, or clock skew | Node clocks; token mounted from an old Pod. |
| `AADSTS50166` "Request to External OIDC endpoint failed" | Entra ID could not fetch the issuer's discovery document or JWKS | `curl` both documents from outside the cluster; check that the Storage account allows anonymous blob read and public network access. |
| Signature or key errors | The token's signing key is not in the published JWKS | Compare the token header's `kid` with `status.signingKeys`; see [Rotate signing keys](../guides/key-rotation.md). |

Compare the values directly. From inside the Pod, or with a token you create
for the same ServiceAccount:

```bash
kubectl create token <serviceaccount> --namespace <namespace> \
  --audience api://AzureADTokenExchange | \
  jq -R 'split(".")[1] | gsub("-";"+") | gsub("_";"/") | @base64d | fromjson | {iss, sub, aud}'
```

| Claim | Must equal |
| --- | --- |
| `iss` | `WorkloadIdentity.status.issuerURL`, and the `issuer` in `<issuerURL>/.well-known/openid-configuration` |
| `sub` | `WorkloadIdentity.status.subject` |
| `aud` | `api://AzureADTokenExchange` |

Also check that the Pod's `AZURE_CLIENT_ID` equals
`WorkloadIdentity.status.clientID`.

## Azure returns 403

If the application gets a token but Azure rejects its calls with `403`
(`AuthorizationFailed`, `Forbidden`), workload identity is working. The managed
identity lacks a role on the target resource. Assign it to
`WorkloadIdentity.status.principalID`, and allow a few minutes for Azure RBAC
to propagate.

## OpenShift sessions fail during the issuer change

When the service-account issuer changes, OpenShift rolls the API servers and
authentication components. Existing `oc` sessions and watches can fail with
`Unauthorized` or connection resets for a few minutes. Open a new shell, log in
again, and check the ClusterOperators before suspecting the operator.

## Recovery is stuck

`Blocked=True` on a `WorkloadIdentityRecovery` means something fixable is in
the way; the message names it. Fix that and keep the same recovery object. Do
not delete it or remove its finalizer after `status.mutationStarted` is `true`.
See [Recover a retained identity](../guides/recovery.md#interruptions-and-deletion).
