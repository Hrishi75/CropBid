// app.json holds the app's settings. This adds the one that cannot be in the
// repository: Firebase's google-services.json, which carries a Google key, and
// the repository is public. It is a FILE variable in the Expo dashboard
// (docs/play-store-launch.md), and Expo's build machine puts its path here.
//
// Without it the app builds and runs with no phone notifications, and
// extra.push tells the app so (src/lib/push.android.ts): no card, no switches,
// rather than ones that do nothing.
module.exports = ({ config }) => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  return {
    ...config,
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
    extra: { ...config.extra, push: Boolean(googleServicesFile) },
  };
};
