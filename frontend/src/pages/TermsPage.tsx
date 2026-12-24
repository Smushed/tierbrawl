import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import '../styles/legal.css';

export function TermsPage() {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Terms of Service | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  return (
    <div className="container page-pad legal-page">
      <h1 className="page-title">Tier Brawl Terms of Service</h1>
      <p className="legal-updated">Effective Date: December 23, 2026</p>

      <article className="panel-card legal-prose">
        <h2>1. What Tier Brawl Is</h2>
        <p>
          Tier Brawl is a free multiplayer blind tier-list and consensus reveal web application.
          Both guests (zero signup) and signed-in users can host and join rooms with curated packs
          or custom items, ranking contenders simultaneously in secret before revealing the
          averaged consensus board and superlatives. Signing in with Google, Twitch, or Discord is
          optional
          and unlocks saved My Boards and higher custom photo upload limits.
        </p>

        <h2>2. Eligibility (13+ Minimum Age)</h2>
        <p>
          You must be at least 13 years old to use Tier Brawl or create an account. If you believe
          someone under 13 has provided personal information to the service, contact{' '}
          <a href="mailto:privacy@tierbrawl.com">privacy@tierbrawl.com</a> so we can remove it.
        </p>

        <h2>3. Privacy &amp; No Data Sales</h2>
        <p>
          Tier Brawl runs zero third-party display ads and never sells or brokers personal data.
          Please read our <Link to="/privacy">Privacy Policy</Link> for full details on cookies,
          retention, and instant self-service account deletion.
        </p>

        <h2>4. Community Conduct &amp; Acceptable Use</h2>
        <ul>
          <li>
            You are responsible for keeping your Google, Twitch, or Discord login credentials secure.
          </li>
          <li>
            Do not harass, threaten, impersonate, or dox other players, and do not submit hateful,
            illegal, explicit, malware-laced, or defamatory room titles, display names, or images.
          </li>
          <li>
            Do not scrape, flood, bypass rate limits or blind-phase confidentiality, or disrupt Tier
            Brawl servers.
          </li>
          <li>
            We reserve the right to lock or remove rooms, revoke access, or suspend accounts that
            violate these rules.
          </li>
        </ul>

        <h2>5. User-Created Boards &amp; Content License</h2>
        <p>
          You retain ownership of custom item lists and images you create. By submitting room
          topics, items, tier rankings, reaction chirps, or fan votes, you grant Tier Brawl a
          limited, royalty-free, non-exclusive license to host, display, and process that content
          solely to operate the game, compute room consensus, and update anonymous aggregate global
          crowd scores. We never sell or license your data to third-party data brokers.
        </p>

        <h2>6. DMCA &amp; Copyright Takedown Notices</h2>
        <p>
          If you believe user-submitted content on Tier Brawl infringes your copyright, please email{' '}
          <a href="mailto:privacy@tierbrawl.com">privacy@tierbrawl.com</a> with a description of the
          work, the room URL or location of the material, your contact details, and a good-faith
          statement of authorization so we can promptly review and remove it. Full licensing credits
          for starter pack artwork live on our <Link to="/credits">Image Credits</Link> page.
        </p>

        <h2>7. Disclaimer &amp; Limitation of Liability</h2>
        <p>
          Tier Brawl is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; without
          warranties of uninterrupted uptime or permanent storage of casual game rooms. To the
          maximum extent permitted by law, Tier Brawl and its operators are not liable for indirect,
          incidental, or consequential damages arising from your use of the service.
        </p>

        <h2>8. Contact</h2>
        <p>
          Questions, copyright notices, or legal inquiries:{' '}
          <a href="mailto:privacy@tierbrawl.com">privacy@tierbrawl.com</a>.
        </p>
      </article>
    </div>
  );
}
