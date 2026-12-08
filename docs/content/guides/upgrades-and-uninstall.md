---
title: Upgrade, roll back, and uninstall
description: Upgrade the chart safely, roll back, reinstall without losing state, move the release, and remove the operator for good.
---

# Upgrade, roll back, and uninstall

The chart is built so that Helm operations never silently delete identities or
change the Azure scope. Uninstalling the chart leaves your custom resources and
Azure resources in place, and a reinstall picks them up again.

## Upgrade

1. Read the release notes for every version between yours and the target.
2. Render the new version with your values and review the diff, especially CRD
   changes and cluster-scoped objects:

   ```bash
   helm template azure-workload-identity-operator \
     oci://ghcr.io/onurmicoogullari/charts/azure-workload-identity-operator \
     --version '<new-version>' \
     --namespace azure-workload-identity-operator-system \
     --values values-prod-weu-01.yaml > new.yaml
   ```

3. Upgrade with the same values file. The Azure subscription, resource group,
   and location must be identical to the first install.

   ```bash
   helm upgrade azure-workload-identity-operator \
     oci://ghcr.io/onurmicoogullari/charts/azure-workload-identity-operator \
     --version '<new-version>' \
     --namespace azure-workload-identity-operator-system \
     --values values-prod-weu-01.yaml \
     --wait
   ```

   Prefer `--values` with your committed file over `--reuse-values`, so the
   release always matches what is in Git.

4. Check both Deployments and the issuer:

   ```bash
   kubectl rollout status deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system
   kubectl rollout status deployment/azure-wi-webhook-controller-manager \
     --namespace microsoft-azure-workload-identity-webhook-system
   kubectl get oidcissuer default
   kubectl get workloadidentity --all-namespaces
   ```

The CRDs are part of the chart templates, so `helm upgrade` updates them.
Upgrades with two replicas and PodDisruptionBudgets keep both webhooks
available throughout.

## Why the Azure scope cannot change

On first install, the chart writes the subscription, resource group, and
location into the ConfigMap `azure-workload-identity-operator-startup-config`.
The ConfigMap is immutable and Helm keeps it on uninstall. Two checks then
protect it:

- `helm install` and `helm upgrade` fail with
  `azure.subscriptionId is immutable after installation` (or the same for
  resource group or location) if your values differ.
- Every operator Pod compares its configuration with the ConfigMap and exits
  before touching Azure if they differ. This also catches GitOps tools, where
  Helm cannot look at the live cluster.

If the operator could switch scope in place, existing `WorkloadIdentity`
objects would point at Azure identities in the old resource group while the
operator created new ones elsewhere. To really move to a different resource
group or subscription, plan a migration to a new installation; do not delete
the ConfigMap to get around the check.

## Roll back

```bash
helm history azure-workload-identity-operator \
  --namespace azure-workload-identity-operator-system

helm rollback azure-workload-identity-operator '<revision>' \
  --namespace azure-workload-identity-operator-system \
  --wait
```

