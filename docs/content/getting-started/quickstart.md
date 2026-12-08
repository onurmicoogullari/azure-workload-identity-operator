---
title: Connect your first workload
description: Create a WorkloadIdentity, run a Pod that gets an Azure access token without a secret, and grant the identity access to a resource.
---

import useBaseUrl from '@docusaurus/useBaseUrl';

# Connect your first workload

This page creates an Azure identity for a sample application called
`orders-api`, runs a Pod that exchanges its Kubernetes token for an Azure
access token, and shows how to grant that identity access to Azure resources.
It is the last step of the installation, and also the flow application teams
repeat for each application.

## Before you begin

- `OIDCIssuer/default` reports `Ready=True`. See
  [Publish the cluster issuer](./publish-issuer.md).
- You can create namespaces and `WorkloadIdentity` objects.

## 1. Create a WorkloadIdentity

```yaml title="workload-identity.yaml"
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: WorkloadIdentity
metadata:
  name: orders-api
  namespace: orders
spec:
  azure:
    userAssignedIdentityName: prod-weu-01-orders-api
    federatedIdentityCredentialName: kubernetes
  serviceAccount:
    name: orders-api
  deletionPolicy: Retain
```

| Field | Meaning |
| --- | --- |
| `spec.azure.userAssignedIdentityName` | Exact name of the Azure managed identity. Unique within the installation, ignoring case. Cannot change later. |
| `spec.azure.federatedIdentityCredentialName` | Name of the federated credential on that identity. Any valid name; `kubernetes` is fine. Cannot change later. |
| `spec.serviceAccount.name` | ServiceAccount the operator creates, or adopts if it exists and is not already used for Azure. Cannot change later. |
| `spec.deletionPolicy` | `Retain` (default) keeps the managed identity if you delete this object. |

```bash
kubectl create namespace orders
kubectl apply -f workload-identity.yaml
kubectl wait workloadidentity/orders-api \
  --namespace orders \
  --for=condition=Ready \
  --timeout=5m
```

Creation usually takes under a minute.

## 2. Look at what the operator created

```bash
kubectl get workloadidentity orders-api --namespace orders
```

```text
NAME         CLIENT ID                              READY   AGE
orders-api   5d3c...                                True    40s
```

The status holds the values you need later:

```bash
kubectl get workloadidentity orders-api --namespace orders \
  -o jsonpath='{"client: "}{.status.clientID}{"\nprincipal: "}{.status.principalID}{"\nsubject: "}{.status.subject}{"\n"}'
```

- `clientID` identifies the managed identity when a Pod signs in.
- `principalID` is the object you grant Azure roles to.
- `subject` is the exact token subject Azure trusts:
  `system:serviceaccount:orders:orders-api`.

The operator also created the `orders-api` ServiceAccount with these
annotations, which the webhook reads:

```bash
kubectl get serviceaccount orders-api --namespace orders -o yaml
```

```yaml
metadata:
  annotations:
    azure.workload.identity/client-id: <client ID>
    azure.workload.identity/tenant-id: <tenant ID>
  labels:
    azure.workload.identity/use: "true"
```

In Azure, the resource group now contains a managed identity named
`prod-weu-01-orders-api` with a federated credential named `kubernetes`:

```bash
az identity federated-credential list \
  --identity-name prod-weu-01-orders-api \
  --resource-group "$AZURE_RESOURCE_GROUP" \
  --query '[].{issuer:issuer, subject:subject, audiences:audiences}'
```

## 3. Run a Pod that gets an Azure token

Two things make a Pod use the identity: it runs as the ServiceAccount, and it
carries the label `azure.workload.identity/use: "true"`. The label must be on
the Pod itself; the ServiceAccount label alone is not enough.

This test Pod signs in with the Azure CLI and requests a token for Azure
Resource Manager. A token request needs no role assignment, so this proves the
federation works before you grant any access:

