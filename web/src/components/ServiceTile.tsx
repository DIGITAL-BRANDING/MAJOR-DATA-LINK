import { Link } from 'react-router-dom';
import { SERVICES, TINT_CLASSES } from '../lib/services';

const SERVICE_IMAGES: Record<string, string> = {
  'Buy Data': '/branding/logo.png',
  'Buy Airtime': '/branding/logo.png',
  'Airtime to Cash': '/branding/logo.png',
  'Cable TV': '/branding/logo.png',
  Electricity: '/branding/logo.png',
  'NIN Phone Verification': '/branding/NIN_Phone_Verification.png',
  'Phone Multiple': '/branding/Phone Multiple.png',
  'CAC Services': '/branding/CAC Services.png',
  'BVN Verification': '/branding/BVN Verifications.png',
  'IPE Clearance (Instant)': '/branding/IPE Clearance.png',
  Validation: '/branding/Validation.png',
  Personalization: '/branding/Personalization.png',
  'BVN Retrieval': '/branding/BVN Retrieval.png',
  'Self Service Unlink': '/branding/Self Service Unlink.png',
  'NIN Modifications': '/branding/NIN Modification.png',
  'Birth Attestation': '/branding/Birth Attestation.png',
  'TIN Certificate': '/branding/TIN Certificate.png',
  'Newspaper Publication': '/branding/Demographic Serach.png',
  'Demographic Search': '/branding/Demographic Serach.png',
  'BVN Licence Creation': '/branding/BVN Verifications.png',
  'BVN Modification': '/branding/BVN Modification.png',
  'BVN CRM': '/branding/BVN CRM.png',
  'Result Checkers': '/branding/results.png',
  'JAMB Services': '/branding/Jamb.jpg',
  'School Website': '/branding/logo.png',
  'Bulk SMS': '/branding/logo.png',
  'NIN Services': '/branding/Validation.png',
  'BVN Services': '/branding/BVN Verifications.png',
  'SCUML Registration': '/branding/CAC Services.png',
};

/**
 * One dashboard / group-page tile. `image` overrides the per-label picture
 * (used so every service inside CAC Services shows the CAC seal and every TIN
 * service shows the TIN mark). `subtitle` + `detail` are only passed for tiles
 * that hold several services: "6 active services" and a short list of them.
 */
export default function ServiceTile({
  label,
  icon: Icon,
  route,
  tint,
  implemented,
  inactive,
  image,
  subtitle,
  detail,
}: (typeof SERVICES)[number] & { inactive: boolean; image?: string; subtitle?: string; detail?: string }) {
  const colors = TINT_CLASSES[tint];
  const picture = image ?? SERVICE_IMAGES[label];
  return (
    <Link
      to={route}
      className="tile-premium group relative flex min-h-40 flex-col items-center justify-center overflow-hidden rounded-2xl p-4 text-center transition duration-200 hover:-translate-y-1"
    >
      {!implemented && (
        <span className="tile-premium-badge absolute right-2 top-2 z-10 rounded-full px-2 py-1 font-body text-[9px] font-semibold uppercase tracking-wide">
          Soon
        </span>
      )}
      {implemented && inactive && (
        <span className="absolute right-2 top-2 z-10 rounded-full bg-ember-500 px-2 py-1 font-body text-[9px] font-semibold uppercase tracking-wide text-white">
          Unavailable
        </span>
      )}
      <div className={`relative z-10 h-16 w-16 overflow-hidden rounded-2xl border-2 border-white shadow-sm ${colors.bg} ${inactive ? 'opacity-50 grayscale' : ''}`}>
        {picture ? <img src={picture} alt="" className="h-full w-full object-contain p-1 transition duration-200 group-hover:scale-110" /> : <span className={`absolute inset-0 flex items-center justify-center ${colors.text}`}><Icon size={24} /></span>}
      </div>
      <span className="tile-premium-label relative z-10 mt-3 font-body text-sm font-bold leading-tight">{label}</span>
      {subtitle && <span className="relative z-10 mt-1 font-body text-[11px] font-semibold leading-tight text-[#ffe9a3]">{subtitle}</span>}
      {detail && <span className="relative z-10 mt-1 font-body text-[10px] leading-snug text-[#fff4c9]/70">{detail}</span>}
    </Link>
  );
}
