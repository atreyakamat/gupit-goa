import { describe, expect, it } from 'vitest';
import {
  SUGGEST_MAX_ACCURACY_M,
  describeSuggestReason,
  fixQuality,
  validateSuggestion,
} from './suggest';

const good = {
  name: 'Quiet Cove',
  categorySlug: 'beach',
  note: 'Small cove below the cliff path.',
  position: { lat: 15.0894, lng: 73.9239 },
  accuracyM: 12,
};

describe('fixQuality', () => {
  it('rates GPS fixes by how well the phone knew where it was', () => {
    expect(fixQuality(8)).toBe('good');
    expect(fixQuality(30)).toBe('good');
    expect(fixQuality(31)).toBe('fair');
    expect(fixQuality(SUGGEST_MAX_ACCURACY_M)).toBe('fair');
    expect(fixQuality(SUGGEST_MAX_ACCURACY_M + 1)).toBe('poor');
    expect(fixQuality(null)).toBe('poor');
    expect(fixQuality(Number.NaN)).toBe('poor');
  });
});

describe('validateSuggestion', () => {
  it('accepts a complete suggestion and trims the text', () => {
    const result = validateSuggestion({ ...good, name: '  Quiet Cove ', note: '  ok  ' });
    expect(result).toEqual({ ok: true, name: 'Quiet Cove', note: 'ok' });
  });

  it('allows no category and no note', () => {
    expect(validateSuggestion({ ...good, categorySlug: null, note: '' })).toEqual({
      ok: true,
      name: 'Quiet Cove',
      note: null,
    });
  });

  it('needs a location first', () => {
    expect(validateSuggestion({ ...good, position: null })).toEqual({
      ok: false,
      field: 'location',
      message: expect.stringMatching(/location/i),
    });
  });

  it('refuses a position outside Goa or a vague fix', () => {
    expect(validateSuggestion({ ...good, position: { lat: 19.07, lng: 72.87 } })).toMatchObject({
      ok: false,
      field: 'location',
      message: expect.stringMatching(/Goa/),
    });
    expect(validateSuggestion({ ...good, accuracyM: 250 })).toMatchObject({
      ok: false,
      field: 'location',
      message: expect.stringMatching(/accurate/i),
    });
    expect(validateSuggestion({ ...good, accuracyM: null })).toMatchObject({
      ok: false,
      field: 'location',
    });
  });

  it('checks the name', () => {
    expect(validateSuggestion({ ...good, name: ' ' })).toMatchObject({ ok: false, field: 'name' });
    expect(validateSuggestion({ ...good, name: 'a' })).toMatchObject({ ok: false, field: 'name' });
    expect(validateSuggestion({ ...good, name: 'n'.repeat(81) })).toMatchObject({
      ok: false,
      field: 'name',
    });
    for (const name of ['https://x.example', 'www.x.example', '@someone', 'Call 9876543210']) {
      expect(validateSuggestion({ ...good, name })).toMatchObject({ ok: false, field: 'name' });
    }
  });

  it('checks the note length', () => {
    expect(validateSuggestion({ ...good, note: 'n'.repeat(501) })).toMatchObject({
      ok: false,
      field: 'note',
    });
    expect(validateSuggestion({ ...good, note: 'n'.repeat(500) })).toMatchObject({ ok: true });
  });
});

describe('describeSuggestReason', () => {
  it('explains every server answer in plain words', () => {
    for (const reason of [
      'outside_goa',
      'location_too_vague',
      'rate_limited',
      'queue_full',
      'already_listed',
      'already_suggested',
    ]) {
      expect(describeSuggestReason(reason).length).toBeGreaterThan(20);
    }
    expect(describeSuggestReason('already_listed')).toMatch(/already/i);
    expect(describeSuggestReason('rate_limited')).toMatch(/tomorrow|later/i);
    expect(describeSuggestReason('something_new')).toMatch(/try again/i);
    expect(describeSuggestReason(null)).toMatch(/try again/i);
  });
});
