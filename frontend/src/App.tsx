import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { getDailySpotlight } from '../../shared/suggestions';
import { AuthModal } from './components/AuthModal';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { AuthProvider } from './lib/authContext';
import { HomePage } from './pages/HomePage';

const CreateRoomPage = lazy(() =>
  import('./pages/CreateRoomPage').then((m) => ({ default: m.CreateRoomPage }))
);
const CreditsPage = lazy(() =>
  import('./pages/CreditsPage').then((m) => ({ default: m.CreditsPage }))
);
const CustomSoloPage = lazy(() =>
  import('./pages/CustomSoloPage').then((m) => ({ default: m.CustomSoloPage }))
);
const DiscordActivityPage = lazy(() =>
  import('./pages/DiscordActivityPage').then((m) => ({ default: m.DiscordActivityPage }))
);
const DiscordCompletePage = lazy(() =>
  import('./pages/DiscordCompletePage').then((m) => ({ default: m.DiscordCompletePage }))
);
const MyBoardsPage = lazy(() =>
  import('./pages/MyBoardsPage').then((m) => ({ default: m.MyBoardsPage }))
);
const OverlayPage = lazy(() =>
  import('./pages/OverlayPage').then((m) => ({ default: m.OverlayPage }))
);
const PacksPage = lazy(() =>
  import('./pages/PacksPage').then((m) => ({ default: m.PacksPage }))
);
const PrivacyPage = lazy(() =>
  import('./pages/PrivacyPage').then((m) => ({ default: m.PrivacyPage }))
);
const RoomPage = lazy(() =>
  import('./pages/RoomPage').then((m) => ({ default: m.RoomPage }))
);
const SoloPage = lazy(() =>
  import('./pages/SoloPage').then((m) => ({ default: m.SoloPage }))
);
const TemplatePage = lazy(() =>
  import('./pages/TemplatePage').then((m) => ({ default: m.TemplatePage }))
);
const TemplatesPage = lazy(() =>
  import('./pages/TemplatesPage').then((m) => ({ default: m.TemplatesPage }))
);
const TermsPage = lazy(() =>
  import('./pages/TermsPage').then((m) => ({ default: m.TermsPage }))
);
const TwitchCompletePage = lazy(() =>
  import('./pages/TwitchCompletePage').then((m) => ({ default: m.TwitchCompletePage }))
);

function SoloIndexRedirect() {
  return <Navigate to={`/solo/${getDailySpotlight().pack.slug}`} replace />;
}

function RouteLoadingFallback() {
  return (
    <div className="container page-pad">
      <div className="loading-stage">Loading…</div>
    </div>
  );
}

function NotFoundPage() {
  const navigate = useNavigate();
  const [roomCode, setRoomCode] = useState('');

  useEffect(() => {
    document.title = 'Page Not Found | Tier Brawl';
  }, []);

  const handleJoinCode = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = roomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length === 6) {
      navigate(`/r/${cleaned}`);
    }
  };

  return (
    <div className="container page-pad">
      <div className="panel-card not-found-page">
        <span className="pill pill-stone">404</span>
        <h1>Page Not Found</h1>
        <p className="empty-copy">
          That route doesn&apos;t exist. Have a 6-character room code? Jump straight in below.
        </p>

        <form className="room-retry-form" onSubmit={handleJoinCode}>
          <label htmlFor="not-found-room-code" className="sr-only">
            Enter 6-character room code
          </label>
          <input
            id="not-found-room-code"
            type="text"
            maxLength={6}
            placeholder="ABC123"
            autoComplete="off"
            spellCheck={false}
            value={roomCode}
            onChange={(e) =>
              setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
            }
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={roomCode.trim().length !== 6}
          >
            Join Room
          </button>
        </form>

        <div className="empty-state-actions">
          <Link to="/packs" className="btn btn-secondary">
            Browse Packs
          </Link>
          <Link to="/" className="btn btn-ghost">
            Back Home
          </Link>
        </div>
      </div>
    </div>
  );
}

const ROUTE_TITLES: ReadonlyArray<[RegExp, string]> = [
  [/^\/$/, 'Tier Brawl — Blind Multiplayer Tier Lists'],
  [/^\/create$/, 'Create a Tier List | Tier Brawl'],
  [/^\/packs$/, 'Starter Packs | Tier Brawl'],
  [/^\/templates$/, 'Community Templates | Tier Brawl'],
  [/^\/tier-list\/[^/]+$/, 'Tier List Template | Tier Brawl'],
  [/^\/solo\/custom$/, 'Custom Solo Board | Tier Brawl'],
  [/^\/solo\/[^/]+$/, 'Solo vs. Crowd | Tier Brawl'],
  [/^\/r\/[^/]+\/overlay\/?$/, 'OBS Broadcast Overlay | Tier Brawl'],
  [/^\/r\/[^/]+$/, 'War Room | Tier Brawl'],
  [/^\/my-boards$/, 'My Boards | Tier Brawl'],
  [/^\/discord-activity(?:\/.*)?$/, 'Discord Activity | Tier Brawl'],
  [/^\/privacy$/, 'Privacy Policy | Tier Brawl'],
  [/^\/terms$/, 'Terms of Service | Tier Brawl'],
  [/^\/credits$/, 'Credits & Attribution | Tier Brawl'],
  [/^\/auth\/discord-complete$/, 'Discord Sign-In | Tier Brawl'],
  [/^\/auth\/twitch-complete$/, 'Twitch Sign-In | Tier Brawl'],
];

function RouteTitleFallback() {
  const { pathname } = useLocation();
  useEffect(() => {
    const matched = ROUTE_TITLES.find(([pattern]) => pattern.test(pathname));
    document.title = matched ? matched[1] : 'Page Not Found | Tier Brawl';
  }, [pathname]);
  return null;
}

function AppShellRouter() {
  const { pathname } = useLocation();
  const isOverlayRoute = /^\/r\/[^/]+\/overlay\/?$/i.test(pathname);

  if (isOverlayRoute) {
    return (
      <>
        <RouteTitleFallback />
        <Suspense fallback={null}>
          <Routes>
            <Route path="/r/:code/overlay" element={<OverlayPage />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <Header />
      <main id="main-content" className="app-main" tabIndex={-1}>
        <RouteTitleFallback />
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/create" element={<CreateRoomPage />} />
            <Route path="/packs" element={<PacksPage />} />
            <Route path="/templates" element={<TemplatesPage />} />
            <Route path="/tier-list/:slug" element={<TemplatePage />} />
            <Route path="/r/:code" element={<RoomPage />} />
            <Route path="/solo" element={<SoloIndexRedirect />} />
            <Route path="/solo/custom" element={<CustomSoloPage />} />
            <Route path="/solo/:packId" element={<SoloPage />} />
            <Route path="/my-boards" element={<MyBoardsPage />} />
            <Route path="/boards" element={<Navigate to="/my-boards" replace />} />
            <Route path="/discord-activity/*" element={<DiscordActivityPage />} />
            <Route path="/discord-activity" element={<DiscordActivityPage />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/credits" element={<CreditsPage />} />
            <Route path="/auth/discord-complete" element={<DiscordCompletePage />} />
            <Route path="/auth/twitch-complete" element={<TwitchCompletePage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </main>
      <Footer />
      <AuthModal />
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppShellRouter />
    </AuthProvider>
  );
}

export default App;
