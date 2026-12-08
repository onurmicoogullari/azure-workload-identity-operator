---
title: Webhook certificates
description: Choose who issues TLS certificates for the two admission webhooks, configure each option, and switch or rotate safely.
---

# Webhook certificates

The chart runs two admission webhooks. The Kubernetes API server calls both over
TLS, so each needs a serving certificate and the API server needs the CA that
signed it.

| Webhook | What it does | Service | Certificate Secret namespace |
| --- | --- | --- | --- |
| Operator webhook | Validates `OIDCIssuer`, `WorkloadIdentity`, and `WorkloadIdentityRecovery` | `azure-workload-identity-operator-webhook-service` | Helm release namespace |
| Azure Workload Identity webhook | Injects tokens into opted-in Pods | `azure-wi-webhook-webhook-service` | `microsoft-azure-workload-identity-webhook-system` |

Both webhooks **fail closed**: if the API server cannot reach one, matching
requests are rejected. A broken operator webhook blocks changes to the custom
resources. A broken mutating webhook blocks creating Pods that carry the label
`azure.workload.identity/use: "true"`. Certificates are therefore an
availability concern, not just a security one.

## Choose a provider

One value, `global.webhookCertificates.provider`, selects who issues and
renews certificates for both webhooks. The chart does not auto-detect it.

| Provider | Who issues and renews | Who puts the CA into the webhook config | Needs |
| --- | --- | --- | --- |
| `certManager` (default) | cert-manager, from a self-signed Issuer the chart creates | cert-manager CA injector | cert-manager installed |
| `openShiftServiceCA` | OpenShift service CA operator | OpenShift service CA operator | OpenShift |
| `selfManaged` | You, or your PKI tooling | Helm, from the CA you supply in values | Your own process for issuance and rotation |

Recommendation: use `openShiftServiceCA` on OpenShift, `certManager` elsewhere,
and `selfManaged` only when policy requires certificates from your own CA.

## Use cert-manager

1. Install cert-manager and wait for it to be ready.
2. Keep the default, or set it explicitly:

   ```yaml
   global:
     webhookCertificates:
       provider: certManager
   ```

3. Install or upgrade the chart.
4. Check both certificates:

   ```bash
   kubectl get certificate --namespace azure-workload-identity-operator-system
   kubectl get certificate --namespace microsoft-azure-workload-identity-webhook-system
   ```

   Both must show `READY=True`.

The Secrets are `webhook-server-cert` in the release namespace and
`azure-wi-webhook-server-cert` in the webhook namespace. cert-manager renews
them automatically and the webhooks reload them without restarting.

## Use the OpenShift service CA

1. Confirm the service CA operator is available:

   ```bash
   oc wait clusteroperator/service-ca --for=condition=Available=True --timeout=5m
   ```

2. Set the provider:

   ```yaml
   global:
     webhookCertificates:
       provider: openShiftServiceCA
   ```

3. Install or upgrade the chart.
4. Check that OpenShift created both Secrets:

   ```bash
   oc get secret webhook-server-cert-openshift \
     --namespace azure-workload-identity-operator-system
   oc get secret azure-wi-webhook-server-cert-openshift \
     --namespace microsoft-azure-workload-identity-webhook-system
   ```

