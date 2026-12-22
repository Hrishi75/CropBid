// =============================================================================
// Google sign-in on Android: open the account picker, get an ID token
// =============================================================================
// The token is issued to the WEBSITE's client id (`webClientId`), which is the
// audience POST /auth/google already checks, so the server needs nothing of
// its own for the app. Google also wants an Android client id to exist for
// this package and signing key, or the picker fails with DEVELOPER_ERROR; that
// one is never named in code (docs/play-store-launch.md has the steps).
//
// Off without EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID, like the website without
// VITE_GOOGLE_CLIENT_ID: no button, rather than one that fails.
// =============================================================================

type GoogleModule = typeof import('@react-native-google-signin/google-signin');

const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';

// Required lazily and guarded: the package throws on import when its native
// half is missing (Expo Go), which would take the whole app down.
function load(): GoogleModule | null {
  if (!WEB_CLIENT_ID) return null;
  try {
    const google = require('@react-native-google-signin/google-signin') as GoogleModule;
    google.GoogleSignin.configure({ webClientId: WEB_CLIENT_ID });
    return google;
  } catch {
    return null;
  }
}

const google = load();

/** Whether this build can sign in with Google. */
export const googleSignInAvailable: boolean = google !== null;

/** Google's ID token, or null when the person closed the account picker. */
export async function pickGoogleAccount(): Promise<string | null> {
  if (!google) throw new Error('Google sign-in is not available here');
  const { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes } = google;
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    // Forget the last choice, so the picker always asks. Phones are shared,
    // and without this the second person is signed in as the first.
    await GoogleSignin.signOut();
    const result = await GoogleSignin.signIn();
    if (!isSuccessResponse(result)) return null;
    if (!result.data.idToken) throw new Error('Google did not send a sign-in. Try again.');
    return result.data.idToken;
  } catch (e) {
    if (isErrorWithCode(e)) {
      if (e.code === statusCodes.IN_PROGRESS) return null;
      if (e.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        throw new Error('This phone needs Google Play services to continue with Google. Use your password instead.');
      }
      // Google's own text here is "DEVELOPER_ERROR" and the like: for the
      // log, not for the person.
      console.warn('[google-signin]', e.code, e.message);
      throw new Error('Could not sign you in with Google just now');
    }
    throw e;
  }
}
