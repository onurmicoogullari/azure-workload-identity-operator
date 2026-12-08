---
title: Manage the operator's Azure credentials
description: Rotate the operator's client secret, or move the operator itself to a secretless managed identity.
---

# Manage the operator's Azure credentials

The operator signs in to Azure with the Azure SDK's `DefaultAzureCredential`.
It tries, in order, a Service Principal from environment variables, workload
identity, and managed identity. Out of the box you give it a Service Principal
client secret through a Kubernetes Secret. This page covers rotating that
secret and replacing it with a secretless identity.

These are the operator's own credentials. They are unrelated to the identities
the operator creates for applications.

## Rotate the client secret

Client secrets expire, one year after creation if you followed
[Prepare Azure](../getting-started/prepare-azure.md). Rotate before expiry. An
expired secret does not stop running applications from getting tokens, but the
operator stops reconciling: new identities stay not ready and drift is no
longer repaired.

1. Add a new secret to the app registration, keeping the old one valid:

   ```bash
   OPERATOR_CLIENT_SECRET="$(
     az ad app credential reset \
       --id '<operator-client-id>' \
       --display-name "operator-$(date +%Y%m%d)" \
       --append \
       --years 1 \
       --query password \
       --output tsv
   )"
   ```

2. Update the Kubernetes Secret. With a secrets controller, update the source
   (for example the Key Vault secret) and let it sync. By hand:

   ```bash
   printf '%s' "$OPERATOR_CLIENT_SECRET" | \
     kubectl create secret generic azure-workload-identity-operator-azure-credentials \
       --namespace azure-workload-identity-operator-system \
       --from-literal=AZURE_CLIENT_ID='<operator-client-id>' \
       --from-literal=AZURE_TENANT_ID='<tenant-id>' \
       --from-file=AZURE_CLIENT_SECRET=/dev/stdin \
       --dry-run=client -o yaml | \
     kubectl apply -f -
   unset OPERATOR_CLIENT_SECRET
   ```

3. Restart the operator. It reads the Secret into environment variables at
   start, so a changed Secret has no effect until the Pods restart. With two
   replicas, a rolling restart causes no gap in reconciliation beyond a
   leader change:

   ```bash
   kubectl rollout restart deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system
   kubectl rollout status deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system
   ```

4. Confirm the operator still reconciles. Change nothing, and wait for the
   next refresh (five minutes by default), then check that `READY` is still
   `True` and the log has no authentication errors:

   ```bash
   kubectl get oidcissuer default
   kubectl logs deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system --container manager --since 10m | \
     grep -i -E 'error|denied|unauthorized' || echo 'no errors'
   ```

5. Delete the old secret from the app registration:

   ```bash
   az ad app credential list --id '<operator-client-id>' \
     --query '[].{name:displayName, keyId:keyId, end:endDateTime}' --output table
   az ad app credential delete --id '<operator-client-id>' --key-id '<old-key-id>'
   ```

## Run the operator without a secret

Once the issuer works, the operator can authenticate with workload identity
like any application, using a managed identity you create by hand. This removes
the last long-lived secret.

:::warning Circular dependency
With this setup, the operator's own sign-in depends on the issuer it
publishes. If the issuer documents become unreachable or wrong, or the cluster
stops using the issuer (for example during a decommission), the operator
cannot sign in to Azure to repair or clean up. Keep the Service Principal and a way to
recreate its Secret available as a break-glass path.
:::

The operator's ServiceAccount is
`azure-workload-identity-operator-controller-manager` in the release namespace.

1. Create a managed identity for the operator in a resource group **other
   than** the one the operator manages (here called
   `<platform-resource-group>`), so it is never confused with identities the
   operator manages:

   ```bash
   az identity create \
     --name id-azure-workload-identity-operator \
     --resource-group '<platform-resource-group>' \
     --output none

   OPERATOR_MI_CLIENT_ID="$(
     az identity show \
       --name id-azure-workload-identity-operator \
       --resource-group '<platform-resource-group>' \
       --query clientId \
       --output tsv
   )"
   OPERATOR_MI_PRINCIPAL_ID="$(
     az identity show \
       --name id-azure-workload-identity-operator \
       --resource-group '<platform-resource-group>' \
       --query principalId \
       --output tsv
   )"
   ```

2. Trust the operator's ServiceAccount:

   ```bash
   az identity federated-credential create \
     --name kubernetes \
     --identity-name id-azure-workload-identity-operator \
     --resource-group '<platform-resource-group>' \
     --issuer "$(kubectl get oidcissuer default -o jsonpath='{.status.issuerURL}')" \
     --subject system:serviceaccount:azure-workload-identity-operator-system:azure-workload-identity-operator-controller-manager \
     --audiences api://AzureADTokenExchange
   ```

3. Give the managed identity the same two roles as the Service Principal, on
   the resource group the operator manages (`$AZURE_RESOURCE_GROUP` from
   [Prepare Azure](../getting-started/prepare-azure.md)):

   ```bash
   for role in 'Contributor' 'Storage Blob Data Contributor'; do
     az role assignment create \
       --assignee-object-id "$OPERATOR_MI_PRINCIPAL_ID" \
       --assignee-principal-type ServicePrincipal \
       --role "$role" \
       --scope "$(az group show --name "$AZURE_RESOURCE_GROUP" --query id --output tsv)" \
       --output none
   done
   ```

4. In your values file, remove the `azure.credentials` block, keep the rest of
   the `azure` block unchanged, and add the annotation and Pod label. Edit the
   file itself rather than adding an extra values file on top of it:

   ```yaml
   azure:
     tenantId: '<tenant-id>'
     subscriptionId: '<subscription-id>'
     resourceGroupName: rg-workload-identity-prod-weu-01
     location: westeurope
     # no credentials block
   serviceAccount:
     annotations:
       azure.workload.identity/client-id: '<OPERATOR_MI_CLIENT_ID>'
   manager:
     podLabels:
       azure.workload.identity/use: "true"
   ```

5. Upgrade with the full values file. Do not use `--reuse-values`, because it
   would keep the old `azure.credentials` setting:

   ```bash
   helm upgrade azure-workload-identity-operator \
     oci://ghcr.io/onurmicoogullari/charts/azure-workload-identity-operator \
     --version "$CHART_VERSION" \
     --namespace azure-workload-identity-operator-system \
     --values values-prod-weu-01.yaml \
     --wait
   ```

6. Verify that the Pods got the injected token and that reconciliation works,
   as in step 4 of the rotation procedure above:

   ```bash
   kubectl get pod --namespace azure-workload-identity-operator-system \
     -l control-plane=controller-manager \
     -o jsonpath='{range .items[*]}{.metadata.name}{": "}{range .spec.containers[0].env[*]}{.name}{" "}{end}{"\n"}{end}' | \
     grep AZURE_FEDERATED_TOKEN_FILE
   ```

7. Delete the old credentials Secret. Remove the Service Principal's client
   secret, or keep the app registration without a secret as your break-glass
   identity.

To go back, restore `azure.credentials` in the values file, recreate the
Secret, and upgrade again.
