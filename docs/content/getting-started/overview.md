---
title: What the operator does
description: Learn what problem the operator solves, what it manages for you, and what stays your responsibility.
---

# What the operator does

The Azure Workload Identity Operator lets Pods in your cluster authenticate to
Azure without client secrets. You install it once per cluster. After that,
application teams request an Azure identity by creating one small Kubernetes
object, and the operator builds and maintains everything Azure needs to trust
that Pod.

## The problem it solves

Applications that call Azure (Key Vault, Storage, Service Bus, and so on) need
an Azure identity. The traditional answer is a Service Principal with a client
secret stored in a Kubernetes Secret. Those secrets expire, leak, and have to be
rotated by hand.

[Microsoft Entra Workload ID](https://learn.microsoft.com/entra/workload-id/workload-identities-overview)
removes the secret. A Pod presents the short-lived token that Kubernetes already
gives it, and Microsoft Entra ID exchanges it for an Azure access token. For
that exchange to work, several pieces must exist and agree with each other:

1. Microsoft Entra ID must be able to verify tokens from your cluster. That
   requires your cluster's public signing keys to be published at a public URL
   (an *OIDC issuer*).
2. An Azure *user-assigned managed identity* must exist for the application.
3. That identity needs a *federated identity credential* that says "trust
   tokens from this issuer for this Kubernetes ServiceAccount".
4. The Kubernetes ServiceAccount must carry the identity's client ID, and Pods
   must receive the token and Azure settings when they start.

AKS provides the issuer (step 1) and the Pod injection part of step 4 for
you. On OpenShift and other self-managed clusters,
you would otherwise build all four by hand, and keep them correct as clusters,
keys, and teams change. The operator does all four and keeps repairing them.

[How it works](./how-it-works.md) explains the token exchange step by step.

## What you get

| You create | The operator creates and maintains |
| --- | --- |
| One `OIDCIssuer` per cluster | An Azure Storage account and container that publish your cluster's OIDC discovery document and public keys. On OpenShift, it can also point the cluster's service-account issuer at that URL. |
| One `WorkloadIdentity` per application | An Azure managed identity, its federated identity credential, and a correctly annotated Kubernetes ServiceAccount. |

The Helm chart also installs Microsoft's
[Azure Workload Identity mutating webhook](https://azure.github.io/azure-workload-identity/docs/).
The webhook injects the token file and Azure environment variables into Pods
that opt in, so application code can use the standard Azure SDK
`DefaultAzureCredential` without changes.

A third resource, `WorkloadIdentityRecovery`, exists for one rare situation:
reconnecting a recreated `WorkloadIdentity` to an Azure identity that was kept
after its original object was deleted. Most installations never use it.

## A typical setup

```mermaid
flowchart LR
    subgraph platform[Platform team, once per cluster]
      install[Install Helm chart] --> issuer[Create OIDCIssuer]
    end
    subgraph app[Application team, per application]
      wi[Create WorkloadIdentity] --> role[Grant Azure roles to its principal]
      role --> pod[Run Pods with the label<br/>azure.workload.identity/use]
    end
    issuer --> wi
```

1. The platform team prepares an Azure resource group and a Service Principal
   for the operator, installs the chart, and creates the cluster's `OIDCIssuer`.
2. An application team creates a `WorkloadIdentity` in its namespace.
3. Someone with rights on the target Azure resource grants the new managed
   identity the roles the application needs, such as **Key Vault Secrets User**
   on one vault.
4. The application's Pods use the ServiceAccount and opt in with one label.

## What stays your responsibility

The operator manages identity plumbing. It deliberately does not:

- **Grant application permissions.** It never creates Azure role assignments.
  You decide what each managed identity may access.
- **Create its own Azure credentials.** You create the operator's Service
  Principal and its role assignments before installing.
- **Rotate the cluster's signing keys.** It publishes the keys your platform
  already uses, including an old and a new key during a rotation.
- **Delete Azure resources by default.** Deleting a Kubernetes object keeps its
  Azure resources unless you opt in to deletion with `deletionPolicy: Delete`.

## Safety defaults worth knowing up front

- **Azure scope is fixed at install time.** One installation manages one
  subscription, resource group, and location. You cannot change them with a
  normal `helm upgrade`.
- **Managed identities are never taken over.** The operator tags the
  identities it creates and refuses to modify or delete one whose tags show
  another owner.
- **The issuer cannot be deleted while it is in use.** The API server rejects
  the deletion while any `WorkloadIdentity` remains or the cluster still issues
  tokens with that issuer URL.

## Supported platforms

OpenShift is the primary target. The full path from install to Azure token is
tested on OpenShift. Other Kubernetes distributions work for installation and
admission but the full Azure token path is not yet tested end to end, so treat
them as a preview. Only Azure Public Cloud is supported. See
[Compatibility](../operations/compatibility.md) for details.

## Next step

Read [How it works](./how-it-works.md) to understand the trust chain, or go
straight to [Plan your installation](./plan.md).
