// app.json holds the app's settings. This adds two things to it.
//
// The one that cannot be in the repository: Firebase's google-services.json, which carries a Google key, and
// the repository is public. It is a FILE variable in the Expo dashboard
// (docs/play-store-launch.md), and Expo's build machine puts its path here.
//
// Without it the app builds and runs with no phone notifications, and
// extra.push tells the app so (src/lib/push.android.ts): no card, no switches,
// rather than ones that do nothing.
//
// And the phone parts the app can do without. Google Play reads a location
// permission as "needs GPS hardware" and hides the app from any device without
// it, which dropped six in build 7 over a button nobody has to press. Saying it
// is not required puts them back.
const { withAndroidManifest } = require('expo/config-plugins');

const CAN_DO_WITHOUT = ['android.hardware.location', 'android.hardware.location.gps', 'android.hardware.location.network'];

const withOptionalHardware = (config) => withAndroidManifest(config, (c) => {
  const { manifest } = c.modResults;
  const others = (manifest['uses-feature'] ?? []).filter((f) => !CAN_DO_WITHOUT.includes(f.$['android:name']));
  manifest['uses-feature'] = [
    ...others,
    ...CAN_DO_WITHOUT.map((name) => ({ $: { 'android:name': name, 'android:required': 'false' } })),
  ];
  return c;
});

module.exports = ({ config }) => {
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  return {
    ...config,
    plugins: [...config.plugins, withOptionalHardware],
    android: { ...config.android, ...(googleServicesFile ? { googleServicesFile } : {}) },
    extra: { ...config.extra, push: Boolean(googleServicesFile) },
  };
};
