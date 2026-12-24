// Scheduling links: the cases found by the v0.20.11 code review.
import { describe, expect, it } from 'vitest';
import { heat } from './booking';
import { relayFilter } from './relays';
import { goneBookings } from './schedwire';

describe('a relay’s own copy of a subscription’s filter', () => {
  const now = 1_800_000_000;
  it('one relay moving its “since” doesn’t move the others’', () => {
    const base = { kinds: [1], '#d': ['x'] };
    const a = relayFilter(base, () => now), b = relayFilter(base, () => now);
    a.since = now - 10;
    expect(b.since).toBeUndefined();
    expect(base).not.toHaveProperty('since');
  });
  it('a message dated in the future can’t push “since” past a day before now (nothing later is then missed)', () => {
    const f = relayFilter({ kinds: [1] }, () => now);
    f.since = now + 10 * 365 * 86_400; // (what the relay library does on reconnecting, with the newest message's date)
    expect(f.since).toBe(now - 86_400);
    expect(JSON.parse(JSON.stringify(f)).since).toBe(now - 86_400);
  });
  it('“since” never moves back, and a filter without one is sent without one', () => {
    const f = relayFilter({ kinds: [1], since: now - 100 }, () => now);
    f.since = now - 50; // (a day's margin puts this before the point already asked from)
    expect(f.since).toBe(now - 100);
    expect(JSON.parse(JSON.stringify(relayFilter({ kinds: [1] }, () => now)))).toEqual({ kinds: [1] });
  });
});

describe('a closed link, to a guest who booked through it', () => {
  const now = 1000;
  const b = (id: string, pk: string) => ({ ev: { id, pubkey: pk }, start: 5000 });
  it('“New address”: a confirmed meeting is still on (it used to say cancelled)', () => {
    expect(goneBookings([b('r1', 'g1')], { g1: { id: 'r1', status: 'ok' } }, now)).toEqual([{ id: 'r1', start: 5000, state: 'on' }]);
  });
  it('the link deleted (its meetings taken off the calendar): cancelled', () => {
    expect(goneBookings([b('r1', 'g1')], { g1: { id: 'r1', status: 'cancelled' } }, now)[0].state).toBe('cancelled');
  });
  it('never answered, or answered about another request: not confirmed', () => {
    expect(goneBookings([b('r1', 'g1')], {}, now)[0].state).toBe('unanswered');
    expect(goneBookings([b('r2', 'g1')], { g1: { id: 'r1', status: 'ok' } }, now)[0].state).toBe('unanswered');
  });
  it('a meeting already over isn’t mentioned', () => {
    expect(goneBookings([{ ev: { id: 'r1', pubkey: 'g1' }, start: 500 }], { g1: { id: 'r1', status: 'ok' } }, now)).toEqual([]);
  });
});

describe('a poll', () => {
  it('two answers under one name are two people', () => {
    const h = heat([{ name: 'Sam', cells: [1, 2] }, { name: 'Sam', cells: [2, 3] }, { name: 'Ana', cells: [2] }]);
    expect(h.get(1)).toEqual(['Sam']);
    expect(h.get(2)).toEqual(['Sam', 'Sam (2)', 'Ana']);
    expect(h.get(3)).toEqual(['Sam (2)']); // (not "Sam": the first Sam isn't free then)
  });
});
