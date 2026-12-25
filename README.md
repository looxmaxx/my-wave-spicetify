# My Wave

**A personal, adaptive recommendation stream for Spicetify.**

![Illustrative My Wave interface](preview.png)

My Wave learns from how you listen and recommends a changing mix of familiar artists and new discoveries. Unlike a simple shuffle, it ranks eligible candidates by preference, freshness and diversity, then makes weighted random selections. It does not replay the saved library in its original order.

## Features
- Adjustable discovery preference, from familiar music to new artists.
- Local feedback from listeners' explicit reactions, early skips and genuine listening progress.
- Fresh candidates from available Spotify library, history, personalized playlists and catalog metadata.
- A continuously replenished prioritized queue, without erasing the manual Spotify queue.
- Transparent recommendation reasons, an English UI, and a local taste-profile reset.

## Install

In Spicetify Marketplace, search for **My Wave**. GitHub search indexing may take time after publication.

For manual installation, save `my-wave.js` to the Spicetify Extensions folder (on Windows: `%APPDATA%\spicetify\Extensions`). Then run:

```sh
spicetify config extensions my-wave.js
spicetify apply
```

Restart Spotify if needed.

## Use

Click the waveform icon in Spotify's top bar, or choose **My Wave** from the profile menu. Choose **Start Wave** to add recommendations to the prioritized queue. During library verification, Start when ready records the request and starts when verification completes. Queue writes have a timeout and ambiguous writes are not retried automatically. Adjust Discovery and use More like this / Less like this / Never recommend to improve suggestions. The list displays recommended tracks, not necessarily the complete native playback order. Spotify's existing manual entries are preserved. Turn off repeat-one to allow normal automatic advancement.

The algorithm adapts to the available candidate pool. Below 100%, Discovery is a preference, not a guaranteed fraction. At 100%, Strict Discovery verifies the accessible Spotify library and saved playlists, excludes known tracks, and adds nothing when the library cannot be completely verified. The scan can take up to a minute for larger libraries; progress is shown. Where available, built-in Spotify playlist recommendations broaden the fresh candidate pool. It does not silently fall back to familiar songs. Previously queued Spotify tracks are preserved, so they may still play first. Recent, excluded and already queued tracks are not deliberately repeated. If the available pool is exhausted, My Wave waits for fresh candidates.

## Privacy and compatibility

This is an unofficial client-side extension, not affiliated with Spotify or Yandex. It uses the installed Spicetify wrapper and Spotify metadata; it does not collect passwords, send listening data to an independent service, download audio, or bypass playback restrictions. Taste history is stored locally while My Wave is running. Artwork, when shown, comes only from supported Spotify CDN hosts. Source availability depends on Spotify account, client version and network; some catalog APIs may be unavailable. Tested with Spicetify 2.46.7, using local UI and synthetic automated tests.

## Development
Build from the project root:
```sh
node build.cjs
node --test tests/*.test.cjs
node tests/integration.cjs
```

## Uninstall
```sh
spicetify config extensions my-wave.js-
spicetify apply
```
