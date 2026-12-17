import {
  RegionWaitlistStore,
  normalizeWaitlistEmail,
  normalizeWaitlistRegion,
} from '@/lib/regionWaitlistStore';

describe('RegionWaitlistStore', () => {
  beforeEach(() => {
    RegionWaitlistStore.resetInstance();
  });

  afterEach(() => {
    RegionWaitlistStore.resetInstance();
  });

  it('records a new signup and reports it as created', () => {
    const store = RegionWaitlistStore.getInstance();
    const { entry, created } = store.add('Player@Example.com', 'Nigeria');

    expect(created).toBe(true);
    expect(entry.email).toBe('player@example.com');
    expect(entry.region).toBe('nigeria');
    expect(entry.createdAt).toBeGreaterThan(0);
    expect(store.count()).toBe(1);
  });

  it('treats a repeat signup for the same email + region as a no-op', () => {
    const store = RegionWaitlistStore.getInstance();
    const first = store.add('player@example.com', 'Nigeria');
    const second = store.add('  PLAYER@example.com ', ' nigeria ');

    expect(second.created).toBe(false);
    expect(second.entry.id).toBe(first.entry.id);
    expect(store.count()).toBe(1);
  });

  it('allows the same email to register interest in several regions', () => {
    const store = RegionWaitlistStore.getInstance();
    store.add('player@example.com', 'Nigeria');
    store.add('player@example.com', 'Kenya');

    expect(store.count()).toBe(2);
    expect(store.count('nigeria')).toBe(1);
    expect(store.count('kenya')).toBe(1);
  });

  it('normalizes emails and regions', () => {
    expect(normalizeWaitlistEmail('  A@B.COM ')).toBe('a@b.com');
    expect(normalizeWaitlistRegion('  South Africa ')).toBe('south africa');
  });
});
