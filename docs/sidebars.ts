import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docs: [
    {
      type: 'category',
      label: 'Getting started',
      collapsed: false,
      items: [
        'getting-started/overview',
        'getting-started/how-it-works',
        'getting-started/plan',
        'getting-started/prepare-azure',
        'getting-started/installation',
        'getting-started/publish-issuer',
        'getting-started/quickstart',
      ],
    },
    {
      type: 'category',
      label: 'Concepts',
      items: [
        'concepts/resource-model',
        'concepts/ownership-and-lifecycle',
      ],
    },
    {
      type: 'category',
      label: 'Platform guides',
      items: [
        'guides/onboard-teams',
        'guides/workload-identity',
        'guides/oidc-issuer',
        'guides/webhook-certificates',
        'guides/operator-credentials',
        'guides/key-rotation',
        'guides/recovery',
        'guides/gitops',
        'guides/upgrades-and-uninstall',
      ],
    },
    {
      type: 'category',
      label: 'Operations',
      items: [
        'operations/troubleshooting',
        'operations/telemetry',
        'operations/permissions',
        'operations/compatibility',
      ],
    },
    {
      type: 'category',
      label: 'Architecture',
      items: [
        'architecture/overview',
        'architecture/oidc-publishing',
        'architecture/workload-identity',
        'architecture/recovery',
        'architecture/security',
        {
          type: 'category',
          label: 'Decision records',
          items: [
            'architecture/decisions/index',
            'architecture/decisions/single-azure-scope',
            'architecture/decisions/retain-by-default',
            'architecture/decisions/controlled-recovery',
          ],
        },
      ],
    },
    {
      type: 'category',
      label: 'Reference',
      items: [
        'reference/oidcissuer',
        'reference/workloadidentity',
        'reference/workloadidentityrecovery',
        'reference/status-conditions',
        'reference/helm-values',
      ],
    },
    {
      type: 'category',
      label: 'Contributing',
      items: [
        'contributing/development',
        'contributing/testing',
        'contributing/documentation',
        'contributing/releasing',
        'contributing/vulnerability-scanning',
      ],
    },
  ],
};

export default sidebars;
