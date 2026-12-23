import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  ScrollView,
  Alert,
  Keyboard,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { useNavigation, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import Bouncy from "@/components/Bouncy";
import Poster from "@/components/Poster";
import ScreenHeader from "@/components/ScreenHeader";
import ProgressPicker from "@/components/ProgressPicker";
import { shouldAskProgress } from "@/lib/progress-pick";
import { card, sectionLabel } from "@/components/ui";
import { colors, fonts, radius, TAB_BAR_CLEARANCE } from "@/lib/theme";
import * as tvmaze from "@/lib/tvmaze";
import * as movieSearch from "@/lib/movie-search";
import { MovieSearchUnavailable } from "@/lib/movie-search";
import * as repo from "@/lib/repo";
import * as movies from "@/lib/movies";
import * as social from "@/lib/social/api";
import { getSetting, setSetting } from "@/lib/db";
import { rescheduleAll } from "@/lib/notifications";
import { recommendedShows, type Recommendation } from "@/lib/recommendations";
import {
  trending,
  type Trending,
  type TrendingEpisode,
} from "@/lib/trending";
import { watchersLine } from "@/lib/trending-core";
import { epCode } from "@/lib/format";
import { rankByTitle } from "@/lib/search-rank";
import { useTabTop } from "@/lib/useTabTop";
import type { RemoteMovie, RemoteShow } from "@/lib/types";

// A search hit — a TV show (TVmaze) or a movie/documentary (TMDB).
type SearchItem =
  | { kind: "show"; show: RemoteShow; followed: boolean }
  | { kind: "movie"; movie: RemoteMovie; added: boolean };

const AIRING_CACHE_KEY = "airing_today_cache_v1";

/** Tonight's popular US schedule, cached per calendar day. */
async function airingTonight(): Promise<RemoteShow[]> {
  const today = new Date().toDateString();
  try {
    const raw = getSetting(AIRING_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw) as { date: string; shows: RemoteShow[] };
      if (cached.date === today && cached.shows.length > 0) return cached.shows;
    }
  } catch {
    // corrupt cache — refetch below
  }
  const shows = await tvmaze.getAiringToday(12);
  if (shows.length > 0) {
    setSetting(AIRING_CACHE_KEY, JSON.stringify({ date: today, shows }));
  }
  return shows;
}

