import Link from '@docusaurus/Link';
import styles from './styles.module.css';

const trustPath = [
  ['Kubernetes', 'ServiceAccount'],
  ['Operator', 'Reconciled intent'],
  ['OIDC', 'Discovery + JWKS'],
  ['Azure', 'Federated identity'],
];

export default function Homepage() {
  return (
    <main className={styles.home}>
      <section className={styles.hero}>
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}>Kubernetes → OIDC → Microsoft Entra ID</p>
          <h1>Identity without a client secret.</h1>
          <p className={styles.lede}>
            Give Pods on OpenShift and Kubernetes an Azure identity with no
            secrets to rotate. Install once per cluster, then let application
            teams create identities with one Kubernetes object.
          </p>
          <div className={styles.actions}>
            <Link className={styles.primaryAction} to="/getting-started/overview">
              Get started
            </Link>
            <Link className={styles.secondaryAction} to="/getting-started/how-it-works">
              How it works
            </Link>
          </div>
        </div>

        <div className={styles.trustMap} aria-label="Workload identity trust path">
          <div className={styles.mapHeader}>
            <span>Trust path</span>
            <span className={styles.mapStatus}>Reconciled</span>
          </div>
          <ol>
            {trustPath.map(([name, detail], index) => (
              <li key={name}>
                <span className={styles.node}>{String(index + 1).padStart(2, '0')}</span>
                <div>
                  <strong>{name}</strong>
                  <span>{detail}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className={styles.audiences} aria-labelledby="choose-path">
        <div className={styles.sectionLead}>
          <p className={styles.eyebrow}>Built for platform teams</p>
          <h2 id="choose-path">Set it up once. Offer it as self-service.</h2>
        </div>
        <div className={styles.paths}>
          <article>
            <span className={styles.pathNumber}>01</span>
            <div>
              <h3>Set up the cluster</h3>
              <p>
                Prepare Azure, install the chart, publish the cluster issuer,
                and prove a Pod can get an Azure token.
              </p>
              <Link to="/getting-started/plan">Plan your installation →</Link>
            </div>
          </article>
          <article>
            <span className={styles.pathNumber}>02</span>
            <div>
              <h3>Offer it to application teams</h3>
              <p>
                Grant namespace RBAC, enforce naming, agree on role assignments,
                and hand teams a template they can copy.
              </p>
              <Link to="/guides/onboard-teams">Onboard application teams →</Link>
            </div>
          </article>
        </div>
      </section>

      <section className={styles.contract} aria-labelledby="operator-contract">
        <div>
          <p className={styles.eyebrow}>The operator contract</p>
          <h2 id="operator-contract">Safe defaults. Explicit ownership.</h2>
        </div>
        <ul>
          <li>
            <strong>Retain by default</strong>
            <span>Deleting a Kubernetes object keeps its Azure identity unless you opt in to cleanup.</span>
          </li>
          <li>
            <strong>One anchored scope</strong>
            <span>Each installation manages one subscription, resource group, and location, fixed at install time.</span>
          </li>
          <li>
            <strong>No silent takeover</strong>
            <span>The operator never takes over a managed identity it did not create, and deletes only what it created.</span>
          </li>
        </ul>
      </section>

      <section className={styles.nextStep}>
        <p>New installation</p>
        <h2>From an empty resource group to a Pod with an Azure token.</h2>
        <Link to="/getting-started/plan">Plan your installation →</Link>
      </section>
    </main>
  );
}
