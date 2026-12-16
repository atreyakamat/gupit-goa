import { isWithinGoa } from './geo';
import type { LatLng } from './geo';

/** The server refuses fixes worse than this; the app checks first so people are not misled. */
export const SUGGEST_MAX_ACCURACY_M = 100;
export const SUGGEST_NAME_MAX = 80;
export const SUGGEST_NOTE_MAX = 500;

export type FixQuality = 'good' | 'fair' | 'poor';

/** How much to trust a GPS reading. `accuracyM` is the phone's own estimate, in metres. */
export function fixQuality(accuracyM: number | null | undefined): FixQuality {
  if (accuracyM == null || !Number.isFinite(accuracyM) || accuracyM < 0) return 'poor';
  if (accuracyM <= 30) return 'good';
  if (accuracyM <= SUGGEST_MAX_ACCURACY_M) return 'fair';
  return 'poor';
}

export interface SuggestionInput {
  name: string;
  categorySlug: string | null;
  note: string;
  position: LatLng | null;
  accuracyM: number | null;
}

export type SuggestionCheck =
  | { ok: true; name: string; note: string | null }
  | { ok: false; field: 'location' | 'name' | 'note'; message: string };

/** Mirrors the server's checks so most mistakes are caught before sending. */
export function validateSuggestion(input: SuggestionInput): SuggestionCheck {
  if (!input.position) {
    return {
      ok: false,
      field: 'location',
      message: 'Stand at the place and tap "Use my current location" first.',
    };
  }
  if (!isWithinGoa(input.position)) {
    return { ok: false, field: 'location', message: 'That location is not in Goa.' };
  }
  if (fixQuality(input.accuracyM) === 'poor') {
    return {
      ok: false,
      field: 'location',
      message:
        'The location is not accurate enough yet. Move to open sky and try "Use my current location" again.',
    };
  }

  const name = input.name.trim();
  if (name.length < 2 || name.length > SUGGEST_NAME_MAX) {
    return {
      ok: false,
      field: 'name',
      message: `Give the place a name of 2 to ${SUGGEST_NAME_MAX} characters.`,
    };
  }
  if (/(https?:\/\/|www\.|@|[0-9]{7,})/i.test(name)) {
    return {
      ok: false,
      field: 'name',
      message: 'Use the place name only, without links, handles or phone numbers.',
    };
  }

  const note = input.note.trim();
  if (note.length > SUGGEST_NOTE_MAX) {
    return {
      ok: false,
      field: 'note',
      message: `Keep the note under ${SUGGEST_NOTE_MAX} characters.`,
    };
  }
  return { ok: true, name, note: note || null };
}

/** Plain-language text for each answer the server can give. */
export function describeSuggestReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'outside_goa':
      return 'That location is outside Goa, so it cannot be added.';
    case 'location_too_vague':
      return 'The location was not accurate enough. Move to open sky and try again.';
    case 'rate_limited':
      return 'You have sent the most suggestions allowed for one day. Please try again tomorrow.';
    case 'queue_full':
      return 'We have a lot of suggestions to review right now. Please try again later.';
    case 'already_listed':
      return 'This place is already on the map. Search for it to find it.';
    case 'already_suggested':
      return 'Someone has already suggested this place and it is waiting for review. Thank you.';
    default:
      return 'That could not be sent. Check your connection and try again.';
  }
}
