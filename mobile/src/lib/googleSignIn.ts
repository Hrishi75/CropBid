// Google sign-in, everywhere but Android: not offered, so no button is drawn.
//
// iPhone needs its own Google client id, and Apple asks apps with a Google
// login to offer an equivalent such as Sign in with Apple (CLAUDE.md §4). The
// web build is a development preview. Metro picks googleSignIn.android.ts on
// Android; the two files export the same things.

/** Whether this build can sign in with Google. */
export const googleSignInAvailable: boolean = false;

/** Google's ID token, or null when the person closed the account picker. */
export async function pickGoogleAccount(): Promise<string | null> {
  throw new Error('Google sign-in is not available here');
}
