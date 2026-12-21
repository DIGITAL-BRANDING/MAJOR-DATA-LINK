import { type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { SERVICES } from './lib/services';
import ServiceGroupPage from './pages/ServiceGroupPage';
import OtherVerificationsPage from './pages/OtherVerificationsPage';
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import SetNewPasswordPage from './pages/SetNewPasswordPage';
import RegisterPage from './pages/RegisterPage';
import DashboardPage from './pages/DashboardPage';
import BuyAirtimePage from './pages/BuyAirtimePage';
import BuyDataPage from './pages/BuyDataPage';
import ComingSoonPage from './pages/ComingSoonPage';
import PrivacyRedirect from './pages/PrivacyRedirect';
import ResultPinPage from './pages/ResultPinPage';
import ResultCheckersPage from './pages/ResultCheckersPage';
import VerificationPage from './pages/VerificationPage';
import DataVerificationPage from './pages/DataVerificationPage';
import NinModificationPage from './pages/NinModificationPage';
import BvnCrmPage from './pages/BvnCrmPage';
import VerifyAccountPage from './pages/VerifyAccountPage';
import NewspaperPublicationPage from './pages/NewspaperPublicationPage';
import BirthAttestationPage from './pages/BirthAttestationPage';
import BvnModificationPage from './pages/BvnModificationPage';
import FundWalletPage from './pages/FundWalletPage';
import PaymentCallbackPage from './pages/PaymentCallbackPage';
import DeliveriesPage from './pages/DeliveriesPage';
import ReceiptPage from './pages/ReceiptPage';
import ReferralPage from './pages/ReferralPage';
import ProfilePage from './pages/ProfilePage';
import PinSetupPage from './pages/PinSetupPage';
import PartnerDashboardPage from './pages/PartnerDashboardPage';
import PartnerApiDocsPage from './pages/PartnerApiDocsPage';
import EnterpriseApiPage from './pages/EnterpriseApiPage';
import EnterpriseRegistrationPage from './pages/EnterpriseRegistrationPage';
import JambServicesPage from './pages/JambServicesPage';
import CacServicesPage from './pages/CacServicesPage';
import TinServicesPage from './pages/TinServicesPage';
import SupportPage from './pages/SupportPage';
import ServiceHistoryPage from './pages/ServiceHistoryPage';
import WalletHistoryPage from './pages/WalletHistoryPage';
import WalletTransferPage from './pages/WalletTransferPage';
import SchoolWebsitePage from './pages/SchoolWebsitePage';
import EducationServicesPage, { ReadingMaterialsPage } from './pages/EducationServicesPage';
import ChatWidget from './components/ChatWidget';

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, isLoading, mustChangePassword, requiresLoginPinSetup, requiresTransactionPinSetup } = useAuth();
  const location = useLocation();
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-cream">
        <div className="h-8 w-8 rounded-full border-2 border-gold-500 border-t-transparent animate-spin" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  // An admin-issued temporary password (see the User resource's "Reset
  // Password" action) forces this detour before anything else in the app
  // is reachable - every other protected route goes through this same
  // check, so there's no way to navigate around it.
  if (mustChangePassword && location.pathname !== '/set-new-password') {
    return <Navigate to="/set-new-password" replace />;
  }
  if ((requiresLoginPinSetup || requiresTransactionPinSetup) && location.pathname !== '/setup-pins') {
    return <Navigate to="/setup-pins" replace />;
  }
  return <>{children}</>;
}

