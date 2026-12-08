---
title: Offer workload identity to application teams
description: Turn the operator into a self-service capability with namespace RBAC, naming policy, a role-assignment path, and a copyable template.
---

# Offer workload identity to application teams

Once the operator and issuer are running, application teams can create their
own Azure identities. This guide covers what the platform team sets up so that
self-service is safe: who may create what, how names are enforced, how Azure
access gets granted, and what to hand teams.

## Who owns what

| Responsibility | Owner |
| --- | --- |
| Operator installation, upgrades, Azure scope | Platform team |
| `OIDCIssuer/default` and signing-key rotation | Platform team (cluster admins) |
| `WorkloadIdentityRecovery` | Cluster admins only |
| `WorkloadIdentity` in an application namespace | Application team |
| Pod label and ServiceAccount in workloads | Application team |
| Azure role assignments for application identities | Whoever owns the target Azure resource; agree on this up front |

Never give application teams write access to `OIDCIssuer` or
`WorkloadIdentityRecovery`. Whoever can edit the issuer can make the operator
read any Secret in the cluster by name. Whoever can create a recovery can move
an Azure identity between Kubernetes objects.

## 1. Let teams create WorkloadIdentity objects

The chart can render ready-made ClusterRoles for the custom resources. They are
off by default. Enable them in your values file and upgrade:

```yaml
rbac:
  helpers:
    enabled: true
```

This adds, among others:

| ClusterRole | Grants |
| --- | --- |
| `azure-workload-identity-operator-workloadidentity-editor-role` | Create, update, delete, and read `WorkloadIdentity` |
| `azure-workload-identity-operator-workloadidentity-viewer-role` | Read `WorkloadIdentity` |

The chart binds none of them. Bind the editor role in each application
namespace with a RoleBinding, so the permission stays inside that namespace:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: workloadidentity-editors
  namespace: orders
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: azure-workload-identity-operator-workloadidentity-editor-role
subjects:
  - apiGroup: rbac.authorization.k8s.io
    kind: Group
    name: team-orders
```

If your namespace-provisioning process already grants the built-in `admin` or
`edit` role, you can add `WorkloadIdentity` to those roles once, instead of
binding per namespace, with an aggregated ClusterRole you own:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: workloadidentity-aggregate-to-edit
  labels:
    rbac.authorization.k8s.io/aggregate-to-admin: "true"
    rbac.authorization.k8s.io/aggregate-to-edit: "true"
rules:
  - apiGroups: [workloadidentity.azure.micosolutions.se]
    resources: [workloadidentities]
    verbs: [get, list, watch, create, update, patch, delete]
```

## 2. Enforce a naming convention

Azure managed identity names must be unique across the whole installation.
The operator rejects a duplicate, but only after a team has picked a name that
another team already uses. A naming convention tied to the namespace avoids
collisions and makes identities easy to trace in Azure.

The operator does not enforce a convention itself. Use your policy engine, or a
built-in `ValidatingAdmissionPolicy` (Kubernetes 1.30 and later, OpenShift 4.17
and later). This example requires names to start with
`<cluster>-<namespace>-`:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: workloadidentity-naming
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: [workloadidentity.azure.micosolutions.se]
        apiVersions: [v1alpha1]
        operations: [CREATE]
        resources: [workloadidentities]
  validations:
    - expression: >-
        object.spec.azure.userAssignedIdentityName.startsWith(
          'prod-weu-01-' + object.metadata.namespace + '-')
      messageExpression: >-
        'spec.azure.userAssignedIdentityName must start with prod-weu-01-'
        + object.metadata.namespace + '-'
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: workloadidentity-naming
spec:
  policyName: workloadidentity-naming
  validationActions: [Deny]
```

Keep the full name within 128 characters. The same mechanism can enforce
other house rules, for example that application teams may not set
`deletionPolicy: Delete`.

## 3. Decide how Azure access is granted

The operator creates identities with no Azure permissions. Someone must assign
roles on the resources each application uses. Pick one model and document it
for teams:

- **Teams own their Azure resources.** Each team assigns roles to its own
  identity, for example in the same Terraform or Bicep that creates its Key
  Vault. This scales best. The team reads the principal ID from
  `WorkloadIdentity.status.principalID`, or looks the identity up by name in
  the operator's resource group.
- **The platform team assigns roles on request.** Simple, but it puts you in
  every team's critical path.

In both cases, grant the smallest role at the narrowest scope, such as **Key
Vault Secrets User** on one vault rather than **Contributor** on a resource
group. Never grant application access to the operator's own Service Principal.

The principal ID stays the same for the life of the managed identity, so role
assignments survive operator upgrades and drift repairs.

## 4. Protect identities from accidental re-creation

This is the most important lifecycle rule to explain to teams.

With the default `deletionPolicy: Retain`, deleting a `WorkloadIdentity` keeps
the Azure managed identity and its role assignments. If the team then creates
a `WorkloadIdentity` with the same namespace and name again, it is a new
Kubernetes object with a new UID. The operator sees that the retained Azure
identity belongs to the old object and stops with `Ready=False`, reason
`RecoveryRequired`. A cluster admin must then run a
[controlled recovery](./recovery.md) before the application works again.

Common ways this happens by accident:

- a GitOps tool prunes the object and later re-creates it;
- the namespace is deleted and re-created; or
- someone runs `kubectl delete -f` and `kubectl apply -f` to "reset" things.

To avoid it:

- tell teams to treat a `WorkloadIdentity` like a database: create it once and
  leave it;
- with Argo CD, annotate it with
  `argocd.argoproj.io/sync-options: Prune=false,Delete=false`; and
- protect application namespaces from deletion in production.

If a team really wants a fresh identity, they should create a new
`WorkloadIdentity` with a new Azure name, move the workload, and delete the old
object.

## 5. Give teams a template

Publish a short page or repository template for application teams. It needs
three pieces.

```yaml title="workload-identity.yaml"
apiVersion: workloadidentity.azure.micosolutions.se/v1alpha1
kind: WorkloadIdentity
metadata:
  name: <app>
  namespace: <namespace>
  annotations:
    argocd.argoproj.io/sync-options: Prune=false,Delete=false
spec:
  azure:
    userAssignedIdentityName: prod-weu-01-<namespace>-<app>
    federatedIdentityCredentialName: kubernetes
  serviceAccount:
    name: <app>
```

```yaml title="deployment.yaml (excerpt)"
spec:
  template:
    metadata:
      labels:
        azure.workload.identity/use: "true"
    spec:
      serviceAccountName: <app>
```

And the facts teams need:

- Use `DefaultAzureCredential` from the Azure SDK. No secrets or connection
  strings.
- Check readiness with
  `kubectl get workloadidentity <app> -n <namespace>`; `READY` must be `True`.
- Get the principal ID for role assignments from `.status.principalID`.
- A `403` from Azure means the identity works but lacks a role. An
  authentication error means the Pod is missing the label or uses the wrong
  ServiceAccount.
- Do not delete and re-create the `WorkloadIdentity`.
- Who to ask for role assignments, if the platform team handles them.

## Limits to tell teams about

- One `WorkloadIdentity` per ServiceAccount per namespace.
- Azure, ServiceAccount, and credential names cannot be changed after creation.
- An existing ServiceAccount is adopted only if it has no Azure annotations
  and no ownership labels from another `WorkloadIdentity`, including a deleted
  one. Otherwise the operator reports `ServiceAccountConflict`.
- The webhook only acts when a Pod is created. Pods started before the label
  was added, or before the `WorkloadIdentity` was ready, do not have the right
  settings. Restart them.
