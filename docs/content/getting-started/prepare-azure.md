---
title: Prepare Azure
description: Create the resource group, the operator's Service Principal, and its two role assignments with the Azure CLI.
---

# Prepare Azure

Before installing, create three things in Azure:

1. a dedicated resource group the operator will manage;
2. a Service Principal the operator signs in as; and
3. two role assignments that let it manage that resource group.

The operator cannot do any of this itself. It never creates role assignments,
so it cannot grant itself access.

## Before you begin

Sign in with an account that can create app registrations in Microsoft Entra ID
and role assignments on the subscription or resource group:

```bash
az login
```

Set variables from your [planning worksheet](./plan.md#worksheet). The
commands on this and the next pages use them:

```bash
export AZURE_TENANT_ID='<tenant-id>'
export AZURE_SUBSCRIPTION_ID='<subscription-id>'
export AZURE_RESOURCE_GROUP='rg-workload-identity-prod-weu-01'
export AZURE_LOCATION='westeurope'
export OPERATOR_APP_NAME='azure-workload-identity-operator-prod-weu-01'

az account set --subscription "$AZURE_SUBSCRIPTION_ID"
```

## 1. Create the resource group

The operator's role only covers the resource group, so it cannot register
Azure resource providers. Make sure the two it uses are registered in the
subscription. This is a no-op if they already are:

```bash
for provider in Microsoft.Storage Microsoft.ManagedIdentity; do
  az provider register --namespace "$provider" --wait
done
```

Then create the group:

```bash
az group create \
  --name "$AZURE_RESOURCE_GROUP" \
  --location "$AZURE_LOCATION" \
  --output none

AZURE_RESOURCE_GROUP_ID="$(
  az group show --name "$AZURE_RESOURCE_GROUP" --query id --output tsv
)"
```

Leave the group empty. The operator creates the issuer's Storage account and
every managed identity inside it. If your tenant uses Azure Policy to block
public Storage accounts, arrange the exemption for this group now; see
[Plan your installation](./plan.md#azure). Do not place other Storage accounts here,
because the blob-write role you assign below applies to all of them.

## 2. Create the operator's Service Principal

Create an app registration, its Service Principal, and a client secret:

```bash
OPERATOR_CLIENT_ID="$(
  az ad app create --display-name "$OPERATOR_APP_NAME" --query appId --output tsv
)"

az ad sp create --id "$OPERATOR_CLIENT_ID" --output none

OPERATOR_PRINCIPAL_ID="$(
  az ad sp show --id "$OPERATOR_CLIENT_ID" --query id --output tsv
)"

OPERATOR_CLIENT_SECRET="$(
  az ad app credential reset \
    --id "$OPERATOR_CLIENT_ID" \
    --display-name operator \
    --years 1 \
    --query password \
    --output tsv
)"
```

Keep this shell open. The next page uses `OPERATOR_CLIENT_ID` and
`OPERATOR_CLIENT_SECRET` to create the Kubernetes Secret. The client secret is
shown only once; Azure cannot display it again.

For production, store the secret where your secrets controller reads from, for
example an Azure Key Vault that External Secrets Operator syncs into the
cluster:

```bash
printf '%s' "$OPERATOR_CLIENT_SECRET" | \
  az keyvault secret set \
    --vault-name '<platform-key-vault>' \
    --name azure-workload-identity-operator-client-secret \
    --file /dev/stdin \
    --output none
```

:::tip Plan for secret expiry
The secret expires after one year. Add a reminder or alert, and follow
[Manage the operator's Azure credentials](../guides/operator-credentials.md)
to rotate it, or to replace it with a managed identity later.
:::

## 3. Assign the operator's roles

The operator needs two built-in roles on the resource group:

| Role | Why |
| --- | --- |
| **Contributor** | Create, update, and (only when you opt in) delete the Storage account and managed identities, including federated credentials and tags. |
| **Storage Blob Data Contributor** | Upload the OIDC discovery and JWKS documents. The Storage account disables shared-key access, so uploads authenticate with Entra ID and need this data-plane role. |

```bash
for role in 'Contributor' 'Storage Blob Data Contributor'; do
  az role assignment create \
    --assignee-object-id "$OPERATOR_PRINCIPAL_ID" \
    --assignee-principal-type ServicePrincipal \
    --role "$role" \
    --scope "$AZURE_RESOURCE_GROUP_ID" \
    --output none
done
```

A newly created Service Principal can take a minute to become visible to Azure
RBAC. If the command fails with `PrincipalNotFound`, wait a moment and run it
again.

The operator does not need **Owner**, **User Access Administrator**, or any
role that can create role assignments. If your organization requires custom
roles instead of **Contributor**, see [Permissions](../operations/permissions.md)
for the exact operations.

## Verify

```bash
az role assignment list \
  --assignee "$OPERATOR_PRINCIPAL_ID" \
  --scope "$AZURE_RESOURCE_GROUP_ID" \
  --query '[].roleDefinitionName' \
  --output tsv
```

Expected output, in any order:

```text
Contributor
Storage Blob Data Contributor
```

## If you cannot create the resource group in advance

The operator can create the resource group itself. It then needs both roles at
subscription scope, which gives it blob access to every Storage account in the
subscription. If that is too broad, use a staged setup: assign only
**Contributor** at subscription scope, install, create the `OIDCIssuer`, wait
for the operator to create the Storage account, then assign **Storage Blob Data
Contributor** on that account. The issuer reports `Ready=False` until the role
takes effect, then continues by itself. The pre-created resource group is
simpler and narrower, so prefer it.

## Next step

[Install the operator](./installation.md).
