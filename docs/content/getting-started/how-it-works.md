---
title: How it works
description: Follow a Pod's Kubernetes token all the way to an Azure access token, and see which part the operator owns at each step.
---

import useBaseUrl from '@docusaurus/useBaseUrl';

# How it works

This page explains the trust chain behind workload identity federation and
which part of it the operator builds. You do not need it to follow the install
steps, but it makes troubleshooting much easier.

## Two separate identities

There are two unrelated authentication paths. Keeping them apart avoids giving
either one more access than it needs.

| Who authenticates | How | What it can do in Azure |
| --- | --- | --- |
| **The operator** | A Service Principal you create, usually with a client secret stored in a Kubernetes Secret | Create and update Storage accounts, managed identities, and federated credentials in one resource group |
| **Your applications** | Federated tokens, with no secret | Only what you grant each managed identity, for example reading one Key Vault |

The operator's Service Principal never needs access to application data, and
applications never see the operator's credentials. You can later switch the
operator itself to a managed identity; see
[Manage the operator's Azure credentials](../guides/operator-credentials.md).

## The token exchange, step by step

<img src={useBaseUrl('/img/diagrams/how-it-works-token-exchange.drawio.svg')} alt="Token exchange: the Kubernetes API server gives the Pod a signed token, the Pod sends it to Microsoft Entra ID, Entra ID fetches the public OIDC documents, checks the token against the federated credential, and returns an Azure access token." />

1. **Kubernetes issues a token.** Every ServiceAccount token is a signed JSON
   Web Token (JWT). Its `iss` (issuer) claim is the cluster's
   service-account issuer URL. Its `sub` (subject) claim is
   `system:serviceaccount:<namespace>:<serviceaccount>`.
2. **The Pod presents the token to Microsoft Entra ID.** The Azure SDK reads
   the token from a file and asks Entra ID for an access token for a specific
   managed identity, identified by its client ID.
3. **Entra ID finds the public keys.** It treats the token's `iss` claim as a
   URL, downloads `<issuer>/.well-known/openid-configuration`, and follows it
   to the JSON Web Key Set (JWKS) containing the cluster's public signing keys.
4. **Entra ID checks the federated credential.** The managed identity must
   have a federated identity credential whose issuer, subject, and audience
   exactly match the token. The audience is always
   `api://AzureADTokenExchange`.
5. **Entra ID returns an access token** for the managed identity. Azure then
   authorizes each API call against the roles assigned to that identity.

## What the operator builds for each step

| Step | Requirement | Built by |
| --- | --- | --- |
| 1 | The cluster signs tokens with a public issuer URL | `OIDCIssuer`. On OpenShift it sets `Authentication/cluster.spec.serviceAccountIssuer`. On other distributions you configure the API server. |
| 2 | The Pod has a token file, client ID, and tenant ID | The bundled mutating webhook, using annotations the operator writes on the ServiceAccount |
| 3 | Discovery and JWKS documents are public | `OIDCIssuer`: a Storage account, a public blob container, and two JSON documents |
| 4 | A managed identity with a matching federated credential | `WorkloadIdentity` |
| 5 | The identity has roles on the target resource | **You.** The operator never assigns application roles. |

## Where the issuer lives

The `OIDCIssuer` publishes two small JSON files to a public Azure Blob
container:

```text
https://<storage-account>.blob.core.windows.net/<container>/.well-known/openid-configuration
https://<storage-account>.blob.core.windows.net/<container>/openid/v1/jwks
```

The issuer URL is `https://<storage-account>.blob.core.windows.net/<container>`.

- The **discovery document** (`openid-configuration`) states the issuer URL,
  points to the key set with `jwks_uri`, and lists the supported signing
  algorithms.
- The **JSON Web Key Set** (`jwks`) lists the cluster's public signing keys.
  Entra ID matches a token's `kid` header to one of these keys to check its
  signature. During a key rotation the set holds both the old and the new key.

The files contain nothing secret. Anyone can read them, which is required
because Entra ID fetches them anonymously. Only principals with write access to
the Storage account can change them, which is why the operator's resource
group needs tightly controlled access: anyone who can change these documents,
or the federated credentials, can impersonate every workload identity.

The operator reads the cluster's signing key from a Secret you point it at. On
OpenShift that is the public key in
`openshift-kube-apiserver/bound-service-account-signing-key`. The operator
derives and publishes only the public part, and refreshes it every five
minutes by default.

## What happens inside a Pod

The bundled webhook only touches Pods that carry the label
`azure.workload.identity/use: "true"`. It reads the client ID and tenant ID
from annotations on the Pod's ServiceAccount, which the operator writes. At
Pod creation it adds:

- a projected ServiceAccount token volume with audience
  `api://AzureADTokenExchange`, refreshed by the kubelet; and
- the environment variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
  `AZURE_FEDERATED_TOKEN_FILE`, and `AZURE_AUTHORITY_HOST`.

The Azure SDKs' `DefaultAzureCredential` (and `WorkloadIdentityCredential`)
read those variables directly, so application code needs no
cluster-specific configuration.

## The control loop

The operator does not configure things once and forget them. Every five
minutes by default, and whenever a related Kubernetes object changes, it
re-reads the Azure and Kubernetes state and repairs drift. For example, if
someone deletes the ServiceAccount, changes the federated credential, or
removes the issuer setting on OpenShift, the operator puts it back. Status
conditions on each object report the result.

Continue with [Plan your installation](./plan.md).
