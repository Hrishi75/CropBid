// =============================================================================
// GoogleButton: Continue with Google, on the login card and both auth screens
// =============================================================================
// Signs in, links or makes an account, whichever the server decides
// (signInWithGoogle in server/src/services/auth.service.ts). Draws nothing
// where the build cannot do it, so callers place it without checking.
//
// A new account needs the sign-up tickbox. The sign-up form has one already
// and passes its state as `consent`. Elsewhere it stays out of the way, since a
// returning person is never asked, until the server answers CONSENT_REQUIRED;
// then it appears here for a second try, as on the website.
// =============================================================================

import React, { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import axios from 'axios';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { errorMessage } from '../api/client';
import { Alert } from '../lib/alert';
import { googleSignInAvailable, pickGoogleAccount } from '../lib/googleSignIn';
import { SITE } from '../lib/site';
import { ConsentBox, CONSENT_NEEDED } from './ConsentBox';
import { colors, design, font } from '../theme';

export function GoogleButton({ consent, disabled, onSignedIn }: {
  /** The form's own tickbox. Left out where the form has none. */
  consent?: boolean;
  /** The form beside it is being sent. */
  disabled?: boolean;
  onSignedIn?: () => void;
}) {
  const { t } = useTranslation();
  const { signInWithGoogle } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askConsent, setAskConsent] = useState(false);
  const [agreed, setAgreed] = useState(false);

  if (!googleSignInAvailable) return null;

  async function press() {
    setError(null);
    // Before the picker, not after: choosing an account only to be refused
    // for an empty box is a wasted trip.
    if (consent === false || (askConsent && !agreed)) {
      setError(t(CONSENT_NEEDED));
      return;
    }
    setBusy(true);
    try {
      const idToken = await pickGoogleAccount();
      if (!idToken) return;
      const { passwordRemoved } = await signInWithGoogle(idToken, consent ?? agreed);
      onSignedIn?.();
      if (passwordRemoved) {
        Alert.alert(
          t('Signed in with Google'),
          t('Your old password no longer works. Sign in with Google, or set a new one with Forgot password.'),
        );
      }
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.data?.code === 'CONSENT_REQUIRED') {
        setAskConsent(true);
        setError(t('New to CropBid? Tick the box, then continue with Google again.'));
      } else if (e instanceof Error && !axios.isAxiosError(e)) {
        setError(t(e.message));
      } else {
        setError(errorMessage(e, t('Could not sign you in with Google just now')));
      }
    } finally {
      setBusy(false);
    }
  }

  const off = busy || disabled;
  return (
    <View>
      {askConsent && consent === undefined ? (
        <ConsentBox
          checked={agreed}
          onChange={(v) => { setAgreed(v); setError(null); }}
          // The browser, not the app's own policy screen: the login card is a
          // modal, and that screen would open underneath it.
          onOpen={(kind) => { void Linking.openURL(`${SITE}/${kind}`); }}
        />
      ) : null}
      <Pressable
        onPress={press}
        disabled={off}
        accessibilityRole="button"
        accessibilityState={{ disabled: off, busy }}
        style={({ pressed }) => [styles.button, (pressed || off) && styles.dim]}
      >
        {busy ? <ActivityIndicator size="small" color={design.ink2} /> : <GoogleMark />}
        <Text style={styles.label}>{t('Continue with Google')}</Text>
      </Pressable>
      {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : null}
      <View style={styles.or}>
        <View style={styles.rule} />
        <Text style={styles.orText}>{t('or')}</Text>
        <View style={styles.rule} />
      </View>
    </View>
  );
}

// Google's mark in its own four colours, which its brand rules require.
function GoogleMark() {
  return (
    <Svg width={18} height={18} viewBox="0 0 48 48">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
    minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: design.line,
    backgroundColor: '#fff', paddingHorizontal: 14,
  },
  dim: { opacity: 0.6 },
  label: { fontFamily: font.sansSemi, fontSize: 15, color: '#1f1f1f' },
  error: { fontFamily: font.sansMed, fontSize: 13, color: colors.ember, marginTop: 8 },
  or: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 14 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: design.ink3 },
  orText: { fontFamily: font.sans, fontSize: 12.5, color: design.ink3 },
});
