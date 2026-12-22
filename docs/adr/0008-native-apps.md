# 0008: iOS and Android apps, voice notes

- **Status:** Proposed, 2026-12-22
- **Builds on:** README §2.5 and step 7, Fragment capture in [`../decisions.md`](../decisions.md).

## Questions for the owner

1. **Apple and Google developer accounts**, in the company's name.
2. **Does the iOS app sell the paid plan?** (Recommended: not in the first version. It's free, with no prices or links to pay, and the web sells.) See Traps.
3. **Where are voice notes turned into text?** (Recommended: on the phone.)

## What the apps are for

The web app already installs, works offline and takes shares on Android. The wrapper has to earn its place with what the web can't do on an iPhone: **the share sheet, real haptics, voice capture, and storage the system won't clear.**

## Proposal

**Capacitor**, with the writer's build inside the app, in `apps/mobile`.

- **Bundled, not a website in a frame.** It starts offline and has a better chance under Apple's minimum-functionality rule (4.2). The API must then accept old app versions for months, so the contract may only gain optional fields. Add a "please update" answer from day one.
- **Signing in:** the app's pages come from `capacitor://localhost`, not our server, so the `SameSite=Lax` cookie won't be sent and the Origin check refuses writes. Use a session token in the phone's secure storage, sent as a header, for app origins only. Links open the app through universal links.
- **Share sheet on iOS:** a small native extension that writes to a shared folder. The app moves items into the inbox when it opens. It must work signed out and offline.
- **Haptics** go behind the existing `haptics.ts`.
- **Storage:** keep IndexedDB and ask for persistent storage. Move to SQLite only if data loss is seen.
- **Voice notes:** hold to talk, text appears, saved as a fragment. Use the system's speech recognition where it runs on the device, and keep the audio only until the writer is happy with the text. The text is saved as spoken. Tidying is an AI suggestion ([0001](0001-ai-writing-help.md)), never automatic.

## Considered and not proposed

- **React Native or fully native:** the editor is ProseMirror. A second editor is a second product.
- **Android as a Trusted Web Activity:** less work, but then the two apps differ. Reasonable if Android should come first.
- **Sending audio to a transcription service:** more accurate, but another company hears people's notes. Offer it only if on-device is poor in practice.

## Traps

- **Paying inside iOS** (checked 2026-12-22, and it changes often). Unlocking features in the app requires in-app purchase (3.1.1). Links to pay elsewhere are allowed without special permission only in the US store. An app may honour a plan bought on the web *if the plan is also sold in the app* (3.1.3(b)). The exception for free companion apps (3.1.3(f)) names web hosting and email but not writing. So recommendation 2 can be refused: ask Apple before building around it.
- **Google sign-in in the app** means offering an equally private option too (4.8), which Sign in with Apple is. Google blocks its sign-in inside web views, so open the system browser.
- **Blogs are user content** (1.2): filtering, reporting, blocking and contact details. We have reports, takedowns and spam checks.
- **AI needs explicit permission** before text goes to a third party (5.1.2).
- **Account deletion in the app** is required (5.1.1). Built.
- **Passkeys** need the app linked to the domain with association files on the server.
- **The swipe has never been judged on a real phone** in the notes we have ([`../spike.md`](../spike.md)). Do that first.

## Steps

1. The checks in `spike.md` on a real iPhone and Android phone.
2. Token sessions for app origins, with abuse tests. The wrapper, haptics, universal links, TestFlight.
3. The iOS share extension. Voice notes.
4. Store listings and review.
