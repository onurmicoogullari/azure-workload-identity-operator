---
title: Install with GitOps
description: Deploy the OCI chart with Argo CD, Kustomize, or committed rendered YAML, and manage the custom resources from Git safely.
---

# Install with GitOps

The OCI Helm chart is the only installation package. GitOps tools can use it
directly, inflate it through Kustomize, or apply YAML rendered from it. The
values are the same as in [Install the operator](../getting-started/installation.md);
read that page first.

## Rules for any GitOps setup

- **Pin an exact chart version.** Upgrade by changing it in Git.
- **Keep credentials out of Git.** Deliver the operator's credentials Secret
  with your secrets controller, as a separate resource the chart only
  references. Never render or commit it.
- **Do not prune or replace the operator's retained objects.** The CRDs and the
  `azure-workload-identity-operator-startup-config` ConfigMap must survive.
  Pruning a CRD deletes every custom resource of that type. The chart marks
  these objects with `helm.sh/resource-policy: keep`. Argo CD treats that like
  `argocd.argoproj.io/sync-options: Delete=false`, so deleting the Application
  keeps them, but it does **not** stop them from being pruned during a sync.
  Keep automatic pruning off for this Application.
- **Do not use force-replace sync options** for this application.
- **Do not add name prefixes or suffixes.** The chart uses fixed cluster-wide
  names and supports one release per cluster.

The chart already annotates the startup ConfigMap with
`argocd.argoproj.io/sync-options: Prune=false,Delete=false` and sync wave `-1`.
The operator itself refuses to start if that ConfigMap is missing or differs,
so a mistake fails safely, but it still causes an outage.

## Argo CD with the OCI chart

This uses Argo CD's Helm repository style, where `repoURL` has no `oci://`
prefix and the chart name goes in `chart`. Argo CD 3.1 and later also offer a
native OCI source (`repoURL: oci://...` with `path: .`); either works.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: azure-workload-identity-operator
  namespace: openshift-gitops
spec:
  project: platform
  source:
    repoURL: ghcr.io/onurmicoogullari/charts
    chart: azure-workload-identity-operator
    targetRevision: <version>
    helm:
      valuesObject:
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
            provider: openShiftServiceCA
  destination:
    server: https://kubernetes.default.svc
    namespace: azure-workload-identity-operator-system
  syncPolicy:
    syncOptions:
      - CreateNamespace=true
      - FailOnSharedResource=true
```

The credentials Secret must exist in the destination namespace for the
operator Pods to start. Deliver it through a separate Application, or a sync
wave earlier than `0`, with your secrets controller.

If you mirror the chart to a private registry, give Argo CD read-only access
to it. Leave `manager.image.digest` unset; released charts already pin the
tested image.

## Kustomize with Helm inflation

Use this when an Argo CD Application must point at a Git directory. Argo CD
must run Kustomize with `--enable-helm`, and Kustomize must be 5.2.1 or later
for `oci://` chart repositories.

```yaml title="kustomization.yaml"
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
helmCharts:
  - name: azure-workload-identity-operator
    repo: oci://ghcr.io/onurmicoogullari/charts
    version: <version>
    releaseName: azure-workload-identity-operator
    namespace: azure-workload-identity-operator-system
    valuesFile: values.yaml
```

Set the namespace only in `helmCharts[].namespace`, which becomes the chart's
release namespace. Leave out a top-level `namespace:` field; it is not needed.
Kustomize's top-level namespace normally rewrites the namespace of every
object, and the bundled webhook must stay in
`microsoft-azure-workload-identity-webhook-system` for its certificate and CA
injection to match. Kustomize 5.8 happens to leave the chart's objects alone,
but do not rely on that across versions or when you add other resources to the
same Kustomization.

## Commit rendered YAML

When policy requires every object in Git, render from an exact chart version:

```bash
helm pull oci://ghcr.io/onurmicoogullari/charts/azure-workload-identity-operator \
  --version '<version>'

helm template azure-workload-identity-operator \
  ./azure-workload-identity-operator-<version>.tgz \
  --namespace azure-workload-identity-operator-system \
  --include-crds \
  --values ./values.yaml \
  > ./azure-workload-identity-operator.yaml
```

Re-render and review the diff on every chart or values change. Note that
`helm template` cannot look up live cluster state, so the chart's own check
that the Azure scope has not changed only runs inside the operator at startup.

## Managing the custom resources from Git

`OIDCIssuer` and `WorkloadIdentity` objects work well in Git, with two cautions:

- **Do not let the GitOps tool delete and re-create `WorkloadIdentity`
  objects.** A re-created object leads to `RecoveryRequired`. Annotate them
  with `argocd.argoproj.io/sync-options: Prune=false,Delete=false`, or disable
  pruning for the Application that holds them. See
  [Offer workload identity to application teams](./onboard-teams.md#4-protect-identities-from-accidental-re-creation).
- **Change the source in Git before procedures that edit live objects.** For
  example, the [issuer handoff](./oidc-issuer.md#hand-the-issuer-back-to-openshift)
  sets `updateServiceAccountIssuer: false`. If Git still says `true`, a sync
  turns it back on.

Ignore the `status` of the custom resources in diffs; the operator owns it.

See [Upgrade, roll back, and uninstall](./upgrades-and-uninstall.md) before
enabling automated upgrades.