Roll back only to a version whose CRDs understand every field you now use.
Helm restores the operator and webhook, but it does not convert objects already
stored in the cluster. If you changed the webhook certificate provider, see
[Webhook certificates](./webhook-certificates.md#switch-providers-on-an-existing-installation)
first.

## Uninstall and reinstall

`helm uninstall` removes the operator, the webhooks, and the certificate
resources. It keeps:

- the three CRDs, and therefore all `OIDCIssuer`, `WorkloadIdentity`, and
  `WorkloadIdentityRecovery` objects;
- the startup ConfigMap with the Azure scope;
- the `microsoft-azure-workload-identity-webhook-system` namespace;
- your credentials Secret; and
- every Azure resource.

```bash
helm uninstall azure-workload-identity-operator \
  --namespace azure-workload-identity-operator-system
```

While the chart is uninstalled, applications that already run keep working:
their tokens are verified against the published documents, which stay in
Azure. New Pods do not get tokens injected, and nothing repairs drift.

To reinstall, run the normal install with the same release name, namespace,
and Azure scope. Do not delete custom resources just to reinstall.

## Move the release to another namespace or name

The chart supports one release per cluster. Its cluster-scoped objects carry
Helm ownership annotations for the current release. To move to a new namespace:

1. Uninstall the old release.
2. Create the new namespace.
3. Copy the startup ConfigMap to the new namespace with identical `data`.
4. Point the retained objects at the new release:

   ```bash
   new_release=azure-workload-identity-operator
   new_namespace=<new-namespace>

   kubectl annotate --overwrite \
     crd/oidcissuers.workloadidentity.azure.micosolutions.se \
     crd/workloadidentities.workloadidentity.azure.micosolutions.se \
     crd/workloadidentityrecoveries.workloadidentity.azure.micosolutions.se \
     namespace/microsoft-azure-workload-identity-webhook-system \
     meta.helm.sh/release-name="$new_release" \
     meta.helm.sh/release-namespace="$new_namespace"

   kubectl label --overwrite \
     crd/oidcissuers.workloadidentity.azure.micosolutions.se \
     crd/workloadidentities.workloadidentity.azure.micosolutions.se \
     crd/workloadidentityrecoveries.workloadidentity.azure.micosolutions.se \
     namespace/microsoft-azure-workload-identity-webhook-system \
     app.kubernetes.io/managed-by=Helm

   kubectl annotate --overwrite --namespace "$new_namespace" \
     configmap/azure-workload-identity-operator-startup-config \
     meta.helm.sh/release-name="$new_release" \
     meta.helm.sh/release-namespace="$new_namespace"

   kubectl label --overwrite --namespace "$new_namespace" \
     configmap/azure-workload-identity-operator-startup-config \
     app.kubernetes.io/managed-by=Helm
   ```

5. Move the credentials Secret, then install the new release right away with
   the same Azure scope.
6. Check that the issuer and all identities are `Ready`.

If you moved to a new namespace and use workload identity for the operator
itself, also update the subject of its federated credential. Never combine a
namespace move with an Azure scope change.

## Remove the operator permanently

:::danger Never start with the CRDs
Deleting a CRD deletes every object of that type without going through the
validating webhook, so the issuer's in-use checks are skipped. The operator's
finalizers still run with each object's `deletionPolicy`, which may delete
Azure resources in an order you did not plan. If the operator is not running,
the CRD deletion hangs until it is.
:::

1. Decide each object's `deletionPolicy` before you start: `Delete` to remove
   the Azure resources the operator created, `Retain` to keep them.
2. Delete completed `WorkloadIdentityRecovery` objects you no longer need.
3. Delete every `WorkloadIdentity` and wait until they are gone.
4. If the operator itself signs in with workload identity, switch it back to
   its Service Principal first (see the end of
   [Manage the operator's Azure credentials](./operator-credentials.md#run-the-operator-without-a-secret)).
   After the next step its tokens no longer match its own federated
   credential, and it could not finish the Azure cleanup.
5. On OpenShift, [hand the issuer back](./oidc-issuer.md#hand-the-issuer-back-to-openshift),
   including the operator restart. On other distributions, point the API
   server back at its previous issuer and restart the operator.
6. Delete `OIDCIssuer/default` and wait until it is gone.
7. Check nothing is left:

   ```bash
   kubectl get oidcissuer,workloadidentity,workloadidentityrecovery --all-namespaces
   ```

8. Uninstall the Helm release.
9. Delete the retained objects:

   ```bash
   kubectl delete configmap azure-workload-identity-operator-startup-config \
     --namespace azure-workload-identity-operator-system
   kubectl delete crd \
     oidcissuers.workloadidentity.azure.micosolutions.se \
     workloadidentities.workloadidentity.azure.micosolutions.se \
     workloadidentityrecoveries.workloadidentity.azure.micosolutions.se
   kubectl delete namespace microsoft-azure-workload-identity-webhook-system
   ```

10. Clean up Azure: retained identities and the Storage account if you kept
   them, the resource group if it is now empty, and the operator's Service
   Principal and role assignments.
