import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { SERVICES } from './lib/services';
const ServiceGroupPage = lazy(() => import('./pages/ServiceGroupPage'));
const OtherVerificationsPage = lazy(() => import('./pages/OtherVerificationsPage'));
const LandingPage = lazy(() => import('./pages/LandingPage'));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const SetNewPasswordPage = lazy(() => import('./pages/SetNewPasswordPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const BuyAirtimePage = lazy(() => import('./pages/BuyAirtimePage'));
const BuyDataPage = lazy(() => import('./pages/BuyDataPage'));
const ComingSoonPage = lazy(() => import('./pages/ComingSoonPage'));
const PrivacyRedirect = lazy(() => import('./pages/PrivacyRedirect'));
const ResultPinPage = lazy(() => import('./pages/ResultPinPage'));
const ResultCheckersPage = lazy(() => import('./pages/ResultCheckersPage'));
const VerificationPage = lazy(() => import('./pages/VerificationPage'));
const DataVerificationPage = lazy(() => import('./pages/DataVerificationPage'));
const NinModificationPage = lazy(() => import('./pages/NinModificationPage'));
const BvnCrmPage = lazy(() => import('./pages/BvnCrmPage'));
const VerifyAccountPage = lazy(() => import('./pages/VerifyAccountPage'));
const NewspaperPublicationPage = lazy(() => import('./pages/NewspaperPublicationPage'));
const BirthAttestationPage = lazy(() => import('./pages/BirthAttestationPage'));
const BvnModificationPage = lazy(() => import('./pages/BvnModificationPage'));
const FundWalletPage = lazy(() => import('./pages/FundWalletPage'));
const PaymentCallbackPage = lazy(() => import('./pages/PaymentCallbackPage'));
const DeliveriesPage = lazy(() => import('./pages/DeliveriesPage'));
const ReceiptPage = lazy(() => import('./pages/ReceiptPage'));
const ReferralPage = lazy(() => import('./pages/ReferralPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const PinSetupPage = lazy(() => import('./pages/PinSetupPage'));
const PartnerDashboardPage = lazy(() => import('./pages/PartnerDashboardPage'));
const PartnerApiDocsPage = lazy(() => import('./pages/PartnerApiDocsPage'));
const EnterpriseApiPage = lazy(() => import('./pages/EnterpriseApiPage'));
const EnterpriseRegistrationPage = lazy(() => import('./pages/EnterpriseRegistrationPage'));
const JambServicesPage = lazy(() => import('./pages/JambServicesPage'));
const CacServicesPage = lazy(() => import('./pages/CacServicesPage'));
const TinServicesPage = lazy(() => import('./pages/TinServicesPage'));
const SupportPage = lazy(() => import('./pages/SupportPage'));
const ServiceHistoryPage = lazy(() => import('./pages/ServiceHistoryPage'));
const WalletHistoryPage = lazy(() => import('./pages/WalletHistoryPage'));
const WalletTransferPage = lazy(() => import('./pages/WalletTransferPage'));
const SchoolWebsitePage = lazy(() => import('./pages/SchoolWebsitePage'));
const EducationServicesPage = lazy(() => import('./pages/EducationServicesPage'));
const ReadingMaterialsPage = lazy(() => import('./pages/EducationServicesPage').then((module) => ({ default: module.ReadingMaterialsPage })));
const ChatWidget = lazy(() => import('./components/ChatWidget'));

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
        <Suspense fallback={<div role="status" aria-live="polite" className="flex min-h-screen items-center justify-center bg-cream text-sm font-semibold text-ink-600">Loading K-Tech…</div>}>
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
        </Suspense>
        <Suspense fallback={null}><ChatWidget /></Suspense>
      </AuthProvider>
    </BrowserRouter>
  );
}
