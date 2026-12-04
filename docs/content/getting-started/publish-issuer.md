---
title: Publish the cluster issuer
description: Create OIDCIssuer/default so Microsoft Entra ID can verify your cluster's service-account tokens.
---

import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Publish the cluster issuer

The `OIDCIssuer` makes your cluster a token issuer that Microsoft Entra ID
trusts. When you create it, the operator:

1. creates an Azure Storage account and a public blob container in your
   resource group;
2. reads the cluster's public signing key from a Secret;
3. uploads the OIDC discovery document and the JSON Web Key Set (JWKS); and
4. on OpenShift, if you enable it, sets the cluster's service-account issuer to
   the new public URL.

There is exactly one `OIDCIssuer` per cluster, and it must be named `default`.

## Before you begin

- The operator is installed and its log shows no Azure errors.
- You know the Storage account name from your [worksheet](./plan.md#worksheet).
  It must be a new name: an existing account with that name would be adopted
  and reconfigured. Check that it is still free:

  ```bash
  az storage account check-name --name '<storage-account>' --query nameAvailable
  ```

## 1. Create the issuer

<Tabs groupId="platform">
<TabItem value="openshift" label="OpenShift" default>

OpenShift already keeps the public signing key in a Secret, and the operator can
update the cluster's issuer setting for you.

:::warning This step restarts the API servers
Setting the service-account issuer makes OpenShift roll out new
`kube-apiserver` Pods. It takes several minutes. During the rollout, API
requests and `oc` sessions can briefly fail with `Unauthorized` or connection
resets. Nodes and application Pods keep running. On shared clusters, do this in
a maintenance window.

OpenShift keeps trusting tokens from the previous issuer for 24 hours, so
running workloads keep working inside the cluster while they pick up new
tokens. To move every workload to the new issuer sooner, Red Hat suggests
restarting Pods after the rollout finishes; it advises against a rolling node
restart on clusters with custom workloads. See the OpenShift documentation on
configuring bound service account tokens.
:::

```yaml title="oidc-issuer.yaml"
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: OIDCIssuer
metadata:
  name: default
spec:
  azure:
    storageAccountName: oidcprodweu01
    blobContainerName: oidc
  signingKey:
    secretRef:
      namespace: openshift-kube-apiserver
      name: bound-service-account-signing-key
      key: service-account.pub
  openShift:
    updateServiceAccountIssuer: true
  deletionPolicy: Retain
```

```bash
oc apply -f oidc-issuer.yaml
```

</TabItem>
<TabItem value="kubernetes" label="Other Kubernetes (preview)">

On other distributions you do two things the operator does for you on
OpenShift: expose the public signing key in a Secret, and configure the API
server's issuer.

**Expose the public key.** There is no standard Secret for it. On kubeadm-based
clusters the key pair is `/etc/kubernetes/pki/sa.key` and `sa.pub` on the
control-plane nodes. Copy only the public key into a Secret:

```bash
kubectl create secret generic service-account-signing-key \
  --namespace kube-system \
  --from-file=sa.pub=/etc/kubernetes/pki/sa.pub
```

**Point the API server at the public issuer URL.** The URL is predictable:
`https://<storage-account>.blob.core.windows.net/<container>`. Add it as the
first `--service-account-issuer` flag of every kube-apiserver through your
distribution's supported configuration. Keep the existing issuer as a second
`--service-account-issuer` flag for a transition period, so tokens issued
before the change are still accepted inside the cluster.

```yaml title="oidc-issuer.yaml"
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: OIDCIssuer
metadata:
  name: default
spec:
  azure:
    storageAccountName: oidcprodweu01
    blobContainerName: oidc
  signingKey:
    secretRef:
      namespace: kube-system
      name: service-account-signing-key
      key: sa.pub
  deletionPolicy: Retain
```

```bash
kubectl apply -f oidc-issuer.yaml
```

This path installs and reconciles, but it is not yet tested end to end
against Azure. See [Compatibility](../operations/compatibility.md).

</TabItem>
</Tabs>

What the fields mean:

| Field | Meaning |
| --- | --- |
| `spec.azure.storageAccountName` | Globally unique, 3–24 lowercase letters and digits. The operator creates the account. Use an unused name. Cannot change later. |
| `spec.azure.blobContainerName` | Container for the documents. Part of the issuer URL. Cannot change later. |
| `spec.signingKey.secretRef` | Secret, namespace, and data key holding the PEM signing key. A public key is preferred; the operator only publishes public material. |
| `spec.openShift.updateServiceAccountIssuer` | OpenShift only. Lets the operator set and keep `Authentication/cluster.spec.serviceAccountIssuer`. |
| `spec.deletionPolicy` | `Retain` (default) keeps the Storage account if you delete this object. |

## 2. Wait for it to become ready

```bash
kubectl wait oidcissuer/default --for=condition=Ready --timeout=20m
kubectl get oidcissuer default
```

Expected:

```text
NAME      ISSUER URL                                            READY   AGE
default   https://oidcprodweu01.blob.core.windows.net/oidc      True    6m
```

On OpenShift, the wait includes the API server rollout. You can follow it from
a second shell:

```bash
oc get clusteroperators kube-apiserver authentication openshift-apiserver -w
```

The rollout is done when all three show `AVAILABLE=True`, `PROGRESSING=False`,
and `DEGRADED=False`. If your `oc` session starts failing with `Unauthorized`,
log in again from a new shell.

## 3. Verify the published documents

Fetch both documents anonymously, the way Microsoft Entra ID does:

```bash
issuer_url="$(kubectl get oidcissuer default -o jsonpath='{.status.issuerURL}')"

curl --fail --silent --show-error "${issuer_url}/.well-known/openid-configuration"
curl --fail --silent --show-error "${issuer_url}/openid/v1/jwks"
```

Check that:

- the `issuer` field in the discovery document is exactly `$issuer_url`, with
  no trailing slash;
- the JWKS contains at least one key; and
- new service-account tokens carry the same issuer:

  ```bash
  kubectl create token default --namespace default | \
    jq -R 'split(".")[1] | gsub("-";"+") | gsub("_";"/") | @base64d | fromjson | .iss'
  ```

  The printed issuer must equal `$issuer_url`.

## If it does not become ready

Read the condition first:

```bash
kubectl get oidcissuer default \
  -o jsonpath='{.status.conditions[?(@.type=="Ready")].reason}{": "}{.status.conditions[?(@.type=="Ready")].message}{"\n"}'
```

| Reason | Usual cause |
| --- | --- |
| `PublishFailed` with `AuthorizationFailed` | The operator lacks **Contributor** on the resource group. |
| `PublishFailed` with `AuthorizationPermissionMismatch` or `403` on upload | The operator lacks **Storage Blob Data Contributor**, or the assignment has not propagated yet. It retries by itself. |
| `PublishFailed` mentioning the Secret | Wrong Secret namespace, name, or key, or the key is not PEM. |
| `PublishFailed` with `RequestDisallowedByPolicy` | An Azure Policy denies the Storage account's settings, usually anonymous blob access or public network access. Arrange a policy exemption for the operator's resource group; see [Plan your installation](./plan.md#azure). |
| `PublishFailed` with `MissingSubscriptionRegistration` | The `Microsoft.Storage` resource provider is not registered. See [Prepare Azure](./prepare-azure.md#1-create-the-resource-group). |
| `PublishFailed` with `StorageAccountAlreadyTaken` | Someone else owns that Storage account name. Delete the `OIDCIssuer` and recreate it with another name. |
| `OpenShiftIssuerRolloutFailed` | The API server rollout did not settle. Check the three ClusterOperators above. |

See [Troubleshooting](../operations/troubleshooting.md) for more.

## Next step

[Connect your first workload](./quickstart.md).
