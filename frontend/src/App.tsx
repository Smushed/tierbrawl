import { Navigate, Route, Routes } from 'react-router-dom';
import { getDailySpotlight } from '../../shared/suggestions';
import { AuthModal } from './components/AuthModal';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { AuthProvider } from './lib/authContext';
import { ThemeProvider } from './lib/themeContext';
import { CreateRoomPage } from './pages/CreateRoomPage';
import { CreditsPage } from './pages/CreditsPage';
import { CustomSoloPage } from './pages/CustomSoloPage';
import { DiscordCompletePage } from './pages/DiscordCompletePage';
import { HomePage } from './pages/HomePage';
import { MyBoardsPage } from './pages/MyBoardsPage';
import { PacksPage } from './pages/PacksPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { RoomPage } from './pages/RoomPage';
import { SoloPage } from './pages/SoloPage';
import { TermsPage } from './pages/TermsPage';

function SoloIndexRedirect() {
  return <Navigate to={`/solo/${getDailySpotlight().pack.slug}`} replace />;
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <div className="app-shell">
          <Header />
          <main className="app-main">
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/create" element={<CreateRoomPage />} />
              <Route path="/packs" element={<PacksPage />} />
              <Route path="/r/:code" element={<RoomPage />} />
              <Route path="/solo" element={<SoloIndexRedirect />} />
              <Route path="/solo/custom" element={<CustomSoloPage />} />
              <Route path="/solo/:packId" element={<SoloPage />} />
              <Route path="/my-boards" element={<MyBoardsPage />} />
              <Route path="/terms" element={<TermsPage />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="/credits" element={<CreditsPage />} />
              <Route path="/auth/discord-complete" element={<DiscordCompletePage />} />
              <Route path="*" element={<HomePage />} />
            </Routes>
          </main>
          <Footer />
          <AuthModal />
        </div>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