/** "Premieres Sep 15" from a YYYY-MM-DD date (noon-anchored to dodge TZ drift). */
function premiereLabel(date: string | null): string | null {
  if (!date) return null;
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  return `Premieres ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

const PREMIERING_CACHE_KEY = "premiering_soon_cache_v1";

/** Series premieres coming in the next couple weeks, cached per calendar day. */
async function premieringSoon(): Promise<RemoteShow[]> {
  const today = new Date().toDateString();
  try {
    const raw = getSetting(PREMIERING_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw) as { date: string; shows: RemoteShow[] };
      if (cached.date === today && cached.shows.length > 0) return cached.shows;
    }
  } catch {
    // corrupt cache — refetch below
  }
  const shows = await tvmaze.getPremieringSoon();
  if (shows.length > 0) {
    setSetting(PREMIERING_CACHE_KEY, JSON.stringify({ date: today, shows }));
  }
  return shows;
}

// Bump when the greats list changes to force clients to re-resolve.
const TOP_RATED_CACHE_KEY = "top_rated_cache_v1";
const TOP_RATED_VERSION = 2;

/** Our editorial all-time greats. Static list → cache until the version changes. */
async function topRated(): Promise<tvmaze.RatedShow[]> {
  try {
    const raw = getSetting(TOP_RATED_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw) as {
        version: number;
        shows: tvmaze.RatedShow[];
      };
      // Only trust a healthy cache — a rate-limited partial resolve refetches.
      if (cached.version === TOP_RATED_VERSION && cached.shows.length >= 10) {
        return cached.shows;
      }
    }
  } catch {
    // corrupt cache — refetch below
  }
  const shows = await tvmaze.getTopRated();
  if (shows.length >= 10) {
    setSetting(
      TOP_RATED_CACHE_KEY,
      JSON.stringify({ version: TOP_RATED_VERSION, shows })
    );
  }
  return shows;
}

export default function DiscoverScreen() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchItem[]>([]);
  // Which source dropped out, when the other one still answered.
  const [partial, setPartial] = useState<
    "shows" | "movies" | "movies-unset" | null
  >(null);
  const [status, setStatus] = useState<"idle" | "loading" | "done" | "error">(
    "idle"
  );
  const [busyId, setBusyId] = useState<number | null>(null);
  // The show just added, when it is worth asking where they are up to.
  const [askFor, setAskFor] = useState<RemoteShow | null>(null);
  const generation = useRef(0);
  const [recs, setRecs] = useState<Recommendation[]>([]);
  const [recsLoading, setRecsLoading] = useState(true);
  const [tonight, setTonight] = useState<RemoteShow[]>([]);
  const [best, setBest] = useState<tvmaze.RatedShow[]>([]);
  const [premieres, setPremieres] = useState<RemoteShow[]>([]);
  const [trend, setTrend] = useState<Trending>({ shows: [], episodes: [] });
  const [sent, setSent] = useState<social.SentShow[]>([]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const r = await recommendedShows();
      if (alive) {
        setRecs(r);
        setRecsLoading(false);
      }
    })();
    // Independent of recommendations — one cheap request, cached for the day.
    airingTonight()
      .then((shows) => {
        if (alive) setTonight(shows);
      })
      .catch(() => {
        // offline — the rail simply doesn't render
      });
    // The editorial all-time greats (cached long-term after the first resolve).
    topRated()
      .then((shows) => {
        if (alive) setBest(shows);
      })
      .catch(() => {
        // offline — the rail simply doesn't render
      });
    // Upcoming series premieres (cached per day).
    premieringSoon()
      .then((shows) => {
        if (alive) setPremieres(shows);
      })
      .catch(() => {
        // offline — the rail simply doesn't render
      });
    // Shows friends sent me. Re-read on focus below rather than only here —
    // one arriving while the tab is open should not wait for a relaunch.
    social
      .recommendationsForMe()
      .then((r) => {
        if (alive) setSent(r);
      })
      .catch(() => {});
    // What the community watched this week (signed in only; cached 6h).
    trending()
      .then((t) => {
        if (alive) setTrend(t);
      })
      .catch(() => {
        // signed out, offline, or too few watchers — the rails don't render
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setPartial(null);
      setStatus("idle");
      return;
    }
    const gen = ++generation.current;
    const timer = setTimeout(async () => {
      setStatus("loading");
      // Search both sources at once — TVmaze for TV, TMDB for film.
      const [showsRes, moviesRes] = await Promise.allSettled([
        tvmaze.searchShows(q),
        movieSearch.searchMovies(q),
      ]);
      if (gen !== generation.current) return;
      if (showsRes.status === "rejected" && moviesRes.status === "rejected") {
        setStatus("error");
        return;
      }
      // One source failing used to be invisible: you got TV results and no
      // sign that film was missing from them. Say so instead.
      setPartial(
        showsRes.status === "rejected"
          ? "shows"
          : moviesRes.status === "rejected"
            ? // A missing TMDB key is a deployment gap, not a bad connection,
              // and telling someone to check their wifi about it wastes their
              // time. The proxy answers 503 for exactly this.
              moviesRes.reason instanceof MovieSearchUnavailable
              ? "movies-unset"
              : "movies"
            : null
      );
      const showItems: SearchItem[] =
        showsRes.status === "fulfilled"
          ? showsRes.value.map((s) => ({
              kind: "show",
              show: s,
              followed: repo.isFollowed(s.id),
            }))
          : [];
      const movieItems: SearchItem[] =
        moviesRes.status === "fulfilled"
          ? moviesRes.value.map((m) => ({
              kind: "movie",
              movie: m,
              added: movies.isMovieAdded(m.id),
            }))
          : [];
      // Ranked together rather than concatenated. TVmaze fuzzy-matches, so
      // appending film after TV buried every film result below a screenful of
      // loosely-related series.
      setResults(
        rankByTitle([...showItems, ...movieItems], q, (r) =>
          r.kind === "show" ? r.show.name : r.movie.title
        )
      );
      setStatus("done");
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  // Tapping the Discover tab button resets the search. Without this the tab
  // keeps whatever was typed last — you come back for the recommendation rails
  // and get a stale result list instead.
  const navigation = useNavigation();
  useEffect(() => {
    const unsub = navigation.addListener("tabPress" as never, () => {
      setQuery("");
      Keyboard.dismiss();
    });
    return unsub;
  }, [navigation]);

  // Runs after the reset above, so the rails are back before we scroll to them.
  const listRef = useRef<FlatList<SearchItem>>(null);
  useTabTop(() =>
    listRef.current?.scrollToOffset({ offset: 0, animated: true })
  );

  const follow = async (show: RemoteShow) => {
    setBusyId(show.id);
    try {
      const row = await repo.followShow(show.id);
      if (!row) throw new Error("show no longer on TVmaze");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Friends' feeds learn the library grew. Search-result taps only — the
      // import path never passes through here.
      void social.recordShowAdded({
        id: show.id,
        name: show.name,
        posterUrl: show.posterUrl,
      });
      // New episodes of this show should alert like everything else.
      void rescheduleAll().catch(() => {});
      setResults((rs) =>
        rs.map((r) =>
          r.kind === "show" && r.show.id === show.id
            ? { ...r, followed: true }
            : r
        )
      );
      if (shouldAskProgress(repo.getEpisodes(show.id))) setAskFor(show);
    } catch {
      // Left unfollowed so the button can be tapped again.
      Alert.alert("Couldn't add this show", "Check your connection and try again.");
    } finally {
      setBusyId(null);
    }
  };

  const addMovie = (m: RemoteMovie) => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    movies.addMovie(m); // instant, local
    void social.recordMovieAdded({
      id: m.id,
      title: m.title,
      posterUrl: m.posterUrl,
    });
    setResults((rs) =>
      rs.map((r) =>
        r.kind === "movie" && r.movie.id === m.id ? { ...r, added: true } : r
      )
    );
  };

  return (
    <>
    <ProgressPicker
      showId={askFor?.id ?? null}
      showName={askFor?.name}
      onClose={() => setAskFor(null)}
    />
    <FlatList
      ref={listRef}
      data={results}
      keyExtractor={(item) =>
        item.kind === "show" ? `show-${item.show.id}` : `movie-${item.movie.id}`
      }
      contentContainerStyle={{
        paddingHorizontal: 16,
        paddingBottom: TAB_BAR_CLEARANCE,
        gap: 10,
      }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={
        <View>
          <View style={{ marginHorizontal: -16 }}>
            <ScreenHeader title="Discover" />
          </View>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              backgroundColor: colors.surface,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.md,
              paddingHorizontal: 14,
              marginTop: 10,
              marginBottom: 12,
            }}
          >
            <Ionicons name="search" size={16} color={colors.faint} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search shows, movies & documentaries…"
              placeholderTextColor={colors.faint}
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => Keyboard.dismiss()}
              style={{
                flex: 1,
                paddingVertical: 13,
                color: colors.fg,
                fontSize: 15,
              }}
            />
            {query.length > 0 && (
              <Pressable
                onPress={() => setQuery("")}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel="Clear search"
              >
                <Ionicons name="close-circle" size={17} color={colors.faint} />
              </Pressable>
            )}
          </View>

          {status === "idle" && (
            <View style={{ gap: 14 }}>
              <Text style={{ color: colors.faint, fontSize: 13, lineHeight: 19 }}>
                Everything you follow is stored on this device — no account, no
                cloud.
              </Text>
              {sent.length > 0 && (
                <FromFriends
                  rows={sent}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                  onDismiss={(r) => {
                    setSent((rs) =>
                      rs.filter(
                        (x) =>
                          !(
                            x.show_id === r.show_id &&
                            x.from_user_id === r.from_user_id
                          )
                      )
                    );
                    void social.dismissRecommendation(r.from_user_id, r.show_id);
                  }}
                />
              )}
              {recsLoading ? (
                <ActivityIndicator color={colors.accent} />
              ) : recs.length > 0 ? (
                <Rail
                  title="RECOMMENDED FOR YOU"
                  items={recs.map((r) => ({
                    id: r.showId,
                    name: r.name,
                    posterUrl: r.posterUrl,
                    sub: r.reason,
                  }))}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                />
              ) : null}
              {trend.shows.length > 0 && (
                <Rail
                  title="TRENDING THIS WEEK"
                  items={trend.shows.map((t) => ({
                    id: t.show_id,
                    name: t.show_name ?? "",
                    posterUrl: t.poster_url,
                    sub: watchersLine(t.watchers),
                  }))}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                />
              )}
              {trend.episodes.length > 0 && (
                <BiggestEpisodes
                  rows={trend.episodes}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                />
              )}
              {premieres.length > 0 && (
                <Rail
                  title="PREMIERING SOON"
                  items={premieres.map((s) => ({
                    id: s.id,
                    name: s.name,
                    posterUrl: s.posterUrl,
                    sub: premiereLabel(s.premiered) ?? s.network,
                  }))}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                />
              )}
              {best.length > 0 && (
                <Rail
                  title="ALL-TIME GREATS"
                  items={best.map((r) => ({
                    id: r.show.id,
                    name: r.show.name,
                    posterUrl: r.show.posterUrl,
                    sub: r.score != null ? `★ ${r.score.toFixed(1)}` : null,
                  }))}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                />
              )}
              {tonight.length > 0 && (
                <Rail
                  title="AIRING TONIGHT"
                  items={tonight.map((s) => ({
                    id: s.id,
                    name: s.name,
                    posterUrl: s.posterUrl,
                    sub: s.network,
                  }))}
                  onOpen={(id) => router.push(`/show/${id}` as never)}
                />
              )}
            </View>
          )}
          {status === "loading" && (
            <Text style={{ color: colors.muted, fontSize: 13 }}>Searching…</Text>
          )}
          {status === "error" && (
            <Text style={{ color: colors.danger, fontSize: 13 }}>
              Search failed — check your connection and try again.
            </Text>
          )}
          {status === "done" && partial && (
            <Text
              style={{
                color: colors.muted,
                fontSize: 12,
                lineHeight: 17,
                marginBottom: 10,
              }}
            >
              {partial === "movies-unset"
                ? "Movie search isn’t set up on this account yet — these are TV results only."
                : partial === "movies"
                  ? "Movies and documentaries aren’t loading right now — these are TV results only."
                  : "TV shows aren’t loading right now — these are movie results only."}
            </Text>
          )}
          {status === "done" && results.length === 0 && (
            <Text style={{ color: colors.muted, fontSize: 13 }}>
              No shows or movies found for “{query.trim()}”.
            </Text>
          )}
        </View>
      }
      renderItem={({ item }) =>
        item.kind === "show" ? (
          <ShowResultRow
            show={item.show}
            followed={item.followed}
            busy={busyId === item.show.id}
            onOpen={() => router.push(`/show/${item.show.id}` as never)}
            onFollow={() => follow(item.show)}
          />
        ) : (
          <MovieResultRow
            movie={item.movie}
            added={item.added}
            onAdd={() => addMovie(item.movie)}
            onOpen={() => router.push(`/movie/${item.movie.id}` as never)}
          />
        )
      }
    />
    </>
  );
}

/** A TV-show search result with a Follow button. */
function ShowResultRow({
  show,
  followed,
  busy,
  onOpen,
  onFollow,
}: {
  show: RemoteShow;
  followed: boolean;
  busy: boolean;
  onOpen: () => void;
  onFollow: () => void;
}) {
  return (
    <Bouncy
      onPress={onOpen}
      style={{ ...card, flexDirection: "row", gap: 12, alignItems: "center", padding: 10 }}
    >
      <Poster src={show.posterUrl} name={show.name} width={54} height={78} radius={9} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.fg, fontFamily: fonts.display, fontSize: 14 }} numberOfLines={1}>
          {show.name}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 11, marginTop: 2 }} numberOfLines={1}>
          {["TV", show.premiered?.slice(0, 4), show.network, show.status]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        {show.summary && (
          <Text style={{ color: colors.faint, fontSize: 11, marginTop: 3, lineHeight: 15 }} numberOfLines={2}>
            {show.summary}
          </Text>
        )}
      </View>
      <Bouncy
        onPress={() => !followed && onFollow()}
        disabled={followed || busy}
        scaleTo={0.92}
        style={{
          paddingHorizontal: 13,
          paddingVertical: 10,
          borderRadius: radius.sm,
          backgroundColor: followed ? colors.overlay : colors.accent,
          opacity: busy ? 0.5 : 1,
        }}
      >
        <Text style={{ color: followed ? colors.muted : colors.ink, fontWeight: "800", fontSize: 12 }}>
          {followed ? "Following ✓" : "+ Follow"}
        </Text>
      </Bouncy>
    </Bouncy>
  );
}

/** A movie/documentary search result with an Add button. */
function MovieResultRow({
  movie,
  added,
  onAdd,
  onOpen,
}: {
  movie: RemoteMovie;
  added: boolean;
  onAdd: () => void;
  onOpen: () => void;
}) {
  const meta = [
    movie.genre === "Documentary" ? "Documentary" : "Movie",
    movie.year ? String(movie.year) : null,
    movie.genre && movie.genre !== "Documentary" ? movie.genre : null,
    movie.runtime ? `${movie.runtime} min` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Bouncy
      onPress={added ? onOpen : onAdd}
      style={{ ...card, flexDirection: "row", gap: 12, alignItems: "center", padding: 10 }}
    >
      <Poster src={movie.posterUrl} name={movie.title} width={54} height={78} radius={9} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.fg, fontFamily: fonts.display, fontSize: 14 }} numberOfLines={1}>
          {movie.title}
        </Text>
        <Text style={{ color: colors.muted, fontSize: 11, marginTop: 2 }} numberOfLines={1}>
          {meta}
        </Text>
        {movie.overview && (
          <Text style={{ color: colors.faint, fontSize: 11, marginTop: 3, lineHeight: 15 }} numberOfLines={2}>
            {movie.overview}
          </Text>
        )}
      </View>
      <View
        style={{
          paddingHorizontal: 13,
          paddingVertical: 10,
          borderRadius: radius.sm,
          backgroundColor: added ? colors.overlay : colors.accent,
        }}
      >
        <Text style={{ color: added ? colors.muted : colors.ink, fontWeight: "800", fontSize: 12 }}>
          {added ? "Added ✓" : "+ Add"}
        </Text>
      </View>
    </Bouncy>
  );
}

/**
 * Shows a friend sent you.
 *
 * Above every other rail on the screen, because a person chose these — a name
 * and a sentence outrank an algorithm, and burying them under the generated
 * lists would say the opposite. Dismissable, since an unanswerable card that
 * never goes away turns a gift into a chore.
 */
function FromFriends({
  rows,
  onOpen,
  onDismiss,
}: {
  rows: social.SentShow[];
  onOpen: (showId: number) => void;
  onDismiss: (row: social.SentShow) => void;
}) {
  return (
    <View style={{ gap: 10 }}>
      <Text style={sectionLabel}>SENT BY FRIENDS</Text>
      <View style={{ gap: 8 }}>
        {rows.map((r) => {
          const who =
            r.from?.display_name || (r.from ? `@${r.from.username}` : "A friend");
          return (
            <View
              key={`${r.from_user_id}-${r.show_id}`}
              style={{
                ...card,
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                padding: 8,
                borderColor: colors.accent,
              }}
            >
              <Bouncy
                onPress={() => onOpen(r.show_id)}
                scaleTo={0.97}
                accessibilityRole="button"
                accessibilityLabel={`Open ${r.show_name}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}
              >
                <Poster
                  src={r.poster_url}
                  name={r.show_name}
                  width={40}
                  height={58}
                  radius={7}
                />
                <View style={{ flex: 1 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.fg,
                      fontFamily: fonts.displayMedium,
                      fontSize: 13,
                    }}
                  >
                    {r.show_name}
                  </Text>
                  <Text numberOfLines={1} style={{ color: colors.accent, fontSize: 11 }}>
                    {`${who} thinks you'd like this`}
                  </Text>
                  {r.note ? (
                    <Text
                      numberOfLines={2}
                      style={{ color: colors.muted, fontSize: 11, marginTop: 2 }}
                    >
                      {`“${r.note}”`}
                    </Text>
                  ) : null}
                </View>
              </Bouncy>
              <Pressable
                onPress={() => onDismiss(r)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={`Dismiss ${r.show_name}`}
              >
                <Ionicons name="close" size={16} color={colors.faint} />
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}

