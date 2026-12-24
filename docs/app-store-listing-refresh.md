# App Store listing refresh (draft, not published)

Drafted 23 Dec 2026 for the listing refresh in the improvement plan. Nothing
here is live. Publishing needs Marlon's explicit yes, and the text fields
below go into App Store Connect by hand (or by OpenBot once App Store Connect
access is set up).

Why now: TV Time shut down on 15 July 2026 and its users are looking for a new
tracker. The live listing (version 1.3.0, 1 rating in the US store) never says
what those users search for: import, history, episode tracker.

**Decision (24 Dec 2026): Marlon picked option B.** Still not published:
the subtitle, keywords and description ship with the next version
submission; the promotional text can go live on its own.

Counts in brackets, all inside Apple's limits. No em dashes, no prices, no
other platforms.

---

## The one decision: name TV Time or not

Apple guideline 2.3.7 says metadata must not be packed with other apps' names
or trademarks, and `app-store-listing.md` already avoids naming competitors
for that reason. TV Time the app is gone, but the name is still a trademark.

| Option | Where TV Time appears | Search gain | Risk |
|---|---|---|---|
| A, safe | Nowhere in the listing. The app itself already says "Import from TV Time" in Settings | Medium: ranks for import, episode tracker, watchlist | Low |
| B, bolder (picked) | Subtitle and promotional text | High: matches "tv time" searches | Rejection or a trademark complaint. Some rivals do it, which proves only that it sometimes passes |

Keywords never include "tv time" or "tvtime" in either option: the keyword
field is where 2.3.7 rejections are most common.

---

## App name (30)

```
TV App: TV & Movie Tracking
```
[27] Unchanged.

## Subtitle (30)

Option A:
```
Episode Tracker & Watchlist
```
[27]

Option B:
```
Show Tracker & TV Time Import
```
[29]

The live subtitle is "Social TV Show & Movie Tracker" while
`app-store-listing.md` says "Track every show and film". Either option
replaces both; update `app-store-listing.md` once one is picked.

## Keywords (100)

Option A:

No word repeats the name or subtitle (Apple indexes those already).

```
show,series,binge,calendar,watched,diary,anime,upcoming,import,friends,social,history,film,next
```
[95]

Option B (picked). The subtitle carries show, tracker and import, so those
leave the field and episode and watchlist come in:

```
series,binge,calendar,watched,diary,anime,upcoming,episode,watchlist,friends,social,history,film
```
[96]

## Promotional text (170)

Editable any time without a new version.

Option A:
```
Bring your watch history with you: import an export file in Settings and every show picks up where you left off. Free, no ads, and your library stays on your phone.
```
[164]

Option B:
```
Coming from TV Time? Import your TV Time export in Settings and every show picks up where you left off. Free, no ads, and your library stays on your phone.
```
[155]

## Description (4000)

Changes from the live text: a "Bring your history" section near the top,
alerts and where-to-watch described (shipped in 1.2.1 and 1.3.0 but never
added), episode comments with GIFs, photos and character votes, and the
@username on share cards.

```
Everything you watch, on your own phone.

TV App tracks the TV shows, movies and documentaries you watch: what to watch next, what is airing soon, and what you thought of it. Your library lives on your iPhone. No account needed to use any of it.

BRING YOUR HISTORY
Moving from another tracker? Import its export file in Settings and your watched episodes arrive with their watch dates, so every show picks up where you left off. Export a full backup any time and restore it on a new phone.

WHAT TO WATCH NEXT
Open the app and the next episode of everything you follow is already there, in the order you are likely to want it. Tick it off in one tap. Shows you have drifted away from are kept separately, so being forty episodes behind on something never buries the show you are three behind on.

NEVER MISS AN EPISODE
Every episode your shows have scheduled, as a list or a calendar. Optional alerts when a new episode is out, when a new season is announced, a week before it starts and on the day. A home screen widget shows what is up next; tap an episode to open it.

WHERE TO WATCH
Show and movie pages list the streaming services that include the title in your region, plus rent and buy options. Streaming data by JustWatch.

YOUR LIBRARY
Every show and film you have added, with progress on each. Star your favourites and drag them into the order you would actually defend. Rate episodes as you go and the show page draws them as a season-by-season grid, so you can see where a series found itself and where it lost the plot.

DISCOVER
Search TV and film together. Recommendations built from the people who made what you already watch, weighted towards what you have been watching lately. Plus what is airing tonight, what is premiering soon, and what people here are watching this week.

TALK ABOUT IT
Every episode has its own comment thread. Reply with a GIF or a photo, rate the episode, and vote for the best character.

FRIENDS, IF YOU WANT THEM
The social half is optional and stays off until you sign in with Apple. Then: follow friends, see what they are watching, compare what you both thought of the same episode, and send a show to someone with a note about why. Every profile shows what that person watches, their ranked favourites and how deep they are in.

MADE TO SHARE
Finish a series and the app offers a card worth posting, with your @username on it. Same for an episode that aired hours ago, and for your ranked top ten.

PRIVACY
Your library is stored on your iPhone, not in an account. The social features mirror only what they need to work, and only once you sign in. You can delete your account and everything attached to it from inside the app.

Free. No subscription, no adverts, no upsell.
```
[2724]

## What's New: 1.3.1 (4000)

Only once the `fix/trust-1.3.1` branch is merged and the Supabase steps in
`supabase/README.md` are done (the comment and report lines depend on them).

```
MORE RELIABLE ALERTS
Notifications now stay with the account that is signed in, never double up, and episodes show on the right day wherever you live.

ALWAYS UP TO DATE
The app refreshes when you come back to it, and shows you unfollow stay gone.

SMALL THINGS
Sign in straight from the Friends tab. Tap an episode on the widget to open it. The calendar starts on Monday where your region does. Share cards show your @username. If adding a show fails, the app now tells you and lets you try again. Backups keep your favourites order.

ACCESSIBILITY
VoiceOver now says which show and episode a watch button marks.

SAFER COMMENTS
Better protection against spam and abuse, and reports reach a moderator faster.
```
[709]

---

## Screenshots (6.9" set)

Current set has no import screen, no comments and no character votes, which
are what set the app apart. Suggested order, caption on top of each:

1. **Bring your watch history with you**: Settings, import done, library full
2. **Your next episode, one tap away**: Watch Next
3. **Never miss a new episode**: Upcoming calendar with an alert
4. **Talk about every episode**: comment thread with a GIF
5. **Vote for the best character**: character vote on an episode
6. **See what friends are watching**: Friends feed
7. **Where to watch, in your region**: show page streaming list
8. **Share the shows you finish**: finish card

Can be made by the Designer teammate from real app captures once the order
and captions are approved.

## Before publishing

- Option B picked. Once it is live, copy subtitle, keywords, promotional text
  and description into `app-store-listing.md` so it matches the store again.
- If Apple rejects for guideline 2.3.7, fall back to option A's subtitle and
  promotional text; the keywords and description already avoid the name.
- Description and What's New mention features that need the latest SQL on the
  live Supabase project (comments, reports). Apply it first.
- Promotional text can go live without a new version; the rest ships with the
  next version submission.
