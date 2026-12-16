import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestDatabase,
  rpc,
  seedSpot,
  seedUser,
  token,
  type Db,
  type TestDatabase,
} from './helpers';

interface Result {
  accepted: boolean;
  reason?: string;
}

let t: TestDatabase;
let db: Db;
let admin: string;

// A headland in south Goa, away from the Panaji origin used elsewhere.
const CABO = { lat: 15.0894, lng: 73.9239 };

const suggest = (
  n: number,
  over: Partial<{
    name: string;
    category: string | null;
    lat: number;
    lng: number;
    accuracy: number | null;
    note: string | null;
  }> = {},
) => {
  const v = {
    name: 'Quiet Cove',
    category: 'beach',
    ...CABO,
    accuracy: 12,
    note: 'Small cove.',
    ...over,
  };
  return call<Result>(db, 'anon', null, 'public.submit_place_suggestion', [
    v.name,
    v.category,
    v.lat,
    v.lng,
    v.accuracy,
    v.note,
    token(n),
  ]);
};

const candidates = async () =>
  (
    await db.query(
      `select c.*, extensions.st_y(c.proposed_location::extensions.geometry) as lat,
              extensions.st_x(c.proposed_location::extensions.geometry) as lng
         from public.spot_candidates c where c.discovered_by = 'user_submission' order by c.created_at`,
    )
  ).rows;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  admin = await seedUser(db, true);
});

afterAll(async () => {
  await t.drop();
});

describe('place suggestions from visitors', () => {
  it('lets a guest suggest a place, which waits for review', async () => {
    expect(await suggest(1)).toEqual({ accepted: true });
    const [c] = await candidates();
    expect(c.candidate_name).toBe('Quiet Cove');
    expect(c.proposed_category_slug).toBe('beach');
    expect(c.review_status).toBe('needs_more_evidence');
    expect(c.location_status).toBe('approximate');
    expect(c.lat).toBeCloseTo(CABO.lat, 4);
    expect(c.lng).toBeCloseTo(CABO.lng, 4);
    expect(c.confidence_score).toBeLessThan(60);
    const flags = c.risk_flags as { code: string; severity: string }[];
    expect(flags).toContainEqual(
      expect.objectContaining({ code: 'user_submitted', severity: 'warn' }),
    );
  });

  it('keeps the visitor note as evidence marked local knowledge, with no link', async () => {
    const [c] = await candidates();
    const { rows } = await db.query(
      `select source_type, source_url, evidence_excerpt, is_public, verification_status
         from public.spot_sources where candidate_id = $1`,
      [c.id],
    );
    expect(rows).toEqual([
      {
        source_type: 'local_knowledge',
        source_url: null,
        evidence_excerpt: 'Small cove.',
        is_public: false,
        verification_status: 'unverified',
      },
    ]);
  });

  it('publishes nothing and exposes nothing to other guests', async () => {
    const spots = await db.query('select count(*)::int as n from public.spots');
    expect(spots.rows[0].n).toBe(0);
    await expect(rpc(db, 'anon', null, 'select * from public.spot_candidates')).rejects.toThrow();
    await expect(rpc(db, 'anon', null, 'select * from public.place_suggestions')).rejects.toThrow();
  });

  it('stores a hashed installation reference, never the raw token', async () => {
    const { rows } = await db.query('select installation_hash from public.place_suggestions');
    expect(rows).toHaveLength(1);
    expect(rows[0].installation_hash).not.toContain(token(1));
    expect(rows[0].installation_hash).toMatch(/^[0-9a-f]{32,}$/);
  });

  it('shows up for reviewers as a normal candidate they can approve into a draft', async () => {
    const [c] = await candidates();
    const detail = await call<{
      discovered_by: string;
      lat: number;
      lng: number;
      sources: { source_type: string }[];
    }>(db, 'authenticated', admin, 'public.admin_get_candidate', [c.id]);
    expect(detail.discovered_by).toBe('user_submission');
    expect(detail.lat).toBeCloseTo(CABO.lat, 4);
    expect(detail.sources.map((x) => x.source_type)).toEqual(['local_knowledge']);

    const decision = await call<{ ok: boolean; spot_id: string }>(
      db,
      'authenticated',
      admin,
      'public.admin_decide_candidate',
      [c.id, 'approve', 'Checked on site'],
    );
    expect(decision.ok).toBe(true);
    const spot = await db.query(
      `select verification_status, location_precision from public.spots where id = $1`,
      [decision.spot_id],
    );
    // Approval makes a draft with an unchecked pin. A reviewer still has to publish it.
    expect(spot.rows[0]).toEqual({
      verification_status: 'review',
      location_precision: 'needs_review',
    });
  });
});