/**
 * The week's biggest single episodes, as a list rather than a rail.
 *
 * A poster rail would show the same artwork the trending rail above it just
 * showed, and the thing worth reading here is the episode code and how many
 * people are on it — which is text, so let it be a list of text.
 */
function BiggestEpisodes({
  rows,
  onOpen,
}: {
  rows: TrendingEpisode[];
  onOpen: (showId: number) => void;
}) {
  return (
    <View style={{ gap: 10 }}>
      <Text style={sectionLabel}>BIGGEST EPISODES THIS WEEK</Text>
      <View style={{ gap: 8 }}>
        {rows.map((r) => (
          <Bouncy
            key={`${r.show_id}-${r.season}-${r.episode}`}
            onPress={() => onOpen(r.show_id)}
            scaleTo={0.98}
            accessibilityRole="button"
            accessibilityLabel={`Open ${r.show_name ?? "show"}`}
            style={{
              ...card,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              padding: 8,
            }}
          >
            <Poster
              src={r.poster_url}
              name={r.show_name ?? ""}
              width={40}
              height={58}
              radius={7}
            />
            <View style={{ flex: 1 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: colors.fg,
                  fontFamily: fonts.displayMedium,
                  fontSize: 13,
                }}
              >
                {r.show_name}
              </Text>
              <Text numberOfLines={1} style={{ color: colors.faint, fontSize: 11 }}>
                <Text style={{ color: colors.accent }}>
                  {epCode(r.season, r.episode)}
                </Text>
                {r.episode_name ? `  ${r.episode_name}` : ""}
              </Text>
            </View>
            <Text style={{ color: colors.muted, fontSize: 11 }}>
              {watchersLine(r.watchers)}
            </Text>
          </Bouncy>
        ))}
      </View>
    </View>
  );
}

