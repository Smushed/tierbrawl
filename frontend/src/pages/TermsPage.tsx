import { Link } from 'react-router-dom';

export function TermsPage() {
  return (
    <div className="container page-pad legal-page">
      <span className="eyebrow-tag">PLAIN-ENGLISH TERMS OF SERVICE</span>
      <h1 className="page-title">Tier Brawl Terms of Service</h1>
      <p className="legal-updated">Effective Date: November 28, 2026</p>

      <article className="panel-card legal-prose">
        <h2>1. What Tier Brawl Is</h2>
        <p>
          Tier Brawl is a free, ad-supported multiplayer blind tier-list and consensus reveal web
          application. Signed-in hosts can create rooms with curated packs or custom items; invited
          guests can join with a nickname and rank items simultaneously in secret before the room
          reveals its averaged consensus board and superlatives.
        </p>

        <h2>2. Free Ad-Supported &amp; Commercial Digital Media Model</h2>
        <p>
          We operate Tier Brawl as a free consumer digital media platform supported by display
          advertising (including Google AdSense when enabled), sponsorships, email and partner
          marketing, audience analytics, and commercial data licensing or sales of aggregated and
          audience-matched activity data as described transparently in our{' '}
          <Link to="/privacy">Privacy Policy</Link>. You can opt out of data sales or sharing at any
          time via our CCPA/CPRA toggle or browser Global Privacy Control (GPC) signal.
        </p>

        <h2>3. Accounts, Guest Sessions &amp; Acceptable Use</h2>
        <ul>
          <li>
            You are responsible for keeping your login credentials secure across Google or Discord
            sign-in.
          </li>
          <li>
            Do not upload illegal, hateful, harassing, defamatory, malware-laced, or copyright-infringing
            content, and do not attempt to scrape, rate-abuse, bypass blind-phase protections, or
            disrupt Tier Brawl servers.
          </li>
          <li>
            We reserve the right to remove rooms, block abusive IP addresses, or suspend accounts
            that violate these rules.
          </li>
        </ul>

        <h2>4. User-Created Boards &amp; License</h2>
        <p>
          You retain ownership of custom item lists and images you create. By submitting topics,
          tier rankings, reaction chirps, fan votes, or public boards to Tier Brawl, you grant us a
          worldwide, royalty-free, transferable license to host, display, compute consensus and
          global crowd statistics from, share, analyze, and commercially license or monetize that
          activity data in accordance with our <Link to="/privacy">Privacy Policy</Link>.
        </p>

        <h2>5. Disclaimer &amp; Limitation of Liability</h2>
        <p>
          Tier Brawl is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; without warranties
          of uninterrupted uptime or permanent storage of casual game rooms. To the maximum extent
          permitted by law, Tier Brawl and its operators are not liable for indirect, incidental, or
          consequential damages arising from your use of the service.
        </p>

        <h2>6. Image Credits &amp; Contact</h2>
        <p>
          Full open-license Wikimedia Commons attributions and first-party artwork credits for all
          starter pack tiles are published on our <Link to="/credits">Image Credits</Link> page.
          Questions, copyright notices, or legal inquiries:{' '}
          <a href="mailto:smushedcode@gmail.com">smushedcode@gmail.com</a>.
        </p>
      </article>
    </div>
  );
}