function LegacyVerificationRedirect() {
  const location = useLocation();
  return <Navigate to={`/data-verification${location.search}`} replace />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/partner-dashboard" element={<PartnerDashboardPage />} />
          <Route path="/enterprise-api" element={<EnterpriseApiPage />} />
          <Route path="/partner-register" element={<EnterpriseRegistrationPage />} />
          <Route path="/partner-docs" element={<PartnerApiDocsPage />} />
          <Route path="/privacy-policy" element={<PrivacyRedirect page="privacy-policy" />} />
          <Route path="/result-checkers" element={<ProtectedRoute><ResultCheckersPage /></ProtectedRoute>} />
          <Route path="/nin" element={<ProtectedRoute><VerificationPage mode="nin" initialService="by-phone" /></ProtectedRoute>} />
          <Route path="/phone" element={<ProtectedRoute><VerificationPage mode="nin" initialService="by-phone" /></ProtectedRoute>} />
          <Route path="/bvn" element={<ProtectedRoute><VerificationPage mode="bvn" initialService="slip" /></ProtectedRoute>} />
          <Route path="/bvn-license" element={<ProtectedRoute><VerificationPage mode="bvn" initialService="license-onboarding" /></ProtectedRoute>} />
          <Route path="/ipe" element={<ProtectedRoute><VerificationPage mode="nin" initialService="ipe" /></ProtectedRoute>} />
          <Route path="/validation" element={<ProtectedRoute><VerificationPage mode="nin" initialService="validation" /></ProtectedRoute>} />
          <Route path="/tracking" element={<ProtectedRoute><VerificationPage mode="nin" initialService="personalization" /></ProtectedRoute>} />
          <Route path="/bvn-ret" element={<ProtectedRoute><VerificationPage mode="bvn" initialService="retrieval" /></ProtectedRoute>} />
          <Route path="/delink" element={<ProtectedRoute><VerificationPage mode="nin" initialService="delinking" /></ProtectedRoute>} />
          <Route path="/demo" element={<ProtectedRoute><VerificationPage mode="nin" initialService="demographic" /></ProtectedRoute>} />
          <Route path="/data-verification" element={<ProtectedRoute><DataVerificationPage /></ProtectedRoute>} />
          {/* Old address (it showed an upstream provider's name in the URL). Keep it working for bookmarks and old links, but replace it in the address bar. */}
          <Route path="/techhub-verification" element={<LegacyVerificationRedirect />} />
          <Route path="/cac" element={<ProtectedRoute><CacServicesPage /></ProtectedRoute>} />
          <Route path="/cac-services" element={<ProtectedRoute><ServiceGroupPage group="cac" /></ProtectedRoute>} />
          <Route path="/tin-services" element={<ProtectedRoute><ServiceGroupPage group="tin" /></ProtectedRoute>} />
          <Route path="/other-verifications" element={<ProtectedRoute><OtherVerificationsPage /></ProtectedRoute>} />
          <Route path="/verifications" element={<ProtectedRoute><ServiceHistoryPage /></ProtectedRoute>} />
          <Route path="/bvn-modification" element={<ProtectedRoute><BvnModificationPage /></ProtectedRoute>} />
          <Route path="/bvn-crm" element={<ProtectedRoute><BvnCrmPage /></ProtectedRoute>} />
          <Route path="/verify-account" element={<ProtectedRoute><VerifyAccountPage /></ProtectedRoute>} />
          <Route path="/attestation" element={<ProtectedRoute><BirthAttestationPage /></ProtectedRoute>} />
          <Route path="/tin" element={<ProtectedRoute><TinServicesPage /></ProtectedRoute>} />
          <Route path="/newspaper" element={<ProtectedRoute><NewspaperPublicationPage /></ProtectedRoute>} />
          <Route path="/jamb-services" element={<ProtectedRoute><JambServicesPage /></ProtectedRoute>} />
          <Route path="/cac-registration" element={<ProtectedRoute><CacServicesPage /></ProtectedRoute>} />
          <Route path="/support" element={<ProtectedRoute><SupportPage /></ProtectedRoute>} />
          <Route path="/waec-result" element={<ProtectedRoute><ResultPinPage exam="WAEC" /></ProtectedRoute>} />
          <Route path="/neco-result" element={<ProtectedRoute><ResultPinPage exam="NECO" /></ProtectedRoute>} />
          <Route path="/nabteb-result" element={<ProtectedRoute><ResultPinPage exam="NABTEB" /></ProtectedRoute>} />
          <Route path="/nbais-result" element={<ProtectedRoute><ResultPinPage exam="NBAIS" /></ProtectedRoute>} />
          <Route path="/nin-services" element={<ProtectedRoute><VerificationPage mode="nin" /></ProtectedRoute>} />
          <Route path="/nin-modification" element={<ProtectedRoute><NinModificationPage /></ProtectedRoute>} />
          <Route path="/bvn-services" element={<ProtectedRoute><VerificationPage mode="bvn" /></ProtectedRoute>} />
          <Route path="/terms" element={<PrivacyRedirect page="terms" />} />
          <Route path="/fund-wallet" element={<ProtectedRoute><FundWalletPage /></ProtectedRoute>} />
          <Route path="/wallet-history" element={<ProtectedRoute><WalletHistoryPage /></ProtectedRoute>} />
          <Route path="/wallet-transfer" element={<ProtectedRoute><WalletTransferPage /></ProtectedRoute>} />
          <Route path="/school-website" element={<ProtectedRoute><SchoolWebsitePage /></ProtectedRoute>} />
          <Route path="/education-services" element={<ProtectedRoute><EducationServicesPage /></ProtectedRoute>} />
          <Route path="/education-services/waec" element={<ProtectedRoute><ReadingMaterialsPage exam="WAEC" /></ProtectedRoute>} />
          <Route path="/education-services/neco" element={<ProtectedRoute><ReadingMaterialsPage exam="NECO" /></ProtectedRoute>} />
          <Route path="/education-services/jamb" element={<ProtectedRoute><ReadingMaterialsPage exam="JAMB" /></ProtectedRoute>} />
          <Route path="/deliveries" element={<ProtectedRoute><DeliveriesPage /></ProtectedRoute>} />
          <Route path="/receipt/:id" element={<ProtectedRoute><ReceiptPage /></ProtectedRoute>} />
          <Route path="/referrals" element={<ProtectedRoute><ReferralPage /></ProtectedRoute>} />
          <Route path="/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
          <Route path="/setup-pins" element={<ProtectedRoute><PinSetupPage /></ProtectedRoute>} />
          <Route path="/payment/callback" element={<ProtectedRoute><PaymentCallbackPage /></ProtectedRoute>} />
          <Route path="/set-new-password" element={<ProtectedRoute><SetNewPasswordPage /></ProtectedRoute>} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/buy-airtime"
            element={
              <ProtectedRoute>
                <BuyAirtimePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/buy-data"
            element={
              <ProtectedRoute>
                <BuyDataPage />
              </ProtectedRoute>
            }
          />
          {/* Every service in the catalog that isn't built on the web yet
              gets a friendly "coming soon" page instead of a dead link —
              generated straight from lib/services.ts so a new service only
              ever needs to be added in one place. */}
          {SERVICES.filter((s) => !s.implemented).map((service) => (
            <Route
              key={service.route}
              path={service.route}
              element={
                <ProtectedRoute>
                  <ComingSoonPage service={service} />
                </ProtectedRoute>
              }
            />
          ))}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <ChatWidget />
      </AuthProvider>
    </BrowserRouter>
  );
}