/** Horizontal poster rail with a section label — recommendations, trending. */
function Rail({
  title,
  items,
  onOpen,
}: {
  title: string;
  items: { id: number; name: string; posterUrl: string | null; sub?: string | null }[];
  onOpen: (id: number) => void;
}) {
  return (
    <View style={{ gap: 10 }}>
      <Text style={sectionLabel}>{title}</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 12, paddingRight: 8, paddingBottom: 2 }}
      >
        {items.map((r) => (
          <Bouncy
            key={r.id}
            onPress={() => onOpen(r.id)}
            scaleTo={0.94}
            accessibilityRole="button"
            accessibilityLabel={`Open ${r.name}`}
            style={{ width: 108 }}
          >
            <Poster src={r.posterUrl} name={r.name} width={108} height={156} radius={12} />
            <Text
              numberOfLines={1}
              style={{
                color: colors.fg,
                fontSize: 12,
                fontFamily: fonts.displayMedium,
                marginTop: 6,
              }}
            >
              {r.name}
            </Text>
            {r.sub ? (
              <Text
                numberOfLines={1}
                style={{ color: colors.faint, fontSize: 10, marginTop: 1 }}
              >
                {r.sub}
              </Text>
            ) : null}
          </Bouncy>
        ))}
      </ScrollView>
    </View>
  );
}
