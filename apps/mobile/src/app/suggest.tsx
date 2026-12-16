import {
  describeSuggestReason,
  fixQuality,
  validateSuggestion,
  SUGGEST_NAME_MAX,
  SUGGEST_NOTE_MAX,
  type LatLng,
} from '@gupit/shared';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Linking } from 'react-native';
import {
  AppText,
  Button,
  Card,
  Chip,
  Field,
  LoadingState,
  Notice,
  Row,
  Screen,
  Section,
} from '@/components/ui';
import { api } from '@/lib/api';
import { isPreviewMode } from '@/lib/env';
import { useCategories } from '@/lib/hooks';
import { getAccurateFixOnce } from '@/lib/location';
import { colors } from '@/theme/tokens';

const QUALITY_TEXT = {
  good: 'Good fix',
  fair: 'Fair fix. Open sky will help.',
  poor: 'Weak fix. Move to open sky and try again.',
} as const;

/**
 * Suggest a place from where you are standing. The suggestion goes to the review team as a
 * candidate; it is never published directly, and nothing here needs an account.
 */
export default function SuggestPlace() {
  const router = useRouter();
  const categories = useCategories();
  const [fix, setFix] = useState<{ position: LatLng; accuracyM: number | null } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [canOpenSettings, setCanOpenSettings] = useState(false);
  const [name, setName] = useState('');
  const [group, setGroup] = useState<string | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [done, setDone] = useState(false);

  const groups = useMemo(
    () => (categories.data ?? []).filter((c) => c.parent_slug == null),
    [categories.data],
  );
  const leaves = useMemo(
    () => (categories.data ?? []).filter((c) => group && c.parent_slug === group),
    [categories.data, group],
  );

  const locate = async () => {
    setLocating(true);
    setLocationNote(null);
    setError(null);
    const result = await getAccurateFixOnce();
    setLocating(false);
    if (result.status === 'granted') {
      setFix({ position: result.position, accuracyM: result.accuracyM });
      setCanOpenSettings(false);
    } else if (result.status === 'denied') {
      setCanOpenSettings(!result.canAskAgain);
      setLocationNote(
        'Location is off for Gupit Goa. It is used once, to pin the place where you are standing.',
      );
    } else {
      setLocationNote('Could not get your location. Move to open sky and try again.');
    }
  };

  const send = async () => {
    const check = validateSuggestion({
      name,
      categorySlug: category,
      note,
      position: fix?.position ?? null,
      accuracyM: fix?.accuracyM ?? null,
    });
    if (!check.ok) {
      setError({ field: check.field, message: check.message });
      return;
    }
    setError(null);
    setSending(true);
    try {
      const result = await api.submitPlaceSuggestion({
        name: check.name,
        categorySlug: category,
        position: fix!.position,
        accuracyM: fix!.accuracyM!,
        note: check.note,
      });
      if (result.accepted) {
        setDone(true);
      } else {
        setError({ message: describeSuggestReason(result.reason) });
      }
    } catch {
      setError({ message: describeSuggestReason(null) });
    } finally {
      setSending(false);
    }
  };

  if (done) {
    return (
      <Screen scroll edges={['bottom']}>
        <Notice>
          Thank you. Our team will check this place before anyone else sees it. Suggestions are
          reviewed in the order they arrive.
        </Notice>
        <Button label="Done" onPress={() => router.back()} />
        <Button
          label="Suggest another"
          kind="secondary"
          onPress={() => {
            setDone(false);
            setFix(null);
            setName('');
            setNote('');
            setCategory(null);
            setGroup(null);
          }}
        />
      </Screen>
    );
  }

  const quality = fix ? fixQuality(fix.accuracyM) : null;

  return (
    <Screen scroll edges={['bottom']}>
      <AppText color={colors.inkMuted}>
        Standing at a spot that is not on the map? Pin it from here. A reviewer checks every
        suggestion before it appears for anyone.
      </AppText>

      {isPreviewMode ? (
        <Notice>
          Preview build: suggestions are switched off because there is no backend to send to.
        </Notice>
      ) : null}

      <Section title="1. Where are you?">
        <Card>
          {fix ? (
            <>
              <AppText variant="subheading">Location captured</AppText>
              <AppText color={colors.inkMuted}>
                {quality ? QUALITY_TEXT[quality] : null}
                {fix.accuracyM != null ? ` (about ${Math.round(fix.accuracyM)} m)` : ''}
              </AppText>
            </>
          ) : (
            <AppText color={colors.inkMuted}>
              Use this only when you are at the place. Your location is read once and only the pin
              you send is kept.
            </AppText>
          )}
          <Button
            label={fix ? 'Update my location' : 'Use my current location'}
            icon="locate-outline"
            kind={fix ? 'secondary' : 'primary'}
            loading={locating}
            disabled={sending}
            onPress={() => void locate()}
          />
        </Card>
        {locationNote ? <Notice tone="warning">{locationNote}</Notice> : null}
        {canOpenSettings ? (
          <Button
            label="Open settings"
            kind="secondary"
            onPress={() => void Linking.openSettings()}
          />
        ) : null}
        {error?.field === 'location' ? <Notice tone="warning">{error.message}</Notice> : null}
      </Section>

      <Section title="2. What is it called?">
        <Field
          label="Place name"
          value={name}
          onChangeText={setName}
          maxLength={SUGGEST_NAME_MAX}
          autoCapitalize="words"
          error={error?.field === 'name' ? error.message : null}
        />
      </Section>

      <Section title="3. What kind of place? (optional)">
        {categories.isPending ? (
          <LoadingState />
        ) : (
          <>
            <Row>
              {groups.map((g) => (
                <Chip
                  key={g.slug}
                  label={g.label}
                  selected={group === g.slug}
                  onPress={() => {
                    setGroup(group === g.slug ? null : g.slug);
                    setCategory(null);
                  }}
                />
              ))}
            </Row>
            {leaves.length > 0 ? (
              <Row>
                {leaves.map((c) => (
                  <Chip
                    key={c.slug}
                    label={c.label}
                    selected={category === c.slug}
                    onPress={() => setCategory(category === c.slug ? null : c.slug)}
                  />
                ))}
              </Row>
            ) : null}
          </>
        )}
      </Section>

      <Section title="4. Anything the reviewer should know? (optional)">
        <Field
          label="Note"
          hint="How to get there, what makes it special, any safety concerns. Please do not include personal details."
          value={note}
          onChangeText={setNote}
          multiline
          maxLength={SUGGEST_NOTE_MAX}
          error={error?.field === 'note' ? error.message : null}
        />
      </Section>

      {error && !error.field ? <Notice tone="warning">{error.message}</Notice> : null}
      <Button
        label="Send for review"
        icon="send-outline"
        disabled={isPreviewMode || locating}
        loading={sending}
        onPress={() => void send()}
      />
      <AppText variant="caption" color={colors.inkMuted}>
        No account is needed. We keep an anonymous device code only to prevent spam. Only places
        that are open to the public and safe to visit will be listed.
      </AppText>
    </Screen>
  );
}
