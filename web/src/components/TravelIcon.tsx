// Line icons for travel (drawn, never emoji): a flight, a train, a bus, a ferry, a rental car, a hotel.
import type { ReactElement } from 'react';
import type { TravelMode } from '../lib/travel';

export type IconKind = 'flight' | 'train' | 'bus' | 'ferry' | 'car' | 'hotel';
export const iconOf = (m: TravelMode): IconKind => (m === 'car-pickup' || m === 'car-return' ? 'car' : m === 'check-in' || m === 'check-out' ? 'hotel' : m);
export const TRAVEL_COLOR: Record<IconKind, string> = { flight: '#3aa0ff', train: '#34c38f', bus: '#2bb3a8', ferry: '#4cc3e6', car: '#f2a33a', hotel: '#a68bff' };
export const TRAVEL_NAME: Record<IconKind, string> = { flight: 'Flight', train: 'Train', bus: 'Bus', ferry: 'Ferry', car: 'Car rental', hotel: 'Hotel' };

const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const PATHS: Record<IconKind, ReactElement> = {
  flight: <path d="M2 9.5 14 5.5c.8-.3 1.3.6.7 1.1L11 9.5l.5 4.5-1.3.6-2-3.8-3.2 1.8.1 1.6-1 .5-.8-2.3L1.2 11l.3-1z" fill="currentColor" />,
  train: <><rect x="3.5" y="1.5" width="9" height="10" rx="2.5" {...S} /><path d="M3.5 7h9M5.5 14.5l1.5-3M10.5 14.5l-1.5-3" {...S} /><circle cx="6" cy="9.3" r=".9" fill="currentColor" /><circle cx="10" cy="9.3" r=".9" fill="currentColor" /></>,
  bus: <><rect x="2.5" y="1.5" width="11" height="11" rx="2" {...S} /><path d="M2.5 7.5h11M4.5 12.5v2M11.5 12.5v2" {...S} /><circle cx="5" cy="10" r=".9" fill="currentColor" /><circle cx="11" cy="10" r=".9" fill="currentColor" /></>,
  ferry: <path d="M1.5 10.5h13l-2 3.5h-9zM4 10.5V7h8v3.5M7 7V4h3v3" {...S} />,
  car: <><path d="M2 11V8.5L3.5 4.5h9L14 8.5V11zM2 8.5h12" {...S} /><circle cx="4.8" cy="11.8" r="1.4" fill="currentColor" /><circle cx="11.2" cy="11.8" r="1.4" fill="currentColor" /></>,
  hotel: <><path d="M1.5 3v10.5M1.5 10h13v3.5M14.5 10V7.5a2 2 0 0 0-2-2H7v4.5" {...S} /><circle cx="4.2" cy="7.6" r="1.4" fill="currentColor" /></>,
};

export function TravelIcon({ kind, size = 12, className }: { kind: IconKind; size?: number; className?: string }) {
  return (
    <svg className={className ?? 'travel-ic'} width={size} height={size} viewBox="0 0 16 16" aria-hidden style={{ flex: 'none', verticalAlign: '-0.12em' }}>
      {PATHS[kind]}
    </svg>
  );
}
