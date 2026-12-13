# TV Time — iOS app

The native mobile version of TV Time, built with Expo / React Native. Fully
standalone: your library, watch history, and notifications all live on the
phone in a local SQLite database — no server required.

## Features

Everything the web app does, natively:

- **Watch Next** in TV Time's sections — Up next, Haven't watched in a
  while (idle 30+ days), Haven't started — with behind-by-N badges and
  one-tap mark-watched
- **Upcoming** agenda grouped by day
- **Episode pages** — tap any episode for its still, synopsis, watched
  toggle, star rating, character votes, and prev/next navigation
- **Share cards** — send "Just watched…" posts to iMessage/WhatsApp via the
  native share sheet, from any episode or show
- **My Shows** grid with TV Time's category chips and progress bars
- **Show pages** with season accordions, episode summaries, mark season /
  mark all, and long-press an episode to mark "watched up to here"
- **Discover** search over TVmaze's catalog
- **Profile** stats: time watched, episodes per month, top shows and genres,
  plus 12 achievements to unlock (Century Club, Binge Lord, Zero Inbox…)
- **TV Time import**: pick your export zip straight from the Files app
- **Episode and season notifications**: signed in, the server sends a push
  when a new episode airs and when a new season is announced, a week away, or
  out. Signed out, episode alerts are scheduled on the phone at each episode's
  air time. Air dates refresh on launch and via background sync.

## How releases ship

There is no Expo cloud (EAS) and no Expo Go setup. The native iOS project is
committed in `ios/`, and **Xcode Cloud** builds it:

1. Work happens on a feature branch and goes up as a pull request into
   `claude/tv-tracking-app-n3wkwg`.
2. Merging that pull request triggers Xcode Cloud, which builds, signs and
   uploads the app to App Store Connect.
3. Bump `version` in `app.json` for a user-visible release; the Xcode Cloud
   scripts in `ios/ci_scripts/` copy it into the native project and set a
   fresh build number.

Full setup and release notes: [../docs/xcode-cloud.md](../docs/xcode-cloud.md).
To build and upload by hand on a Mac instead: [deploy/XCODE-BUILD.md](deploy/XCODE-BUILD.md).

## Run it locally (Mac with Xcode)

```bash
cd mobile
npm ci
cd ios && pod install && cd ..
npx expo start          # starts the Metro bundler for Debug builds
open ios/TVTime.xcworkspace   # then Run on a simulator or a plugged-in iPhone
```

## Development

```bash
npm test          # unit tests (CSV/import parsing, notification selection)
npm run typecheck
npx expo export --platform ios   # verify the bundle compiles
```
