-- Visitor place suggestions.
--
-- Anyone, without an account, can stand at a place and suggest it from their phone using
-- a GPS fix. A suggestion is only ever a CANDIDATE in the review queue:
--   * it is never public, and never becomes a place without a reviewer;
--   * approving it creates a draft with an unchecked pin, which a reviewer must still
--     confirm on the map and publish (the same two steps as every other candidate).
--
-- Privacy: only the point the person chose to send is stored, as the suggested pin.
-- The sender is kept only as a salted hash, to rate-limit spam.

alter table public.spot_candidates drop constraint spot_candidates_discovered_by_check;
alter table public.spot_candidates add constraint spot_candidates_discovered_by_check
  check (discovered_by in ('research_worker', 'manual', 'user_submission'));

-- Which anonymous installation sent which suggestion (hashed). Never readable through the API.
create table public.place_suggestions (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references public.spot_candidates (id) on delete cascade,
  installation_hash text not null,
  submitted_at timestamptz not null default now()
);
create index place_suggestions_installation_idx
  on public.place_suggestions (installation_hash, submitted_at desc);
create index place_suggestions_candidate_idx on public.place_suggestions (candidate_id);

alter table public.place_suggestions enable row level security;
revoke all on table public.place_suggestions from public, anon, authenticated;
grant all on table public.place_suggestions to service_role;

create function public.submit_place_suggestion(
  p_name text,
  p_category_slug text,
  p_lat double precision,
  p_lng double precision,
  p_accuracy_m double precision,
  p_note text,
  p_installation_token text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_note text := nullif(trim(coalesce(p_note, '')), '');
  v_hash text;
  v_norm text;
  v_point extensions.geography;
  v_id uuid;
begin
  -- Input that is simply malformed is an error; input that is fine but cannot be
  -- accepted right now comes back as { accepted: false, reason } for the app to explain.
  if char_length(v_name) not between 2 and 80
     or v_name ~* '(https?://|www\.|@|[0-9]{7,})' then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  if char_length(coalesce(p_note, '')) > 500 then
    raise exception 'invalid_note' using errcode = '22023';
  end if;
  if p_category_slug is not null and not exists (
       select 1 from public.categories c
       where c.slug = p_category_slug and c.parent_id is not null and c.is_active) then
    raise exception 'invalid_category' using errcode = '22023';
  end if;
  perform private.check_lat_lng(p_lat, p_lng);
  v_hash := private.installation_hash(p_installation_token);

  if p_lat < 14.7 or p_lat > 15.95 or p_lng < 73.5 or p_lng > 74.5 then
    return jsonb_build_object('accepted', false, 'reason', 'outside_goa');
  end if;
  -- A pin is only useful if the phone really knew where it was.
  if p_accuracy_m is null or p_accuracy_m < 0 or p_accuracy_m > 100 then
    return jsonb_build_object('accepted', false, 'reason', 'location_too_vague');
  end if;

  -- Serialise per installation so concurrent submissions cannot slip past the limits.
  perform pg_advisory_xact_lock(hashtextextended(v_hash, 1));

  if (select count(*) from public.place_suggestions s
       where s.installation_hash = v_hash and s.submitted_at > now() - interval '1 day') >= 5 then
    return jsonb_build_object('accepted', false, 'reason', 'rate_limited');
  end if;

  -- Bound the review queue so a flood of junk cannot bury real work.
  if (select count(*) from public.spot_candidates c
       where c.discovered_by = 'user_submission'
         and c.review_status in ('new', 'needs_more_evidence', 'ready_for_review', 'blocked')) >= 300 then
    return jsonb_build_object('accepted', false, 'reason', 'queue_full');
  end if;

  v_point := st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography;
  v_norm := trim(regexp_replace(private.normalize_text(v_name), '[^a-z0-9]+', ' ', 'g'));

  -- Already a place? A similar name is never enough; it must also be close by.
  if exists (
    select 1 from public.spots s
    where s.verification_status = 'published'
      and similarity(trim(regexp_replace(private.normalize_text(s.name), '[^a-z0-9]+', ' ', 'g')), v_norm) >= 0.5
      and st_dwithin(s.location, v_point, 250)
  ) then
    return jsonb_build_object('accepted', false, 'reason', 'already_listed');
  end if;

  -- Already in the queue, or a draft a reviewer is working on?
  if exists (
    select 1 from public.spots s
    where s.verification_status not in ('published', 'withdrawn')
      and similarity(trim(regexp_replace(private.normalize_text(s.name), '[^a-z0-9]+', ' ', 'g')), v_norm) >= 0.5
      and st_dwithin(s.location, v_point, 250)
  ) or exists (
    select 1 from public.spot_candidates c
    where c.review_status not in ('rejected', 'merged')
      and ((c.proposed_location is not null
            and similarity(c.normalized_name, v_norm) >= 0.55
            and st_dwithin(c.proposed_location, v_point, 250))
        or (c.proposed_location is null and similarity(c.normalized_name, v_norm) >= 0.85))
  ) then
    return jsonb_build_object('accepted', false, 'reason', 'already_suggested');
  end if;

  insert into public.spot_candidates
    (candidate_name, proposed_category_slug, proposed_location, location_confidence, location_status,
     extracted_fields, schema_version, confidence_score, confidence_breakdown, risk_flags,
     review_status, discovered_by)
  values (
    v_name, p_category_slug, v_point, round(greatest(0.3, 1 - p_accuracy_m / 100.0)::numeric, 2), 'approximate',
    jsonb_build_object('submitted_accuracy_m', round(p_accuracy_m::numeric, 1)),
    'visitor-1', 40,
    jsonb_build_object('method', 'visitor_gps', 'accuracy_m', round(p_accuracy_m::numeric, 1)),
    jsonb_build_array(jsonb_build_object(
      'code', 'user_submitted', 'severity', 'warn', 'source', 'deterministic',
      'note', 'Suggested by a visitor from their phone. Confirm the place and the pin before publishing.')),
    'needs_more_evidence', 'user_submission')
  returning id into v_id;

  insert into public.spot_sources
    (candidate_id, source_type, evidence_excerpt, claims_supported, source_quality, rights_notes)
  values (v_id, 'local_knowledge', coalesce(v_note, 'Suggested by a visitor; no note given.'),
          array['existence', 'location'], 1,
          'Visitor tip. Verify independently before publishing. Do not reuse anything without permission.');

  insert into public.place_suggestions (candidate_id, installation_hash) values (v_id, v_hash);

  return jsonb_build_object('accepted', true);
end;
$$;

revoke all on function public.submit_place_suggestion(text, text, double precision, double precision, double precision, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_place_suggestion(text, text, double precision, double precision, double precision, text, text)
  to anon, authenticated;
