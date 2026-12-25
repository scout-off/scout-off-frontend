import type { Metadata } from 'next';
import WaitlistClient from './WaitlistClient';

export const metadata: Metadata = {
  title: 'Coming soon in your region | ScoutOff',
  description:
    'ScoutOff is rolling out region by region. Join the waitlist and we will email you when players and scouts in your region can sign up.',
};

/**
 * "Coming soon" waitlist page (issue #640).
 *
 * Linked from the unsupported-region notice; the form posts to the
 * first-party `POST /api/waitlist` endpoint.
 */
export default function WaitlistPage() {
  return <WaitlistClient />;
}
