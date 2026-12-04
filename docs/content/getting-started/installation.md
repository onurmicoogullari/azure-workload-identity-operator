---
title: Install the operator
description: Create the credentials Secret, write a values file, install the OCI Helm chart, and confirm that both admission webhooks work.
---

import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Install the operator

This page installs the operator with Helm from its OCI registry. At the end you
have the operator running, its validating webhook enforcing the custom
resources, and the Azure Workload Identity webhook ready to inject tokens into
Pods.

To install through Argo CD or another GitOps tool instead, read this page for
the values, then follow [Install with GitOps](../guides/gitops.md).

## Before you begin

- Complete [Prepare Azure](./prepare-azure.md) in the same shell, so
  `OPERATOR_CLIENT_ID`, `OPERATOR_CLIENT_SECRET`, and the `AZURE_*` variables
  are set.
- Pick an exact chart version from the
  [releases page](https://github.com/onurmicoogullari/azure-workload-identity-operator/releases).
  Always pin a version. Each released chart pins the operator image by digest.

```bash
export OPERATOR_NAMESPACE='azure-workload-identity-operator-system'
export CHART_VERSION='<version>'   # for example 0.2.0, without a leading v
```

## 1. Create the namespace and credentials Secret

The chart does not create the operator's Azure credentials. It references a
Secret you provide in the operator's namespace. Create both now so the operator
can start as soon as Helm installs it:

```bash
kubectl create namespace "$OPERATOR_NAMESPACE"

printf '%s' "$OPERATOR_CLIENT_SECRET" | \
  kubectl create secret generic azure-workload-identity-operator-azure-credentials \
    --namespace "$OPERATOR_NAMESPACE" \
    --from-literal=AZURE_CLIENT_ID="$OPERATOR_CLIENT_ID" \
    --from-literal=AZURE_TENANT_ID="$AZURE_TENANT_ID" \
    --from-file=AZURE_CLIENT_SECRET=/dev/stdin

unset OPERATOR_CLIENT_SECRET
```

Piping the secret through standard input keeps it out of the process list.

In production, let your secrets controller create this Secret instead, for
example an External Secrets Operator `ExternalSecret` that reads from Key
Vault. The Secret only needs three data keys. You can name them anything; the
values file maps them in the next step.

## 2. Write a values file

Create `values-<cluster>.yaml` and commit it with your cluster configuration.
It contains no secrets:

```yaml title="values-prod-weu-01.yaml"
azure:
  tenantId: '<tenant-id>'
  subscriptionId: '<subscription-id>'
  resourceGroupName: rg-workload-identity-prod-weu-01
  location: westeurope
  credentials:
    secretRef:
      name: azure-workload-identity-operator-azure-credentials
      keys:
        clientId: AZURE_CLIENT_ID
        tenantId: AZURE_TENANT_ID
        clientSecret: AZURE_CLIENT_SECRET

global:
  webhookCertificates:
    provider: certManager   # or openShiftServiceCA, or selfManaged
```

| Value | What it does |
| --- | --- |
| `azure.tenantId` | Tenant used by the mutating webhook and injected into Pods. |
| `azure.subscriptionId`, `azure.resourceGroupName`, `azure.location` | The fixed Azure scope. These **cannot change** after the first install. |
| `azure.credentials.secretRef` | The Secret from step 1 and which data key holds each value. |
| `global.webhookCertificates.provider` | Who issues TLS certificates for both admission webhooks. |

The defaults for everything else are production-ready: two operator replicas,
two webhook replicas, PodDisruptionBudgets, and spreading across zones. See
[Helm values](../reference/helm-values.md) for every option.

## 3. Check the certificate provider prerequisites

<Tabs groupId="cert-provider">
<TabItem value="certManager" label="cert-manager" default>

cert-manager must be installed and Ready before you install the chart:

```bash
kubectl wait deployment --all \
  --namespace cert-manager \
  --for=condition=Available \
  --timeout=2m
```

The chart creates one self-signed Issuer and one Certificate per webhook.
cert-manager issues and renews the certificates and injects the CA into the
webhook configurations.

</TabItem>
<TabItem value="openShiftServiceCA" label="OpenShift service CA">

Set `provider: openShiftServiceCA` in the values file and confirm the service CA
operator is available:

```bash
oc wait clusteroperator/service-ca \
  --for=condition=Available=True \
  --timeout=5m
```

OpenShift creates and rotates both serving certificates and injects the CA. No
cert-manager is needed. Do not use this provider on other Kubernetes
distributions: nothing would create the certificates and the webhooks would
never start.

</TabItem>
<TabItem value="selfManaged" label="Self-managed">

You issue the two certificates from your own PKI and deliver them as Secrets.
The install flow differs because one of those Secrets lives in a namespace the
chart creates. Follow
[Webhook certificates: self-managed](../guides/webhook-certificates.md#use-self-managed-certificates)
for this step and the next.

</TabItem>
</Tabs>

## 4. Install the chart

```bash
helm upgrade --install azure-workload-identity-operator \
  oci://ghcr.io/onurmicoogullari/charts/azure-workload-identity-operator \
  --version "$CHART_VERSION" \
  --namespace "$OPERATOR_NAMESPACE" \
  --values values-prod-weu-01.yaml \
  --wait \
  --timeout 5m
```

OCI charts need no `helm repo add`. Use the release name
`azure-workload-identity-operator` and keep it; the chart supports one release
per cluster.

## 5. Verify the installation

Check that both workloads are running:

```bash
kubectl rollout status \
  deployment/azure-workload-identity-operator-controller-manager \
  --namespace "$OPERATOR_NAMESPACE"

kubectl rollout status \
  deployment/azure-wi-webhook-controller-manager \
  --namespace microsoft-azure-workload-identity-webhook-system
```

Check that both webhook configurations have a CA bundle. Each command must
print a long base64 string, not an empty line:

```bash
kubectl get validatingwebhookconfiguration \
  azure-workload-identity-operator-validating-webhook-configuration \
  -o jsonpath='{.webhooks[0].clientConfig.caBundle}{"\n"}' | cut -c1-40

kubectl get mutatingwebhookconfiguration \
  azure-wi-webhook-mutating-webhook-configuration \
  -o jsonpath='{.webhooks[0].clientConfig.caBundle}{"\n"}' | cut -c1-40
```

Prove that the validating webhook answers. This dry run uses a name the
operator does not allow, so the API server must reject it:

```bash
kubectl apply --dry-run=server -f - <<'EOF'
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: OIDCIssuer
metadata:
  name: admission-test
spec:
  azure:
    storageAccountName: admissiontest
    blobContainerName: oidc
  signingKey:
    secretRef: {namespace: default, name: none, key: none}
EOF
```

Expected: an error containing `must be "default"`. A timeout or a TLS error
instead means the webhook certificate is not working; see
[Troubleshooting](../operations/troubleshooting.md#the-operator-or-webhook-does-not-start).

Finally, check the operator log for Azure or startup errors:

```bash
kubectl logs \
  deployment/azure-workload-identity-operator-controller-manager \
  --namespace "$OPERATOR_NAMESPACE" \
  --container manager \
  --tail 50
```

## What the chart installed

| Object | Where | Purpose |
| --- | --- | --- |
| Operator Deployment (2 replicas, leader elected) | Your release namespace | Reconciles the three custom resources and serves the validating webhook |
| `azure-workload-identity-operator-startup-config` ConfigMap | Your release namespace | Records the fixed Azure scope. Kept on uninstall. |
| Three CRDs | Cluster | `OIDCIssuer`, `WorkloadIdentity`, `WorkloadIdentityRecovery`. Kept on uninstall. |
| Validating webhook configuration | Cluster | Rejects invalid or conflicting custom resources |
| Azure Workload Identity webhook (2 replicas) | `microsoft-azure-workload-identity-webhook-system` | Injects tokens and Azure settings into opted-in Pods |
| Mutating webhook configuration | Cluster | Sends Pods labeled `azure.workload.identity/use: "true"` to that webhook |
| ClusterRoles and bindings | Cluster | Operator permissions. Optional helper roles for users are off by default. |

## If something is wrong

| Symptom | Likely cause |
| --- | --- |
| Operator Pods stuck in `CreateContainerConfigError` | The credentials Secret or one of its three keys is missing. Fix the Secret; the Pods start by themselves. |
| Operator Pods crash with a scope error | The Azure scope in your values differs from an earlier installation. See [Upgrade, roll back, and uninstall](../guides/upgrades-and-uninstall.md). |
| Webhook Pods stuck in `ContainerCreating` | The serving certificate Secret does not exist yet. Check the certificate provider. |
| `helm` fails with `azure.subscriptionId is immutable` | A startup ConfigMap from an earlier installation exists with different values. |

More cases are in [Troubleshooting](../operations/troubleshooting.md).

## Next step

[Publish the cluster issuer](./publish-issuer.md).
