---
title: Manage the OIDC issuer
description: Inspect and operate OIDCIssuer/default, including OpenShift issuer management, handing the issuer back, and safe deletion.
---

# Manage the OIDC issuer

`OIDCIssuer/default` is the root of trust for every workload identity in the
cluster. If its documents disappear or stop matching the cluster's signing
keys, every application using workload identity loses access to Azure. This
page covers day-2 operation. To create the issuer, see
[Publish the cluster issuer](../getting-started/publish-issuer.md).

## What the operator maintains

| Resource | Details |
| --- | --- |
| Storage account | StorageV2, Standard LRS, Hot tier, HTTPS only, TLS 1.2 minimum, shared-key access disabled, anonymous blob read allowed |
| Blob container | Anonymous read access to blobs, so Microsoft Entra ID can fetch them |
| `.well-known/openid-configuration` | Discovery document: issuer URL, JWKS URL, supported algorithms |
| `openid/v1/jwks` | Public keys from the active and, during rotation, retiring signing key |
| `Authentication/cluster.spec.serviceAccountIssuer` | OpenShift only, when `spec.openShift.updateServiceAccountIssuer: true` |

Writes to the container use Entra ID authentication. Nothing secret is stored
there: the operator only ever publishes public keys, even if you point it at a
private key.

Supported keys are RSA (published as `RS256`) and P-256 ECDSA (published as
`ES256`), in PEM format, either as a public key or a private key from which the
operator derives the public key. Prefer the public key so the operator never
reads private key material.

## Check status

```bash
kubectl get oidcissuer default
kubectl get oidcissuer default -o yaml
```

| Status field | Meaning |
| --- | --- |
| `issuerURL` | The public issuer URL. Every federated credential uses exactly this value. |
| `conditions[type=Ready]` | `True` with reason `Published` when documents and the optional OpenShift setting are up to date. |
| `signingKeys` | Each published key's ID (`kid`), algorithm, and state (`Active` or `Retiring`). |
| `azureResources` | Azure resource IDs of the resource group, Storage account, and container. |
| `previousServiceAccountIssuer` | OpenShift only: the issuer value before the operator changed it. You need it to hand the issuer back. |
| `observedGeneration` | Matches `metadata.generation` once the latest spec has been processed. |

## Refresh and change behavior

- A change to the `OIDCIssuer` spec is applied immediately.
- A change to a signing-key Secret is picked up at the next refresh, every five
  minutes by default (`manager.refreshIntervals.oidcIssuer`). The operator only
  has permission to read Secrets by name, not to watch them, so it cannot react
  to Secret changes instantly.
- On OpenShift, a change to `Authentication/cluster` is noticed immediately and
  reverted to the issuer URL while management is enabled.
- `spec.azure` cannot be changed after creation, because the issuer URL is
  baked into every federated credential.

## OpenShift issuer management

With `spec.openShift.updateServiceAccountIssuer: true`, the operator:

1. records the current `Authentication/cluster.spec.serviceAccountIssuer` in
   `status.previousServiceAccountIssuer` (an empty string is a valid recorded
   value);
2. sets it to the issuer URL;
3. waits for the `kube-apiserver` rollout to finish; and
4. keeps it set. If someone changes it, the operator changes it back.

Because of point 4, you cannot simply edit `Authentication/cluster` to move
away from the operator's issuer. Use the handoff procedure below.

On clusters without the OpenShift `Authentication` API, leave this field unset
and configure the API server's issuer through the distribution.

## Hand the issuer back to OpenShift

Do this before decommissioning the operator, or whenever the cluster should
stop using the operator's issuer. Afterward, workload identities stop working
unless you configure another issuer.

1. Record the previous issuer:

   ```bash
   oc get oidcissuer default -o jsonpath='{.status.previousServiceAccountIssuer}{"\n"}'
   ```

2. Turn off issuer management, in Git if the object is managed by GitOps, and
   wait until the operator has processed the change:

   ```bash
   generation="$(
     oc patch oidcissuer default --type=merge \
       -p '{"spec":{"openShift":{"updateServiceAccountIssuer":false}}}' \
       -o jsonpath='{.metadata.generation}'
   )"

   oc wait oidcissuer/default \
     --for=jsonpath='{.status.observedGeneration}'="$generation" \
     --timeout=10m
   ```

3. Check the field is still `false`. If a GitOps tool turned it back on, fix
   the source and repeat step 2.
4. Restore the previous value (use `""` if the recorded value was empty):

   ```bash
   oc patch authentication.config.openshift.io cluster --type=merge \
     -p '{"spec":{"serviceAccountIssuer":"<previous value>"}}'
   ```

5. Wait for `kube-apiserver`, `authentication`, and `openshift-apiserver` to
   report `Available=True`, `Progressing=False`, `Degraded=False`.
6. Restart Pods that still hold tokens from the operator's issuer. Running Pods
   keep their current token until the kubelet rotates it, which can take tens
   of minutes, and the API server can reject those tokens in the meantime.
   Restart at least the operator, because deleting the `OIDCIssuer` calls its
   webhook, which uses the operator's own token:

   ```bash
   oc rollout restart deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system
   oc rollout status deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system
   ```

   If the OpenShift console or `oc login` reports `Unauthorized` afterwards,
   restart the Pod in `openshift-oauth-apiserver` too.
7. Check that new tokens no longer carry the operator's issuer, as in
   [Publish the cluster issuer](../getting-started/publish-issuer.md#3-verify-the-published-documents).

## Delete the issuer

The operator refuses to delete `OIDCIssuer/default` while it is still in use.
The validating webhook rejects `kubectl delete` (and a GitOps prune) with a
`Forbidden` error as long as:

- any `WorkloadIdentity` exists in the cluster;
- newly issued service-account tokens still carry this issuer URL;
- the operator cannot check which issuer new tokens carry; or
- OpenShift's `Authentication/cluster` still points at this URL.

The error message names the blocking condition. The finalizer repeats the same
checks, so if a deletion gets past admission anyway, for example because the
webhook was unavailable, the object stays in `Terminating` with a `Ready=False`
reason such as `BlockedByWorkloadIdentities` until the checks pass.

So the order is: delete all `WorkloadIdentity` objects, hand the issuer back
(OpenShift) or reconfigure the API server, then delete the `OIDCIssuer`.

With `deletionPolicy: Retain`, the Storage account stays and continues to serve
the documents. With `Delete`, the operator deletes the Storage account if it
created it. It never deletes the resource group.

## Related

- [Rotate signing keys](./key-rotation.md)
- [`OIDCIssuer` reference](../reference/oidcissuer.md)
- [Full decommission procedure](./upgrades-and-uninstall.md#remove-the-operator-permanently)