The chart annotates each webhook Service so OpenShift creates a serving
certificate, and annotates each webhook configuration so OpenShift injects its
CA. OpenShift rotates both. See the
[OpenShift service serving certificate documentation](https://docs.redhat.com/en/documentation/openshift_container_platform/4.22/html/security_and_compliance/configuring-certificates#add-service-serving).

This provider does nothing on non-OpenShift clusters. The Secrets would never
appear and the webhook Pods would stay in `ContainerCreating`.

## Use self-managed certificates

"Self-managed" means you deliver the certificates. They can come from an
enterprise CA; they do not have to be self-signed.

### 1. Issue two certificates

Each certificate must cover its Service's DNS names:

| Certificate | DNS names |
| --- | --- |
| Operator webhook | `azure-workload-identity-operator-webhook-service.<release-namespace>.svc` and `azure-workload-identity-operator-webhook-service.<release-namespace>.svc.cluster.local` |
| Azure Workload Identity webhook | `azure-wi-webhook-webhook-service.microsoft-azure-workload-identity-webhook-system.svc` and `azure-wi-webhook-webhook-service.microsoft-azure-workload-identity-webhook-system.svc.cluster.local` |

You need the certificate, its private key, and the PEM CA certificate that
signed it, for each webhook. Both may share one CA.

### 2. Configure the chart

The CA bundles are multi-line PEM, so pass them with `--set-file` instead of
writing them into a values file by hand:

```bash
--set-string global.webhookCertificates.provider=selfManaged \
--set-string global.webhookCertificates.selfManaged.operator.secretName=operator-webhook-tls \
--set-file   global.webhookCertificates.selfManaged.operator.caBundle=./operator-ca.pem \
--set-string global.webhookCertificates.selfManaged.azureWorkloadIdentity.secretName=azure-wi-webhook-tls \
--set-file   global.webhookCertificates.selfManaged.azureWorkloadIdentity.caBundle=./azure-wi-ca.pem
```

Helm embeds the CA bundles in the webhook configurations, so they must be
correct at install time.

### 3. Install, then create the Secrets

The Azure Workload Identity webhook's namespace is created by the chart, so its
Secret cannot exist before the first install. Install **without** `--wait`,
using the commands from [Install the operator](../getting-started/installation.md)
plus the options above. Then create both TLS Secrets:

```bash
kubectl create secret tls operator-webhook-tls \
  --cert=./operator-tls.crt \
  --key=./operator-tls.key \
  --namespace azure-workload-identity-operator-system

kubectl create secret tls azure-wi-webhook-tls \
  --cert=./azure-wi-tls.crt \
  --key=./azure-wi-tls.key \
  --namespace microsoft-azure-workload-identity-webhook-system
```

An external controller can create them instead. The webhook Pods wait in
`ContainerCreating` until each Secret exists. Each Secret must contain
`tls.crt` and `tls.key`; if a key is missing, the Pod starts but its webhook
server fails.

### 4. Verify

```bash
kubectl rollout status deployment/azure-workload-identity-operator-controller-manager \
  --namespace azure-workload-identity-operator-system
kubectl rollout status deployment/azure-wi-webhook-controller-manager \
  --namespace microsoft-azure-workload-identity-webhook-system
```

Then run the admission check from
[Install the operator](../getting-started/installation.md#5-verify-the-installation).

### Renew a certificate from the same CA

Replace `tls.crt` and `tls.key` in the Secret. The webhook reloads the key pair
without a restart. Nothing else changes.

### Move to a new CA

Do not replace the certificate and the CA in one step. The API server would
reject requests while one side still uses the old CA. Use three steps, for one
webhook or both:

1. **Trust both CAs.** Concatenate the old and new CA PEM files and upgrade the
   release with the combined file as that webhook's `caBundle`. Check that the
   webhook configuration contains the new bundle.
2. **Switch the serving certificate.** Replace the Secret's `tls.crt` and
   `tls.key` with a certificate from the new CA. Exercise the webhook, for
   example with the admission check from the install page.
3. **Remove the old CA.** Upgrade again with only the new CA in `caBundle`.

If both webhooks share a CA, keep the old CA in both bundles until both Secrets
use certificates from the new CA.

## Switch providers on an existing installation

Switching providers changes who owns the Secrets and the CA bundles. Because
both webhooks fail closed, requests can be rejected while the change rolls
out. Pause changes to the custom resources and to opted-in Pods for the window.

1. Prepare the new provider first: install cert-manager and wait for it, confirm
   the OpenShift service CA operator is available, or create both
   self-managed Secrets.
2. Render the upgrade with `helm template` and check that each webhook
   configuration has exactly one CA source: a cert-manager annotation, an
   OpenShift annotation, or an embedded bundle.
3. Upgrade in a maintenance window. If the release uses server-side apply
   (the default for releases first installed with Helm 4; Helm 3 releases
   keep client-side apply after moving to Helm 4), add `--force-conflicts` to
   this one upgrade when leaving `certManager` or `openShiftServiceCA`. The old
   injector still owns the `caBundle` field, and server-side apply needs
   permission to take it over. Do not use the flag for routine upgrades.
4. Wait for both Deployments and run the admission check.

The OpenShift Secret names (`*-openshift`) differ from the cert-manager ones on
purpose, so the old and new controllers never write the same Secret. Do not
override them to the same name.

Rolling back has the same prerequisites as switching forward. For example,
cert-manager must be installed and ready before you roll back to a revision
that uses it.
