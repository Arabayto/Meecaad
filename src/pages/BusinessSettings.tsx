import { Settings } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { RateSettings } from '../components/RateSettings';
import { PageHeader } from '../components/ui';

/** Store / restaurant settings: this business's exchange rate (1 USD = ? SLSH). */
export function BusinessSettings() {
  const { business, businessName } = useAuth();
  return (
    <div className="module-page">
      <PageHeader icon={<Settings size={22} />} title="Settings" subtitle={`Exchange rate for ${businessName(business)}`} />
      <RateSettings business={business!} />
    </div>
  );
}