describe('place suggestion validation', () => {
  it('rejects coordinates outside Goa', async () => {
    expect(await suggest(2, { lat: 19.07, lng: 72.87 })).toEqual({
      accepted: false,
      reason: 'outside_goa',
    });
  });

  it('rejects a weak GPS fix', async () => {
    expect(await suggest(2, { name: 'Fuzzy Fix', accuracy: 400 })).toEqual({
      accepted: false,
      reason: 'location_too_vague',
    });
    expect(await suggest(2, { name: 'No Fix', accuracy: null })).toEqual({
      accepted: false,
      reason: 'location_too_vague',
    });
  });

  it('rejects impossible coordinates and bad names', async () => {
    await expect(suggest(2, { lat: 95, lng: 73.9 })).rejects.toThrow(/invalid_coordinates/);
    await expect(suggest(2, { name: 'x' })).rejects.toThrow(/invalid_name/);
    await expect(suggest(2, { name: 'y'.repeat(81) })).rejects.toThrow(/invalid_name/);
    await expect(suggest(2, { name: '   ' })).rejects.toThrow(/invalid_name/);
  });

  it('rejects an oversized note and an unknown category', async () => {
    await expect(suggest(2, { name: 'Long Note', note: 'n'.repeat(501) })).rejects.toThrow(
      /invalid_note/,
    );
    await expect(suggest(2, { name: 'Odd Category', category: 'nope' })).rejects.toThrow(
      /invalid_category/,
    );
  });

  it('accepts a suggestion with no category or note', async () => {
    expect(await suggest(3, { name: 'Mystery Spot', category: null, note: null })).toEqual({
      accepted: true,
    });
    const { rows } = await db.query(
      `select proposed_category_slug from public.spot_candidates where candidate_name = 'Mystery Spot'`,
    );
    expect(rows[0].proposed_category_slug).toBeNull();
  });

  it('rejects a bad installation token', async () => {
    await expect(
      call(db, 'anon', null, 'public.submit_place_suggestion', [
        'Bad Token',
        'beach',
        CABO.lat,
        CABO.lng,
        10,
        null,
        'short',
      ]),
    ).rejects.toThrow(/invalid_installation_token/);
  });

  it('rejects a link, handle or phone number pasted as the name', async () => {
    for (const name of [
      'https://spam.example/buy',
      'www.spam.example',
      '@somebody',
      'Call 9876543210',
    ]) {
      await expect(suggest(4, { name })).rejects.toThrow(/invalid_name/);
    }
  });
});

describe('place suggestion duplicates and limits', () => {
  it('tells the visitor when a published place is already there', async () => {
    await seedSpot(db, {
      name: 'Palolem Beach',
      category: 'beach',
      lat: 15.01,
      lng: 74.0232,
      locality: 'Canacona',
      region: 'south',
    });
    expect(await suggest(5, { name: 'Palolem Beach', lat: 15.0102, lng: 74.0233 })).toEqual({
      accepted: false,
      reason: 'already_listed',
    });
  });

  it('does not queue the same place twice, whoever sends it', async () => {
    expect(await suggest(6, { name: 'Hidden Ledge', lat: CABO.lat + 0.01 })).toEqual({
      accepted: true,
    });
    expect(await suggest(7, { name: 'hidden ledge', lat: CABO.lat + 0.0101 })).toEqual({
      accepted: false,
      reason: 'already_suggested',
    });
    const { rows } = await db.query(
      `select count(*)::int as n from public.spot_candidates where normalized_name = 'hidden ledge'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it('a similar name far away is a different place', async () => {
    expect(await suggest(8, { name: 'Hidden Ledge', lat: 15.57, lng: 73.9 })).toEqual({
      accepted: true,
    });
  });

  it('limits each installation to five suggestions a day', async () => {
    const results: Result[] = [];
    for (let i = 0; i < 7; i += 1) {
      results.push(await suggest(9, { name: `Rate Test ${i}`, lat: 15.2 + i * 0.01, lng: 73.95 }));
    }
    expect(results.filter((r) => r.accepted)).toHaveLength(5);
    expect(results.slice(5)).toEqual([
      { accepted: false, reason: 'rate_limited' },
      { accepted: false, reason: 'rate_limited' },
    ]);
    // Another phone is not affected.
    expect(await suggest(10, { name: 'Other Phone', lat: 15.3, lng: 73.96 })).toEqual({
      accepted: true,
    });
  });

  it('caps the whole review queue so a flood cannot bury real work', async () => {
    await db.query(`update public.place_suggestions set submitted_at = now() - interval '2 days'`);
    await db.query(
      `insert into public.spot_candidates (candidate_name, discovered_by, review_status, created_at)
       select 'Filler ' || g, 'user_submission', 'needs_more_evidence', now()
         from generate_series(1, 300) g`,
    );
    expect(await suggest(11, { name: 'Queue Full', lat: 15.4, lng: 73.99 })).toEqual({
      accepted: false,
      reason: 'queue_full',
    });
  });
});
