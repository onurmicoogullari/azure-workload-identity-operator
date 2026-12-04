---
title: Rotate signing keys
description: Keep tokens signed by the old key valid in Azure while the cluster switches to a new service-account signing key.
---

# Rotate signing keys

When your cluster platform rotates its service-account signing key, Microsoft
Entra ID must trust both the old and the new key for a while. Tokens signed
with the old key stay in use until they expire, and Entra ID rejects any token
whose key is not in the published JWKS.

The operator handles the publishing half: it can publish an active key and a
retiring key side by side. It does not generate keys, rotate the cluster's
signer, or decide when the old key is safe to drop. Those stay with your
platform's rotation procedure.

The operator always publishes the current content of the Secrets you
reference, re-read on every refresh. That decides which procedure fits:

- If your platform puts the new key in a **new Secret**, use the
  [general procedure](#general-procedure).
- If your platform **replaces the key inside the same Secret**, as OpenShift
  does with `bound-service-account-signing-key`, the operator would drop the
  old key at its next refresh. Save a copy of the old key first, as described
  in [OpenShift](#openshift).

## OpenShift

On OpenShift, `secretRef` points at
`openshift-kube-apiserver/bound-service-account-signing-key`, and OpenShift
rotates the key in place. Keep the old public key published from a copy you
own:

1. **Before rotating, copy the current public key** into a Secret in the
   operator's namespace, so it is not mixed with Secrets that OpenShift
   manages:

   ```bash
   oc get secret bound-service-account-signing-key \
     --namespace openshift-kube-apiserver \
     -o jsonpath='{.data.service-account\.pub}' | base64 -d > old-sa.pub

   oc create secret generic service-account-signing-key-retiring \
     --namespace azure-workload-identity-operator-system \
     --from-file=service-account.pub=old-sa.pub
   ```

2. **Publish it as the retiring key**, leaving `secretRef` unchanged:

   ```yaml
   spec:
     signingKey:
       secretRef:
         namespace: openshift-kube-apiserver
         name: bound-service-account-signing-key
         key: service-account.pub
       retiringSecretRef:
         namespace: azure-workload-identity-operator-system
         name: service-account-signing-key-retiring
         key: service-account.pub
   ```

   While both Secrets hold the same key, the JWKS contains it once and the
   operator reports `Ready=True`.

3. **Rotate the signer** with Red Hat's procedure for rotating bound
   service-account signer keys.

4. **Publish the new key right away.** OpenShift replaces the key in place, so
   the cluster can start signing with the new key before the operator's next
   refresh reads it (up to five minutes by default). Tokens signed in that
   window are rejected by Entra ID until the new key is published. As soon as
   the new `kube-apiserver` revision has rolled out, restart the operator,
   which publishes the current keys on startup:

   ```bash
   oc rollout restart deployment/azure-workload-identity-operator-controller-manager \
     --namespace azure-workload-identity-operator-system
   ```

   Editing labels or annotations on the `OIDCIssuer` does not trigger a
   refresh; only spec changes do.

5. **Check** that `status.signingKeys` shows a new `Active` key and the old
   one as `Retiring`, then continue with steps 5 to 7 of the general procedure
   below.

## General procedure

1. **Get the new public key into a Secret**, using your platform's supported
   procedure, before the cluster starts signing with it.

2. **Publish both keys.** In one change, move your current `secretRef` to
   `retiringSecretRef` and point `secretRef` at the Secret with the new key.
   For example, if you followed
   [Publish the cluster issuer](../getting-started/publish-issuer.md) and put
   the new key in `service-account-signing-key-2`:

   ```yaml
   spec:
     signingKey:
       secretRef:                # new key
         namespace: kube-system
         name: service-account-signing-key-2
         key: sa.pub
       retiringSecretRef:        # previous secretRef, still published
         namespace: kube-system
         name: service-account-signing-key
         key: sa.pub
   ```

   The two references must differ. If both Secrets hold the same key, it is
   published once.

3. **Wait until both keys are published:**

   ```bash
   kubectl get oidcissuer default \
     -o jsonpath='{range .status.signingKeys[*]}{.state}{"\t"}{.algorithm}{"\t"}{.kid}{"\n"}{end}'
   ```

   ```text
   Active     RS256    <new-key-id>
   Retiring   RS256    <old-key-id>
   ```

   Also check that both `kid` values appear in
   `<issuerURL>/openid/v1/jwks`.

4. **Switch the cluster to the new key** with your platform's procedure.

5. **Confirm new tokens use the new key.** Decode the header of a fresh token
   and compare its `kid` with the `Active` key:

   ```bash
   kubectl create token default --namespace default | \
     jq -R 'split(".")[0] | gsub("-";"+") | gsub("_";"/") | @base64d | fromjson | .kid'
   ```

6. **Keep the old key published** until no token signed with it can still be
   valid. That is the longest token lifetime in your cluster, plus time for
   Entra ID to refresh its cached copy of the JWKS, plus one operator refresh
   interval. Projected tokens for Azure usually live one hour, but other
   ServiceAccount tokens in the cluster can live much longer. Check your
   platform's settings rather than guessing.

7. **Remove `retiringSecretRef`**, wait for `status.signingKeys` to show only
   the new key, then delete the old Secret.

:::danger Do not drop the old key early
If you remove the retiring key while tokens signed by it are still in use,
those applications get authentication errors from Entra ID until their tokens
are refreshed.
:::

## Timing notes

The operator reads signing-key Secrets on its refresh interval, five minutes by
default. A change to the `OIDCIssuer` spec itself is applied immediately. If
you update the content of an existing Secret instead of pointing at a new one,
allow up to one refresh interval before the JWKS reflects it.