```yaml title="token-check.yaml"
apiVersion: v1
kind: Pod
metadata:
  name: token-check
  namespace: orders
  labels:
    azure.workload.identity/use: "true"
spec:
  serviceAccountName: orders-api
  restartPolicy: Never
  containers:
    - name: azure-cli
      image: mcr.microsoft.com/azure-cli:2.88.0@sha256:23b520868509add054d385d90dc3fc5268f10a2f58947a994e30babe938e31ae
      env:
        - name: AZURE_CONFIG_DIR
          value: /tmp/.azure
      command:
        - /bin/sh
        - -c
        - |
          set -eu
          az login --service-principal \
            --username "$AZURE_CLIENT_ID" \
            --tenant "$AZURE_TENANT_ID" \
            --federated-token "$(cat "$AZURE_FEDERATED_TOKEN_FILE")" \
            --allow-no-subscriptions \
            --output none
          az account get-access-token \
            --resource https://management.azure.com/ \
            --output none
          echo 'Successfully acquired an Azure access token'
```

```bash
kubectl apply -f token-check.yaml
kubectl wait pod/token-check --namespace orders \
  --for=jsonpath='{.status.phase}'=Succeeded --timeout=3m
kubectl logs pod/token-check --namespace orders
```

Expected:

```text
Successfully acquired an Azure access token
```

The script never prints the token. Do not log access tokens in real workloads.

If the Pod fails, check that the webhook injected the token:

```bash
kubectl get pod token-check --namespace orders \
  -o jsonpath='{range .spec.containers[0].env[*]}{.name}{"\n"}{end}'
```

The list must include `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and
`AZURE_FEDERATED_TOKEN_FILE`. If they are missing, see
[Pods are not mutated](../operations/troubleshooting.md#pods-are-not-mutated).

Clean up the test Pod:

```bash
kubectl delete pod token-check --namespace orders
```

## 4. Grant the identity access to Azure resources

The operator never grants application permissions. Assign roles to the
principal ID at the narrowest scope the application needs. For example, to let
`orders-api` read secrets from one Key Vault that uses Azure RBAC:

```bash
principal_id="$(kubectl get workloadidentity orders-api --namespace orders \
  -o jsonpath='{.status.principalID}')"

az role assignment create \
  --assignee-object-id "$principal_id" \
  --assignee-principal-type ServicePrincipal \
  --role 'Key Vault Secrets User' \
  --scope "$(az keyvault show --name '<vault-name>' --query id --output tsv)"
```

Role assignments can take a few minutes to take effect. Until then, the
application gets tokens but Azure returns `403` on data calls.

## 5. Use the identity in a real application

In your Deployment, set the ServiceAccount and add the label to the Pod
template:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders-api
  namespace: orders
spec:
  selector:
    matchLabels:
      app: orders-api
  template:
    metadata:
      labels:
        app: orders-api
        azure.workload.identity/use: "true"
    spec:
      serviceAccountName: orders-api
      containers:
        - name: orders-api
          image: <your-image>
```

In code, use the Azure SDK's `DefaultAzureCredential` (or
`WorkloadIdentityCredential`) with no arguments. It reads the injected
environment variables and refreshes tokens on its own. No connection strings or
client secrets are needed.

The webhook only mutates Pods when they are created. After adding the label to
an existing Deployment, the rollout replaces the Pods and they pick it up.

## What you have now

<img src={useBaseUrl('/img/diagrams/quickstart-orders-api.drawio.svg')} alt="In namespace orders, the WorkloadIdentity orders-api creates the ServiceAccount orders-api and the managed identity prod-weu-01-orders-api with its federated credential. The Pod runs as the ServiceAccount, the credential trusts its tokens, and you assign the identity a role on Key Vault." />

## Next steps

- Let application teams do this themselves:
  [Offer workload identity to application teams](../guides/onboard-teams.md).
- Learn the full lifecycle of an identity:
  [Manage workload identities](../guides/workload-identity.md).
- Set up monitoring: [Monitoring](../operations/telemetry.md).
